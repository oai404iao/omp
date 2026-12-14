import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { startWebSocketServer, successEvents } from "./support/websocket-test-support.js";
import { createProviderHarness, createProviderHarnessWithEvents, UUID_V7_PATTERN, writeSettings, runOpenAIProvider } from "./provider-shim-websocket-fixtures.js";

test("openai websocket transport performs an authenticated response.create request", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "hello over websocket"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }], {
			headers: { "x-pi-auth": "resolved" },
			transformHeaders: (headers: Record<string, string | null>) => ({
				...headers,
				"x-inline-header": "enabled",
			}),
		});

		assert.equal(result.stopReason, "stop");
		assert.equal(result.content[0]?.text, "hello over websocket");
		assert.equal(server.connections, 1);
		assert.equal(server.requests.length, 1);
		assert.equal(server.requests[0]?.type, "response.create");
		assert.equal(server.requests[0]?.model, "gpt-5.5");
		const handshakeHeaders = server.handshakes[0]?.headers as Record<string, string> | undefined;
		const wireSessionId = handshakeHeaders?.["session-id"];
		const wireThreadId = handshakeHeaders?.["thread-id"];
		assert.ok(wireSessionId && UUID_V7_PATTERN.test(wireSessionId));
		assert.ok(wireThreadId && UUID_V7_PATTERN.test(wireThreadId));
		assert.equal(server.requests[0]?.client_metadata?.session_id, wireSessionId);
		assert.equal(server.requests[0]?.client_metadata?.thread_id, wireThreadId);
		assert.equal(
			server.requests[0]?.client_metadata?.["x-codex-window-id"],
			handshakeHeaders?.["x-codex-window-id"],
		);
		assert.match(
			server.requests[0]?.client_metadata?.["x-codex-installation-id"] ?? "",
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
		const wsTurnMetadata = JSON.parse(server.requests[0]?.client_metadata?.["x-codex-turn-metadata"] ?? "{}");
		assert.equal(wsTurnMetadata.request_kind, "turn");
		assert.equal(wsTurnMetadata.session_id, wireSessionId);
		assert.equal(wsTurnMetadata.installation_id, server.requests[0]?.client_metadata?.["x-codex-installation-id"]);
		assert.equal(typeof server.requests[0]?.client_metadata?.turn_id, "string");
		assert.match(server.requests[0]?.client_metadata?.["x-codex-ws-stream-request-start-ms"], /^\d+$/);
		assert.equal(server.handshakes[0]?.headers.authorization, "Bearer pi-resolved-api-key");
		assert.equal(server.handshakes[0]?.headers["x-pi-auth"], "resolved");
		assert.equal(
			server.handshakes[0]?.headers["x-inline-header"],
			"enabled",
		);
		assert.equal(server.handshakes[0]?.headers["openai-beta"], "responses_websockets=2026-02-06");
		assert.equal(server.handshakes[0]?.headers["x-client-request-id"], wireThreadId);
	} finally {
		await server.close();
	}
});

test("explicit Pi request metadata supplies the WebSocket turn identity", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "ok"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const explicitSessionId = "0198e2c6-7a5b-7c00-9d1e-2f3a4b5c6d7e";
		const explicitThreadId = "0198e2c6-7a5b-7c01-9d1e-2f3a4b5c6d7e";
		const explicitTurnId = "0198e2c6-7a5b-7c02-9d1e-2f3a4b5c6d7e";
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }], {
			metadata: {
				session_id: explicitSessionId,
				thread_id: explicitThreadId,
				turn_id: explicitTurnId,
			},
		});

		assert.equal(result.stopReason, "stop");
		const handshakeHeaders = server.handshakes[0]?.headers as Record<string, string> | undefined;
		const wireSessionId = handshakeHeaders?.["session-id"];
		const wireThreadId = handshakeHeaders?.["thread-id"];
		assert.equal(wireSessionId, explicitSessionId);
		assert.equal(wireThreadId, explicitThreadId);
		assert.equal(handshakeHeaders?.["x-client-request-id"], wireThreadId);
		assert.equal(server.requests[0]?.client_metadata?.session_id, wireSessionId);
		assert.equal(server.requests[0]?.client_metadata?.thread_id, wireThreadId);
		assert.equal(server.requests[0]?.client_metadata?.turn_id, explicitTurnId);
	} finally {
		await server.close();
	}
});

test("Pi agent lifecycle keeps one turn_id across tool-loop and automatic retry requests", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "first"),
		() => successEvents("resp_2", "second"),
		() => successEvents("resp_3", "third"),
	]);
	try {
		const harness = createProviderHarnessWithEvents();
		const ctx = { sessionManager: { getSessionId: () => "pi-session" } };
		for (const handler of harness.handlers.before_agent_start ?? []) {
			await handler({ type: "before_agent_start", prompt: "hello" }, ctx);
		}

		await runOpenAIProvider(harness.providers.openai, server.url, [{ role: "user", content: "hello" }]);
		await runOpenAIProvider(harness.providers.openai, server.url, [{ role: "user", content: "again" }]);

		const firstTurnId = server.requests[0]?.client_metadata?.turn_id;
		const secondTurnId = server.requests[1]?.client_metadata?.turn_id;
		assert.equal(typeof firstTurnId, "string");
		assert.equal(secondTurnId, firstTurnId);

		for (const handler of harness.handlers.agent_end ?? []) {
			await handler({ type: "agent_end", messages: [] }, ctx);
		}
		await runOpenAIProvider(harness.providers.openai, server.url, [{ role: "user", content: "automatic retry" }]);
		assert.equal(server.requests[2]?.client_metadata?.turn_id, firstTurnId);
	} finally {
		await server.close();
	}
});

test("Pi-resolved Authorization header overrides the fallback API key", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "ok"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }], {
			headers: { Authorization: "Bearer pi-header-token" },
		});

		assert.equal(result.stopReason, "stop");
		assert.equal(server.handshakes[0]?.headers.authorization, "Bearer pi-header-token");
	} finally {
		await server.close();
	}
});

test("Pi-resolved Authorization header can authenticate without an API-key value", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "ok"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const stream = provider.streamSimple(
			{
				provider: "openai",
				api: "openai-responses",
				id: "gpt-5.5",
				baseUrl: server.url,
				headers: {},
				input: ["text"],
				reasoning: false,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			},
			{ systemPrompt: "", messages: [{ role: "user", content: "hello" }], tools: [] },
			{
				headers: { Authorization: "Bearer pi-header-token" },
				sessionId: "pi-session",
			},
		);
		const result = await stream.result();

		assert.equal(result.stopReason, "stop");
		assert.equal(server.handshakes[0]?.headers.authorization, "Bearer pi-header-token");
	} finally {
		await server.close();
	}
});

test("request-level null Authorization removes stale model authentication", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "unexpected"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const stream = provider.streamSimple(
			{
				provider: "openai",
				api: "openai-responses",
				id: "gpt-5.5",
				baseUrl: server.url,
				headers: { Authorization: "Bearer stale-model-token" },
				input: ["text"],
				reasoning: false,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			},
			{ systemPrompt: "", messages: [{ role: "user", content: "hello" }], tools: [] },
			{
				headers: { Authorization: null },
				sessionId: "pi-session",
			},
		);
		const result = await stream.result();

		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage ?? "", /No request authentication/);
		assert.equal(server.handshakes.length, 0);
	} finally {
		await server.close();
	}
});

test("request-level null Authorization suppresses bearer fallback with alternate auth", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "ok"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }], {
			headers: {
				Authorization: null,
				"x-api-key": "proxy-key",
			},
		});

		assert.equal(result.stopReason, "stop");
		assert.equal(server.handshakes[0]?.headers.authorization, undefined);
		assert.equal(server.handshakes[0]?.headers["x-api-key"], "proxy-key");
	} finally {
		await server.close();
	}
});

test("model Authorization does not override Pi's resolved API key", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "ok"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const stream = provider.streamSimple(
			{
				provider: "openai",
				api: "openai-responses",
				id: "gpt-5.5",
				baseUrl: server.url,
				headers: { Authorization: "Bearer stale-model-token" },
				input: ["text"],
				reasoning: false,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			},
			{ systemPrompt: "", messages: [{ role: "user", content: "hello" }], tools: [] },
			{ apiKey: "pi-resolved-api-key", sessionId: "pi-session" },
		);
		const result = await stream.result();

		assert.equal(result.stopReason, "stop");
		assert.equal(server.handshakes[0]?.headers.authorization, "Bearer pi-resolved-api-key");
	} finally {
		await server.close();
	}
});

test("openai websocket reconnects once when the server reports its connection limit", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => [{
			type: "error",
			status: 400,
			error: {
				type: "invalid_request_error",
				code: "websocket_connection_limit_reached",
				message: "Create a new WebSocket connection to continue.",
			},
		}],
		() => successEvents("resp_2", "reconnected"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);

		assert.equal(result.stopReason, "stop");
		assert.equal(result.content[0]?.text, "reconnected");
		assert.equal(server.connections, 2);
		assert.equal(server.requests.length, 2);
	} finally {
		await server.close();
	}
});

test("openai websocket-cached reuses the connection and sends an incremental input delta", async () => {
	writeSettings("websocket-cached");
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "first"),
		() => successEvents("resp_2", "second"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const first = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);
		assert.equal(first.stopReason, "stop");
		const second = await runOpenAIProvider(provider, server.url, [
			{ role: "user", content: "hello" },
			first,
			{ role: "user", content: "again" },
		]);
		assert.equal(second.stopReason, "stop");

		assert.equal(server.connections, 1);
		assert.equal(server.requests.length, 2);
		assert.equal(server.requests[1]?.previous_response_id, "resp_1");
		assert.equal(server.requests[1]?.input.length, 1);
		assert.equal(server.requests[1]?.input[0]?.role, "user");
		assert.equal(server.requests[1]?.input[0]?.content[0]?.text, "again");
	} finally {
		await server.close();
	}
});
