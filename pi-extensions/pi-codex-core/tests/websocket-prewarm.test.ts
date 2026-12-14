import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter, once } from "node:events";
import type {  Duplex } from "node:stream";
import { startWebSocketServer, successEvents } from "./support/websocket-test-support.js";
import { createProviderHarness, createProviderHarnessWithEvents, writeSettings, emitHandlers, providerEventContext, runOpenAIProvider } from "./provider-shim-websocket-fixtures.js";

test("openai websocket serializes concurrent requests on one session connection", { timeout: 5_000 }, async (t) => {
	writeSettings("websocket");
	const checkpoints = new EventEmitter<{ firstReceived: [Duplex]; secondReady: [] }>();
	let releaseFirst!: () => void;
	const holdFirst = new Promise<void>((resolve) => { releaseFirst = resolve; });
	const server = await startWebSocketServer([
		() => ({
			before(_body, socket) {
				checkpoints.emit("firstReceived", socket);
				return holdFirst;
			},
			events: successEvents("resp_1", "first"),
		}),
		() => successEvents("resp_2", "second"),
	]);
	const abort = new AbortController();
	const signal = AbortSignal.any([abort.signal, t.signal, AbortSignal.timeout(4_000)]);
	const pending: Promise<unknown>[] = [];
	try {
		const provider = createProviderHarness().openai;
		const options = { signal, maxRetries: 0, env: { NO_PROXY: "*" } };
		const firstReceived = once(checkpoints, "firstReceived", { signal });
		const first = runOpenAIProvider(provider, server.url, [{ role: "user", content: "first" }], options);
		pending.push(first);
		const [socket] = await firstReceived;
		const secondReady = once(checkpoints, "secondReady", { signal });
		const second = runOpenAIProvider(provider, server.url, [{ role: "user", content: "second" }], {
			...options,
			transformHeaders(headers: Record<string, string>) {
				checkpoints.emit("secondReady");
				return headers;
			},
		});
		pending.push(second);
		await secondReady;
		// The pong travels behind any request already sent on this socket, without completing the first response.
		await server.ping(socket, signal);
		assert.equal(server.requests.length, 1, "second request reached the server before the first response completed");
		releaseFirst();
		const [firstResult, secondResult] = await Promise.all([first, second]);
		assert.equal(firstResult.content[0]?.text, "first");
		assert.equal(secondResult.content[0]?.text, "second");
		assert.equal(server.connections, 1);
		assert.equal(server.requests.length, 2);
	} finally {
		releaseFirst();
		abort.abort();
		await server.close();
		await Promise.allSettled(pending);
	}
});

for (const oversized of [false, true]) test(`startup WebSocket prewarm remains one-shot (1009=${oversized})`, async () => {
	writeSettings(oversized ? "auto" : "websocket");
	let httpRequests = 0;
	const server = await startWebSocketServer([
		() => oversized ? [{ $close: 1009 }] : successEvents("warm_1"),
		() => successEvents("resp_1", "first response"),
		() => successEvents("resp_2", "second response"),
	], (_request, response) => {
		httpRequests++;
		response.writeHead(400).end();
	});
	try {
		const harness = createProviderHarnessWithEvents();
		const model = {
			provider: "openai",
			api: "openai-responses",
			id: "gpt-5.5",
			baseUrl: server.url,
			headers: {},
			input: ["text"],
			reasoning: false,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		};
		const ctx = providerEventContext(model);
		await emitHandlers(harness, "session_start", { type: "session_start", reason: "startup" }, ctx);
		await emitHandlers(harness, "before_agent_start", {
			type: "before_agent_start",
			prompt: "hello",
			systemPrompt: "",
		}, ctx);
		const first = await runOpenAIProvider(
			harness.providers.openai,
			server.url,
			[{ role: "user", content: "hello" }],
		);
		await emitHandlers(harness, "before_agent_start", {
			type: "before_agent_start",
			prompt: "again",
			systemPrompt: "",
		}, ctx);
		const second = await runOpenAIProvider(harness.providers.openai, server.url, [
			{ role: "user", content: "hello" },
			first,
			{ role: "user", content: "again" },
		]);

		assert.equal(first.content[0]?.text, "first response");
		assert.equal(second.content[0]?.text, "second response");
		assert.equal(server.connections, oversized ? 2 : 1);
		assert.equal(server.requests.length, 3);
		assert.equal(server.requests[0]?.generate, false);
		assert.deepEqual(server.requests[0]?.input, []);
		assert.equal(server.requests[1]?.previous_response_id, oversized ? undefined : "warm_1");
		assert.equal(server.requests[1]?.input[0]?.content[0]?.text, "hello");
		assert.equal(server.requests[2]?.previous_response_id, "resp_1");
		assert.equal(server.requests[2]?.input.length, 1);
		assert.equal(server.requests[2]?.input[0]?.content[0]?.text, "again");
		assert.equal(server.requests.filter((request) => request.generate === false).length, 1);
		assert.equal(httpRequests, 0);
	} finally {
		await server.close();
	}
});

test("resumed sessions prewarm once without replaying restored history", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => successEvents("warm_resume"),
		() => successEvents("resp_resume", "resumed response"),
	]);
	try {
		const harness = createProviderHarnessWithEvents();
		const model = {
			provider: "openai",
			api: "openai-responses",
			id: "gpt-5.5",
			baseUrl: server.url,
			headers: {},
			input: ["text"],
			reasoning: false,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		};
		const ctx = providerEventContext(model, { systemPrompt: "stable system" });
		await emitHandlers(harness, "session_start", { type: "session_start", reason: "resume" }, ctx);
		await emitHandlers(harness, "before_agent_start", {
			type: "before_agent_start",
			prompt: "new message",
			systemPrompt: "stable system",
		}, ctx);
		const result = await harness.providers.openai.streamSimple(
			model,
			{
				systemPrompt: "stable system",
				messages: [
					{ role: "user", content: "restored user" },
					{
						role: "assistant",
						api: "openai-responses",
						provider: "openai",
						model: "gpt-5.5",
						content: [{ type: "text", text: "restored assistant" }],
						usage: {
							input: 0,
							output: 0,
							cacheRead: 0,
							cacheWrite: 0,
							totalTokens: 0,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						},
						stopReason: "stop",
						timestamp: 1,
					},
					{ role: "user", content: "new message" },
				],
				tools: [],
			},
			{ apiKey: "pi-resolved-api-key", sessionId: "pi-session" },
		).result();

		assert.equal(result.content[0]?.text, "resumed response");
		assert.equal(server.requests.length, 2);
		assert.equal(server.requests[0]?.generate, false);
		assert.equal(server.requests[0]?.input.length, 1);
		assert.equal(server.requests[0]?.input[0].role, "developer");
		assert.equal(server.requests[0]?.input[0].content[0].text, "stable system");
		assert.equal(server.requests[0]?.instructions, undefined);
		assert.equal(server.requests[1]?.previous_response_id, "warm_resume");
		assert.equal(server.requests[1]?.input.length, 3);
		assert.equal(server.requests.filter((request) => request.generate === false).length, 1);
	} finally {
		await server.close();
	}
});

test("max reasoning stays identical between startup prewarm and first request", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => successEvents("warm_max"),
		() => successEvents("resp_max", "ok"),
	]);
	try {
		const harness = createProviderHarnessWithEvents();
		const model = {
			provider: "openai",
			api: "openai-responses",
			id: "gpt-5.6-sol",
			baseUrl: server.url,
			headers: {},
			input: ["text"],
			reasoning: true,
			thinkingLevelMap: { max: "max" },
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		};
		const ctx = providerEventContext(model, { thinkingLevel: "max" });
		await emitHandlers(harness, "session_start", { type: "session_start", reason: "startup" }, ctx);
		await harness.providers.openai.streamSimple(
			model,
			{
				systemPrompt: "",
				messages: [{ role: "user", content: "hello" }],
				tools: [],
			},
			{
				apiKey: "pi-resolved-api-key",
				sessionId: "pi-session",
				reasoning: "max",
			},
		).result();

		assert.equal(server.requests[0]?.reasoning?.effort, "max");
		assert.equal(server.requests[1]?.reasoning?.effort, "max");
		assert.equal(server.requests[1]?.previous_response_id, "warm_max");
	} finally {
		await server.close();
	}
});
