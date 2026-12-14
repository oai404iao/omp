import assert from "node:assert/strict";
import test from "node:test";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { buildCodexCompactionCheckpoint } from "@oai404iao/pi-codex-core/internal/adapter/compaction/checkpoint";
import { requestOpenAINativeCompaction } from "@oai404iao/pi-codex-core/internal/adapter/compaction/request";
import { createProviderHarness } from "./support/openai-codex-test-support.js";
import { installImmediateRetryTimers, runCodexProvider, writeSettings, successSseResponse } from "./provider-shim-http-status-fixtures.js";

test("normal OpenAI requests do not compact inline inside a tool turn", async () => {
	writeSettings({
		webSocketEnabled: false,
	});
	const provider = createProviderHarness().providers.openai;
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return successSseResponse();
	}) as typeof fetch;

	const stream = provider.streamSimple(
		{
			provider: "openai",
			api: "openai-responses",
			id: "gpt-5.5",
			baseUrl: "https://example.test/v1",
			headers: {},
			input: ["text"],
			reasoning: false,
			contextWindow: 400_000,
			maxTokens: 16_384,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		},
		{ systemPrompt: "", messages: [{ role: "user", content: "hello" }], tools: [] },
		{ apiKey: "plain-api-key" },
	);
	const result = await stream.result();

	assert.equal(result.stopReason, "stop", result.errorMessage);
	assert.equal("context_management" in requestBody, false);
});

test("Codex Responses compaction checkpoints retain user and delegated-task messages", () => {
	const compaction = { type: "compaction", encrypted_content: "managed-encrypted" };
	const user = { type: "message", role: "user", content: [{ type: "input_text", text: "retained" }] };
	const delegatedTask = {
		type: "agent_message",
		author: "/root",
		recipient: "/root/worker",
		content: [
			{ type: "input_text", text: "Message Type: TASK\nDelegate this work" },
			{ type: "encrypted_content", encrypted_content: "delegated-task-state" },
		],
	};
	const result = buildCodexCompactionCheckpoint([
		{ type: "message", role: "developer", content: [{ type: "input_text", text: "stale instructions" }] },
		user,
		delegatedTask,
		{
			type: "agent_message",
			content: [{ type: "input_text", text: "Message Type: FINAL_ANSWER\ncompleted child task" }],
		},
		{ type: "message", role: "assistant", content: [{ type: "output_text", text: "stale reply" }] },
		{ type: "function_call", id: "fc_old", call_id: "call_old", name: "read", arguments: "{}" },
	], compaction);

	assert.deepEqual(result, [user, delegatedTask, compaction]);
});

test("native compaction supports Responses compaction only", async () => {
	const model = {
		provider: "openai",
		api: "openai-responses",
		id: "gpt-5.5",
		baseUrl: "https://example.test/v1",
		headers: {},
		input: ["text"],
		reasoning: false,
		contextWindow: 400_000,
		maxTokens: 16_384,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	} as any;
	const context = {
		systemPrompt: "system",
		messages: [{ role: "user", content: "hello", timestamp: 1 }],
		tools: [],
	} as any;
	writeSettings({ webSocketEnabled: false, service_tier: "priority" });
	const settings = loadModelSettings(model);
	const requests: Array<{ url: string; body: any; headers: Headers }> = [];
	globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body));
		requests.push({ url: String(url), body, headers: new Headers(init?.headers as HeadersInit) });
		return successSseResponse([{ type: "compaction", encrypted_content: "managed-encrypted" }]);
	}) as typeof fetch;

	const responses = await requestOpenAINativeCompaction(model, context, {
		mode: "responses",
		apiKey: "key",
		sessionId: "session-1",
		settings: settings as any,
	});
	await assert.rejects(requestOpenAINativeCompaction(model, context, {
		mode: "responses-compact" as any,
		apiKey: "key",
		settings: {
			...settings,
			openaiTransport: "websocket",
			compactionMode: "responses-compact",
		} as any,
	}), /Only Responses compaction_trigger/);

	assert.deepEqual(responses, [
		{ type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] },
		{ type: "compaction", encrypted_content: "managed-encrypted" },
	]);
	assert.equal(requests[0]?.url, "https://example.test/v1/responses");
	assert.equal(requests[0]?.body.stream, true);
	assert.equal(requests[0]?.headers.get("accept"), "text/event-stream");
	assert.equal(requests[0]?.headers.get("session_id"), null);
	assert.equal(requests[0]?.headers.get("session-id"), requests[0]?.body.prompt_cache_key);
	assert.equal(requests[0]?.headers.get("x-codex-beta-features"), "remote_compaction_v2");
	assert.equal("context_management" in requests[0]!.body, false);
	assert.deepEqual(requests[0]?.body.input.at(-1), { type: "compaction_trigger" });
	assert.equal(requests[0]?.body.service_tier, "priority");
	assert.equal(JSON.stringify(requests[0]?.body).includes("compact_threshold"), false);
	assert.equal(requests.length, 1);
});

test("OpenAI Responses accepts plain API keys without account-id extraction", async () => {
	let authHeader: string | null = null;
	let accountHeader: string | null = null;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		const headers = new Headers(init?.headers as HeadersInit);
		authHeader = headers.get("authorization");
		accountHeader = headers.get("chatgpt-account-id");
		return successSseResponse();
	}) as typeof fetch;

	const result = await runCodexProvider({ apiKey: "plain-api-key" }, { provider: "openai", api: "openai-responses" });

	assert.equal(result.stopReason, "stop");
	assert.equal(authHeader, "Bearer plain-api-key");
	assert.equal(accountHeader, null);
});

test("OpenAI Responses treats /responses baseUrl as complete endpoint", async () => {
	let requestedUrl = "";
	globalThis.fetch = (async (url: RequestInfo | URL) => {
		requestedUrl = String(url);
		return successSseResponse();
	}) as typeof fetch;

	const result = await runCodexProvider({ apiKey: "plain-api-key" }, { provider: "openai", api: "openai-responses", baseUrl: "https://example.test/v1/responses" });

	assert.equal(result.stopReason, "stop");
	assert.equal(requestedUrl, "https://example.test/v1/responses");
});

test("SSE response-header timeout uses configured stream timeout", async () => {
	installImmediateRetryTimers();
	globalThis.fetch = ((_url: RequestInfo | URL, init?: RequestInit) =>
		new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () => reject((init.signal as AbortSignal).reason), { once: true });
		})) as typeof fetch;

	const result = await runCodexProvider({ timeoutMs: 1 });

	assert.equal(result.stopReason, "error");
	assert.match(result.errorMessage, /Codex Responses SSE response headers timed out after 1ms/);
	assert.doesNotMatch(result.errorMessage, /20000ms/);
});
