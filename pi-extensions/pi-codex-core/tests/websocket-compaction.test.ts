import assert from "node:assert/strict";
import test from "node:test";
import { requestOpenAINativeCompaction } from "@oai404iao/pi-codex-core/internal/adapter/compaction/request";
import { startWebSocketServer, successEvents } from "./support/websocket-test-support.js";
import { loadSettings } from "@oai404iao/pi-codex-runtime/internal/settings";
import { createProviderHarness, createProviderHarnessWithEvents, writeSettings, emitHandlers, assertEventually, providerEventContext, runOpenAIProvider } from "./provider-shim-websocket-fixtures.js";

test("OpenAI Responses compaction reuses the cached WebSocket continuation", async () => {
	writeSettings("websocket-cached");
	const compactionItem = {
		type: "compaction",
		id: "cmp_1",
		encrypted_content: "opaque-compaction-state",
	};
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "first"),
		() => [
			{ type: "response.created", response: { id: "resp_compact" } },
			{ type: "response.output_item.done", output_index: 0, item: compactionItem },
			{
				type: "response.completed",
				response: {
					id: "resp_compact",
					status: "completed",
					output: [compactionItem],
					usage: {
						input_tokens: 0,
						output_tokens: 0,
						total_tokens: 0,
						input_tokens_details: { cached_tokens: 0 },
					},
				},
			},
		],
		() => successEvents("resp_after", "after compaction"),
	]);
	const model = {
		provider: "openai",
		api: "openai-responses",
		id: "gpt-5.5",
		baseUrl: server.url,
		headers: {},
		input: ["text"],
		reasoning: false,
		contextWindow: 400_000,
		maxTokens: 16_384,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	} as any;
	try {
		const compactionTurnId =
			"0198e2c6-7a5b-7c03-9d1e-2f3a4b5c6d7e";
		const provider = createProviderHarness().openai;
		const first = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);
		const output = await requestOpenAINativeCompaction(model, {
			systemPrompt: "",
			messages: [
				{ role: "user", content: "hello", timestamp: 1 },
				first,
			],
			tools: [],
		}, {
			mode: "responses",
			apiKey: "pi-resolved-api-key",
			sessionId: "pi-session",
			turnId: compactionTurnId,
			settings: loadSettings(),
		});

		assert.deepEqual(output, [
			{ type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] },
			compactionItem,
		]);
		assert.equal(server.connections, 1);
		assert.equal(server.requests.length, 2);
		assert.equal(server.requests[1]?.type, "response.create");
		assert.equal(server.requests[1]?.previous_response_id, "resp_1");
		assert.deepEqual(server.requests[1]?.input, [{ type: "compaction_trigger" }]);
		assert.equal(
			server.requests[1]?.client_metadata?.turn_id,
			compactionTurnId,
		);
		assert.equal(server.handshakes[0]?.headers["x-codex-beta-features"], "remote_compaction_v2");

		const checkpointMessage = {
			role: "assistant",
			content: output.map((checkpointItem) => ({
				type: "thinking",
				thinking: "",
				thinkingSignature: JSON.stringify(checkpointItem),
				redacted: true,
			})),
			api: "openai-responses",
			provider: "openai",
			model: "gpt-5.5",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: Date.now(),
		};
		const after = await runOpenAIProvider(provider, server.url, [
			checkpointMessage,
			{ role: "user", content: "continue after compaction" },
		]);
		assert.equal(after.content[0]?.text, "after compaction");
		assert.equal(server.connections, 1);
		assert.equal(server.requests[2]?.previous_response_id, undefined);
		assert.equal(server.requests[2]?.input.at(-1)?.content[0]?.text, "continue after compaction");
	} finally {
		await server.close();
	}
});

test("OpenAI Responses WebSocket compaction retries a missing continuation with full context", async () => {
	writeSettings("websocket-cached");
	const compactionItem = { type: "compaction", encrypted_content: "recovered-state" };
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "first"),
		() => [{
			type: "error",
			status: 400,
			error: {
				type: "invalid_request_error",
				code: "previous_response_not_found",
				message: "Previous response was not found.",
			},
		}],
		() => [
			{ type: "response.created", response: { id: "resp_compact" } },
			{ type: "response.output_item.done", output_index: 0, item: compactionItem },
			{
				type: "response.completed",
				response: {
					id: "resp_compact",
					status: "completed",
					output: [compactionItem],
					usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
				},
			},
		],
	]);
	const model = {
		provider: "openai",
		api: "openai-responses",
		id: "gpt-5.5",
		baseUrl: server.url,
		headers: {},
		input: ["text"],
		reasoning: false,
		contextWindow: 400_000,
		maxTokens: 16_384,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	} as any;
	try {
		const provider = createProviderHarness().openai;
		const first = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);
		await requestOpenAINativeCompaction(model, {
			systemPrompt: "",
			messages: [
				{ role: "user", content: "hello", timestamp: 1 },
				first,
			],
			tools: [],
		}, {
			mode: "responses",
			apiKey: "pi-resolved-api-key",
			sessionId: "pi-session",
			settings: loadSettings(),
		});

		assert.equal(server.connections, 2);
		assert.equal(server.requests[1]?.previous_response_id, "resp_1");
		assert.equal(server.requests[2]?.previous_response_id, undefined);
		assert.equal(server.requests[2]?.input.at(-1)?.type, "compaction_trigger");
		assert.equal(server.requests[2]?.input.length, 3);
	} finally {
		await server.close();
	}
});

test("strict OpenAI Responses WebSocket compaction opportunistically reuses exact continuation", async () => {
	writeSettings("websocket");
	const compactionItem = { type: "compaction", encrypted_content: "strict-state" };
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "first"),
		() => [
			{ type: "response.created", response: { id: "resp_compact" } },
			{ type: "response.output_item.done", output_index: 0, item: compactionItem },
			{
				type: "response.completed",
				response: {
					id: "resp_compact",
					status: "completed",
					output: [compactionItem],
					usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
				},
			},
		],
	]);
	const model = {
		provider: "openai",
		api: "openai-responses",
		id: "gpt-5.5",
		baseUrl: server.url,
		headers: {},
		input: ["text"],
		reasoning: false,
		contextWindow: 400_000,
		maxTokens: 16_384,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	} as any;
	try {
		const first = await runOpenAIProvider(
			createProviderHarness().openai,
			server.url,
			[{ role: "user", content: "hello" }],
		);
		await requestOpenAINativeCompaction(model, {
			systemPrompt: "",
			messages: [
				{ role: "user", content: "hello", timestamp: 1 },
				first,
			],
			tools: [],
		}, {
			mode: "responses",
			apiKey: "pi-resolved-api-key",
			sessionId: "pi-session",
			settings: loadSettings(),
		});

		assert.equal(server.connections, 1);
		assert.equal(server.requests[1]?.previous_response_id, "resp_1");
		assert.deepEqual(server.requests[1]?.input, [{ type: "compaction_trigger" }]);
		assert.equal(server.requests[1]?.input.at(-1)?.type, "compaction_trigger");
	} finally {
		await server.close();
	}
});

test("strict OpenAI Responses WebSocket compaction can consume a prewarm continuation", async () => {
	writeSettings("websocket");
	const compactionItem = { type: "compaction", encrypted_content: "prewarm-state" };
	const server = await startWebSocketServer([
		() => successEvents("warm_1"),
		() => [
			{ type: "response.created", response: { id: "resp_compact" } },
			{ type: "response.output_item.done", output_index: 0, item: compactionItem },
			{
				type: "response.completed",
				response: {
					id: "resp_compact",
					status: "completed",
					output: [compactionItem],
					usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
				},
			},
		],
	]);
	const model = {
		provider: "openai",
		api: "openai-responses",
		id: "gpt-5.5",
		baseUrl: server.url,
		headers: {},
		input: ["text"],
		reasoning: false,
		contextWindow: 400_000,
		maxTokens: 16_384,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	} as any;
	try {
		const harness = createProviderHarnessWithEvents();
		const ctx = providerEventContext(model, { headers: {} });
		await emitHandlers(harness, "session_start", { type: "session_start", reason: "startup" }, ctx);
		await assertEventually(() => server.requests.length === 1);
		await requestOpenAINativeCompaction(model, {
			systemPrompt: "",
			messages: [{ role: "user", content: "hello", timestamp: 1 }],
			tools: [],
		}, {
			mode: "responses",
			apiKey: "pi-resolved-api-key",
			sessionId: "pi-session",
			settings: loadSettings(),
		});

		assert.equal(server.connections, 1);
		assert.equal(server.requests[0]?.generate, false);
		assert.equal(server.requests[1]?.previous_response_id, "warm_1");
		assert.equal(server.requests[1]?.input[0]?.content[0]?.text, "hello");
		assert.equal(server.requests[1]?.input[1]?.type, "compaction_trigger");
	} finally {
		await server.close();
	}
});

test("OpenAI Responses WebSocket compaction accepts Pi-resolved Authorization without an API key", async () => {
	writeSettings("websocket");
	const compactionItem = { type: "compaction", encrypted_content: "header-auth-state" };
	const server = await startWebSocketServer([
		() => [
			{ type: "response.created", response: { id: "resp_compact" } },
			{ type: "response.output_item.done", output_index: 0, item: compactionItem },
			{
				type: "response.completed",
				response: {
					id: "resp_compact",
					status: "completed",
					output: [compactionItem],
					usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
				},
			},
		],
	]);
	try {
		await requestOpenAINativeCompaction({
			provider: "openai",
			api: "openai-responses",
			id: "gpt-5.5",
			baseUrl: server.url,
			headers: {},
			input: ["text"],
			reasoning: false,
			contextWindow: 400_000,
			maxTokens: 16_384,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		} as any, {
			systemPrompt: "",
			messages: [{ role: "user", content: "compact me", timestamp: 1 }],
			tools: [],
		}, {
			mode: "responses",
			apiKey: "",
			headers: { Authorization: "Bearer pi-header-token" },
			sessionId: "pi-session",
			settings: loadSettings(),
		});

		assert.equal(server.handshakes[0]?.headers.authorization, "Bearer pi-header-token");
		assert.equal(server.requests[0]?.input.at(-1)?.type, "compaction_trigger");
	} finally {
		await server.close();
	}
});
