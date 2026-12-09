import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { buildCodexCompactionCheckpoint } from "@oai404iao/pi-codex-core/internal/adapter/compaction/checkpoint";
import { buildWebSearchStatusText, extractWebSearchProgress, mergeWebSearchActivity, WEB_SEARCH_ACTIVITY_MESSAGE_TYPE } from "@oai404iao/pi-codex-tools/internal/tools/web-search/activity";
import { requestOpenAINativeCompaction } from "@oai404iao/pi-codex-core/internal/adapter/compaction/request";
import { fixtureToolProtocols } from "./support/tool-protocols.js";
import { withHttpStatusPrefix } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/errors";
import { withResponsesLiteWebSocketMetadata } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/lite";
import { decodeWebSearchActivityTextSignature } from "@oai404iao/pi-codex-runtime/internal/providers/responses/signatures";
import { codexJwt, createProviderHarness } from "./support/openai-codex-test-support.js";

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;
const originalPiCodingAgentDir = process.env.PI_CODING_AGENT_DIR;
const settingsRoots: string[] = [];

function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		return `{${Object.entries(value as Record<string, unknown>)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
			.join(",")}}`;
	}
	return JSON.stringify(value);
}

function sha256(value: unknown): string {
	return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

interface FetchFactory {
	(): Response;
}

afterEach(() => {
	globalThis.fetch = originalFetch;
	globalThis.setTimeout = originalSetTimeout;
	if (originalPiCodingAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = originalPiCodingAgentDir;
	for (const root of settingsRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
	writeSettings({ openaiTransport: "sse" });
});

function installImmediateRetryTimers(): void {
	globalThis.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
		if (delay === 20_000) return 0 as unknown as ReturnType<typeof setTimeout>;
		queueMicrotask(() => {
			if (typeof callback === "function") {
				callback(...args);
			}
		});
		return 0 as unknown as ReturnType<typeof setTimeout>;
	}) as unknown as typeof setTimeout;
}

function createCodexProvider(): any {
	return createProviderHarness().providers["openai-codex"];
}

function mockFetch(factories: FetchFactory[]): () => number {
	let calls = 0;
	globalThis.fetch = (async () => {
		const factory = factories[Math.min(calls, factories.length - 1)];
		calls++;
		return factory();
	}) as typeof fetch;
	return () => calls;
}

async function runCodexProvider(
	streamOptions: Record<string, unknown> = {},
	modelOverrides: Record<string, unknown> = {},
	tools: any[] = [],
	contextOverrides: Record<string, unknown> = {},
): Promise<any> {
	const provider = createCodexProvider();
	const stream = provider.streamSimple(
		{
			provider: "openai-codex",
			api: "openai-codex-responses",
			id: "gpt-5.5",
			baseUrl: "https://example.test/backend-api",
			headers: {},
			input: ["text"],
			reasoning: false,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			...modelOverrides,
		},
		{
			systemPrompt: "",
			messages: [{ role: "user", content: "hello" }],
			tools,
			...contextOverrides,
		},
		{ apiKey: codexJwt(), transport: "sse", ...streamOptions },
	);
	return stream.result();
}

function writeSettings(value: Record<string, unknown>): void {
	const root = mkdtempSync(join(tmpdir(), "pi-codex-settings-"));
	settingsRoots.push(root);
	const agentDir = join(root, "agent");
	const configDir = join(agentDir, "extensions", "pi-codex-minimal-tools");
	mkdirSync(configDir, { recursive: true });
	writeFileSync(join(configDir, "config.json"), JSON.stringify(value));
	process.env.PI_CODING_AGENT_DIR = agentDir;
}

function writeModels(value: unknown): void {
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	assert.ok(agentDir);
	const configDir = join(agentDir, "extensions", "pi-codex-minimal-tools");
	mkdirSync(configDir, { recursive: true });
	writeFileSync(join(configDir, "models.json"), JSON.stringify(value));
}

function errorResponse(status: number, body: unknown, statusText = "Error"): Response {
	return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, statusText });
}

function successSseResponse(output: unknown[] = []): Response {
	const event = {
		type: "response.completed",
		response: {
			id: "resp_ok",
			status: "completed",
			output,
			usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 } },
		},
	};
	return new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function streamReadErrorSseResponse(sequenceNumber = 0): Response {
	const event = {
		type: "error",
		sequence_number: sequenceNumber,
		error: {
			type: "upstream_error",
			message: "stream_read_error",
			code: "stream_read_error",
		},
	};
	return new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function customApplyPatchSseResponse(): Response {
	const patch = "*** Begin Patch\n*** Add File: a.txt\n+x\n*** End Patch\n";
	const events = [
		{ type: "response.created", response: { id: "resp_custom" } },
		{ type: "response.output_item.added", output_index: 0, item: { type: "custom_tool_call", id: "ctc_1", call_id: "call_1", name: "apply_patch", input: "" } },
		{ type: "response.custom_tool_call_input.delta", item_id: "ctc_1", call_id: "call_1", delta: "*** Begin Patch\n" },
		{ type: "response.custom_tool_call_input.delta", item_id: "ctc_1", call_id: "call_1", delta: "*** Add File: a.txt\n+x\n*** End Patch\n" },
		{ type: "response.output_item.done", output_index: 0, item: { type: "custom_tool_call", id: "ctc_1", call_id: "call_1", name: "apply_patch", input: patch } },
		{ type: "response.completed", response: { id: "resp_custom", status: "completed", output: [], usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 } } } },
	];
	return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function webSearchLifecycleSseResponse(options?: { includeDoneItem?: boolean; includeResultDetails?: boolean }): Response {
	const includeDoneItem = options?.includeDoneItem ?? true;
	const includeResultDetails = options?.includeResultDetails ?? true;
	const completedItem = {
		type: "web_search_call",
		id: "ws_123",
		status: "completed",
		action: {
			type: "search",
			query: "latest docs",
			...(includeResultDetails ? { sources: [{ title: "Docs", url: "https://example.com/docs" }] } : {}),
		},
		...(includeResultDetails ? { results: [{
			type: "text_result",
			snippet: "citeturn0search0 Latest documentation",
			title: "Docs",
			url: "https://example.com/docs",
		}] } : {}),
	};
	const events = [
		{ type: "response.created", response: { id: "resp_web" } },
		{ type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_123", summary: [] } },
		{ type: "response.reasoning_summary_part.added", output_index: 0, summary_index: 0, part: { type: "summary_text", text: "" } },
		{ type: "response.reasoning_summary_text.delta", output_index: 0, summary_index: 0, delta: "Need current information" },
		{ type: "response.output_item.done", output_index: 0, item: { type: "reasoning", id: "rs_123", summary: [{ type: "summary_text", text: "Need current information" }] } },
		{ type: "response.output_item.added", output_index: 1, item: { type: "web_search_call", id: "ws_123", status: "in_progress" } },
		{ type: "response.web_search_call.in_progress", item_id: "ws_123", output_index: 1, sequence_number: 5 },
		{ type: "response.web_search_call.searching", item_id: "ws_123", output_index: 1, sequence_number: 6 },
		{ type: "response.web_search_call.completed", item_id: "ws_123", output_index: 1, sequence_number: 7 },
		...(includeDoneItem ? [{ type: "response.output_item.done", output_index: 1, item: completedItem }] : []),
		{ type: "response.output_item.added", output_index: 2, item: { type: "message", id: "msg_123", role: "assistant", status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", output_index: 2, content_index: 0, delta: "Final answer" },
		{ type: "response.output_item.done", output_index: 2, item: { type: "message", id: "msg_123", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Final answer", annotations: includeResultDetails ? [] : [
			{ type: "url_citation", title: "Docs", url: "https://example.com/docs", start_index: 0, end_index: 12 },
		] }] } },
		{
			type: "response.completed",
			response: {
				id: "resp_web",
				status: "completed",
				output: includeDoneItem ? [completedItem] : [],
				usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 } },
			},
		},
	];
	return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

function enableApiKeyMode(): void {
	writeSettings({ apiKeyMode: true });
}

test("withHttpStatusPrefix adds status once", () => {
	assert.equal(withHttpStatusPrefix(503, "Service unavailable"), "HTTP 503: Service unavailable");
	assert.equal(withHttpStatusPrefix(429, "HTTP 429: Too many requests"), "HTTP 429: Too many requests");
	assert.equal(withHttpStatusPrefix(503, "HTTP 503 upstream unavailable"), "HTTP 503 upstream unavailable");
});

test("final HTTP 429 provider failure preserves friendly usage-limit text after status prefix", async () => {
	installImmediateRetryTimers();
	const fetchCalls = mockFetch([
		() => errorResponse(429, { error: { code: "usage_limit_reached", plan_type: "PLUS", message: "Upstream quota body" } }, "Too Many Requests"),
	]);

	const result = await runCodexProvider();

	assert.equal(fetchCalls(), 1);
	assert.equal(result.stopReason, "error");
	assert.equal(result.errorMessage, "HTTP 429: You have hit your ChatGPT usage limit (plus plan).");
});

test("final HTTP 503 provider failure preserves HTTP status prefix", async () => {
	installImmediateRetryTimers();
	const fetchCalls = mockFetch([
		() => errorResponse(503, { error: { code: "server_error", message: "Service unavailable" } }, "Service Unavailable"),
	]);

	const result = await runCodexProvider();

	assert.equal(fetchCalls(), 4);
	assert.equal(result.stopReason, "error");
	assert.equal(result.errorMessage, "HTTP 503: Service unavailable");
});

test("successful SSE retry hides intermediate HTTP failure", async () => {
	installImmediateRetryTimers();
	const fetchCalls = mockFetch([
		() => errorResponse(503, { error: { code: "server_error", message: "Service unavailable" } }, "Service Unavailable"),
		() => successSseResponse(),
	]);

	const result = await runCodexProvider();

	assert.equal(fetchCalls(), 2);
	assert.equal(result.stopReason, "stop");
	assert.equal(result.errorMessage, undefined);
});

test("upstream stream_read_error is surfaced for Pi's agent-level auto-retry regardless of sequence number", async () => {
	const fetchCalls = mockFetch([
		() => streamReadErrorSseResponse(37),
	]);

	const result = await runCodexProvider();

	assert.equal(fetchCalls(), 1);
	assert.equal(result.stopReason, "error");
	assert.equal(result.errorMessage, "Connection error: Codex error: stream_read_error");
});

test("global hosted web_search mode applies to every hosted model regardless of obsolete model settings", async () => {
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return successSseResponse();
	}) as typeof fetch;

	for (const [mode, access] of [
		[undefined, { external_web_access: true }],
		["cached", { external_web_access: false }],
		["indexed", { external_web_access: true, indexed_web_access: true }],
		["live", { external_web_access: true }],
	] as const) {
		writeSettings(mode === undefined ? {} : { webSearch: { mode } });
		writeModels({ version: 1, models: [{
			id: "openai-codex/gpt-5.5",
			tools: { webSearch: { implementation: "hosted", mode: "cached" } },
		}] });
		for (const [id, modalities] of [
			["gpt-5.2", {}],
			["gpt-5.5", { search_content_types: ["text", "image"] }],
		] as const) {
			const result = await runCodexProvider({}, { id }, [{
				name: "web_search", description: "Search", parameters: { type: "object", properties: {} },
			}]);
			assert.equal(result.stopReason, "stop");
			assert.deepEqual(requestBody.tools, [{ type: "web_search", ...access, ...modalities }]);
		}
	}
});

test("native web_search keeps Codex's default include and preserves explicit caller includes", async () => {
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return webSearchLifecycleSseResponse({ includeResultDetails: false });
	}) as typeof fetch;

	for (const extra of [[], ["web_search_call.action.sources"]]) {
		const result = await runCodexProvider({
			onPayload: async (payload: any) => ({ ...payload, tools: [{ type: "web_search" }], include: [...payload.include, ...extra] }),
		});
		assert.equal(result.stopReason, "stop");
		assert.deepEqual(requestBody.tools, [{ type: "web_search" }]);
		assert.deepEqual(requestBody.include, ["reasoning.encrypted_content", ...extra]);
		assert(result.content.some((block: any) => block.type === "text" && block.text.includes("https://example.com/docs")));
		assert(!result.content.some((block: any) => block.type === "toolCall"));
	}
});

test("Configured service_tier is sent while explicit request payload overrides remain authoritative", async () => {
	writeSettings({ service_tier: "priority" });
	writeModels({ version: 1, models: [{
		id: "openai-codex/gpt-5.5", serviceTierCostMultipliers: { priority: 2.5, ultrafast: 3 },
	}] });
	const model = { cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 } };
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return new Response(`data: ${JSON.stringify({
			type: "response.completed",
			response: {
				id: "resp_ok", status: "completed", output: [],
				usage: { input_tokens: 1_000_000, output_tokens: 0, total_tokens: 1_000_000 },
			},
		})}\n\n`);
	}) as typeof fetch;

	let result = await runCodexProvider({}, model);
	assert.equal(result.stopReason, "stop");
	assert.equal(requestBody.service_tier, "priority");
	assert.equal(result.usage.cost.total, 2.5);

	result = await runCodexProvider({
		onPayload: async (payload: any) => ({ ...payload, service_tier: "ultrafast" }),
	}, model);
	assert.equal(result.stopReason, "stop");
	assert.equal(requestBody.service_tier, "ultrafast");
	assert.equal(result.usage.cost.total, 3);

	result = await runCodexProvider({
		serviceTier: "flex",
		onPayload: async (payload: any) => {
			assert.equal(payload.service_tier, "flex");
			const { service_tier, ...rest } = payload;
			return rest;
		},
	}, model);
	assert.equal(result.stopReason, "stop");
	assert.equal("service_tier" in requestBody, false);
	assert.equal(result.usage.cost.total, 1);
});

test("request profile disables parallel calls while apply_patch stays a function tool", async () => {
	writeSettings({ requestProfile: { supportsParallelTools: false } });
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return successSseResponse();
	}) as typeof fetch;

	const result = await runCodexProvider({}, {}, [{
		name: "apply_patch",
		description: "Apply a patch",
		parameters: {
			type: "object",
			properties: { input: { type: "string" } },
			required: ["input"],
			additionalProperties: false,
		},
	}]);

	assert.equal(result.stopReason, "stop");
	assert.equal(requestBody.parallel_tool_calls, false);
	assert.equal(requestBody.tools[0].type, "function");
	assert.equal(requestBody.tools[0].name, "apply_patch");
});

test("Standard Responses can place the system prompt in a developer message", async () => {
	writeSettings({ requestProfile: { responsesMode: "standard", systemPromptPlacement: "developer" } });
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return successSseResponse();
	}) as typeof fetch;

	const result = await runCodexProvider({}, {}, [], { systemPrompt: "Pi system prompt" });

	assert.equal(result.stopReason, "stop");
	assert.equal("instructions" in requestBody, false);
	assert.deepEqual(requestBody.input[0], {
		type: "message",
		role: "developer",
		content: [{ type: "input_text", text: "Pi system prompt" }],
	});
	assert.equal(requestBody.input[1].role, "user");
});

test("reasoningSummary preserves the Standard auto and Lite omission wire defaults", async () => {
	writeSettings({});
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return successSseResponse();
	}) as typeof fetch;

	writeModels({
		version: 1,
		models: [{
			id: "openai-codex/gpt-5.5",
			responses: { transport: "sse" },
		}],
	});
	let result = await runCodexProvider(
		{ reasoning: "high" },
		{ reasoning: true, thinkingLevelMap: { high: "high" } },
	);
	assert.equal(result.stopReason, "stop");
	assert.deepEqual(requestBody.reasoning, {
		effort: "high",
		summary: "auto",
	});

	writeModels({
		version: 1,
		models: [{
			id: "openai-codex/gpt-5.6-sol",
			responses: { transport: "sse" },
		}],
	});
	result = await runCodexProvider(
		{ reasoning: "max" },
		{
			id: "gpt-5.6-sol",
			reasoning: true,
			thinkingLevelMap: { max: "max" },
		},
	);
	assert.equal(result.stopReason, "stop");
	assert.deepEqual(requestBody.reasoning, {
		context: "all_turns",
		effort: "max",
	});
});

test("per-model reasoningSummary none omits the Standard Responses summary field", async () => {
	writeSettings({});
	writeModels({
		version: 1,
		models: [{
			id: "openai-codex/gpt-5.5",
			responses: {
				reasoningSummary: "none",
				transport: "sse",
			},
		}],
	});
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return successSseResponse();
	}) as typeof fetch;

	const result = await runCodexProvider(
		{ reasoning: "high" },
		{ reasoning: true, thinkingLevelMap: { high: "high" } },
	);

	assert.equal(result.stopReason, "stop");
	assert.deepEqual(requestBody.reasoning, { effort: "high" });
});

test("per-model reasoningSummary can explicitly enable detailed summaries in Responses Lite", async () => {
	writeSettings({});
	writeModels({
		version: 1,
		models: [{
			id: "openai-codex/gpt-5.6-sol",
			responses: {
				reasoningSummary: "detailed",
				transport: "sse",
			},
		}],
	});
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return successSseResponse();
	}) as typeof fetch;

	const result = await runCodexProvider(
		{ reasoning: "max" },
		{
			id: "gpt-5.6-sol",
			reasoning: true,
			thinkingLevelMap: { max: "max" },
		},
	);

	assert.equal(result.stopReason, "stop");
	assert.deepEqual(requestBody.reasoning, {
		context: "all_turns",
		effort: "max",
		summary: "detailed",
	});
});

test("custom patch transport replaces only apply_patch with the canonical freeform tool", async () => {
	writeSettings({ requestProfile: { patchTransport: "custom" } });
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return customApplyPatchSseResponse();
	}) as typeof fetch;

	const result = await runCodexProvider({}, {}, [
		{
			name: "apply_patch",
			description: "Apply a patch",
			parameters: { type: "object", properties: { input: { type: "string" } }, required: ["input"], additionalProperties: false },
		},
		{
			name: "read",
			description: "Read a file",
			parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
		},
	]);

	assert.equal(result.stopReason, "toolUse");
	assert.equal(requestBody.tools[0].type, "custom");
	assert.equal(requestBody.tools[0].name, "apply_patch");
	assert.match(requestBody.tools[0].description, /FREEFORM/);
	assert.equal(requestBody.tools[0].format.type, "grammar");
	assert.equal(requestBody.tools[0].format.syntax, "lark");
	assert.match(requestBody.tools[0].format.definition, /^start: begin_patch hunk\+ end_patch/);
	assert.equal("parameters" in requestBody.tools[0], false);
	assert.equal(requestBody.tools[1].type, "function");
	assert.equal(requestBody.tools[1].name, "read");
	const toolCall = result.content.find((block: any) => block.type === "toolCall");
	assert.equal(toolCall.id, "call_1|ctc_1");
	assert.deepEqual(toolCall.arguments, { input: "*** Begin Patch\n*** Add File: a.txt\n+x\n*** End Patch\n" });
});

test("Responses Lite carries custom apply_patch and replays custom history in input", async () => {
	writeSettings({ requestProfile: { responsesMode: "lite", patchTransport: "custom" } });
	let requestBody: any;
	let requestHeaders: Headers | undefined;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		requestHeaders = new Headers(init?.headers as HeadersInit);
		return successSseResponse();
	}) as typeof fetch;

	const result = await runCodexProvider(
		{ sessionId: "pi-session" },
		{ input: ["text", "image"] },
		[{
			name: "apply_patch",
			description: "Apply a patch",
			parameters: {
				type: "object",
				properties: { input: { type: "string" } },
				required: ["input"],
				additionalProperties: false,
			},
		}],
		{
			systemPrompt: "stable instructions",
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: "inspect this" },
						{ type: "image", data: "AA==", mimeType: "image/png" },
					],
					timestamp: 1,
				},
				{
					role: "assistant",
					api: "openai-codex-responses",
					provider: "openai-codex",
					model: "gpt-5.5",
					content: [{ type: "toolCall", id: "call_patch|ctc_patch", name: "apply_patch", arguments: { input: "*** Begin Patch\n*** Add File: a.txt\n+x\n*** End Patch\n" } }],
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: "toolUse",
					timestamp: 2,
				},
				{
					role: "toolResult",
					toolCallId: "call_patch|ctc_patch",
					toolName: "apply_patch",
					content: [{ type: "text", text: "Applied patch" }],
					isError: false,
					timestamp: 3,
				},
			],
		},
	);

	assert.equal(result.stopReason, "stop");
	assert.equal("instructions" in requestBody, false);
	assert.equal("tools" in requestBody, false);
	assert.equal(requestBody.parallel_tool_calls, false);
	assert.deepEqual(requestBody.reasoning, { context: "all_turns" });
	assert.equal(requestBody.client_metadata?.ws_request_header_x_openai_internal_codex_responses_lite, undefined);
	assert.ok(
		typeof requestBody.client_metadata?.session_id === "string"
		&& /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestBody.client_metadata.session_id),
	);
	assert.equal(requestBody.client_metadata?.session_id, requestBody.prompt_cache_key);
	assert.equal(requestBody.client_metadata?.thread_id, requestHeaders?.get("thread-id"));
	assert.equal(requestBody.client_metadata?.["x-codex-window-id"], requestHeaders?.get("x-codex-window-id"));
	assert.ok(
		typeof requestBody.client_metadata?.turn_id === "string"
		&& /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestBody.client_metadata.turn_id),
	);
	assert.match(requestBody.client_metadata?.["x-codex-installation-id"] ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
	const sseTurnMetadata = JSON.parse(requestBody.client_metadata?.["x-codex-turn-metadata"] ?? "{}");
	assert.equal(sseTurnMetadata.request_kind, "turn");
	assert.equal(sseTurnMetadata.session_id, requestBody.client_metadata?.session_id);
	assert.equal(sseTurnMetadata.turn_id, requestBody.client_metadata?.turn_id);
	assert.equal(sseTurnMetadata.installation_id, requestBody.client_metadata?.["x-codex-installation-id"]);
	assert.equal(requestBody.client_metadata?.["x-codex-ws-stream-request-start-ms"], undefined);
	assert.equal(requestHeaders?.get("x-openai-internal-codex-responses-lite"), "true");
	assert.equal(requestBody.input[0].type, "additional_tools");
	assert.equal(requestBody.input[0].role, "developer");
	assert.equal(requestBody.input[0].tools[0].type, "namespace");
	assert.equal(requestBody.input[0].tools[0].name, "functions");
	assert.equal(requestBody.input[0].tools[0].tools[0].type, "custom");
	assert.equal(requestBody.input[0].tools[0].tools[0].name, "apply_patch");
	assert.equal(requestBody.input[0].tools[0].tools[0].format.syntax, "lark");
	assert.match(requestBody.input[1].id, /^msg_[0-9a-f-]{14}5[0-9a-f-]+$/);
	assert.deepEqual(requestBody.input[1], {
		type: "message",
		id: requestBody.input[1].id,
		role: "developer",
		content: [{ type: "input_text", text: "stable instructions" }],
	});
	const image = requestBody.input[2].content.find((item: any) => item.type === "input_image");
	assert.ok(image);
	assert.equal("detail" in image, false);
	assert.equal(requestBody.input[3].type, "custom_tool_call");
	assert.equal(requestBody.input[3].name, "apply_patch");
	assert.match(requestBody.input[3].input, /^\*\*\* Begin Patch/);
	assert.equal(requestBody.input[4].type, "custom_tool_call_output");
	assert.equal(requestBody.input[4].call_id, "call_patch");
	assert.equal(requestBody.input[4].output, "Applied patch");
});

test("Responses Lite namespace function tools normalize strict to false", async () => {
	writeSettings({ requestProfile: { responsesMode: "lite" } });
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return successSseResponse();
	}) as typeof fetch;

	await runCodexProvider({}, {}, [{
		name: "read",
		description: "Read a file",
		parameters: {
			type: "object",
			properties: { path: { type: "string" } },
			required: ["path"],
			additionalProperties: false,
		},
	}]);

	assert.equal(requestBody.input[0]?.tools[0]?.type, "namespace");
	assert.equal(requestBody.input[0]?.tools[0]?.name, "functions");
	assert.equal(requestBody.input[0]?.tools[0]?.tools[0]?.type, "function");
	assert.equal(requestBody.input[0]?.tools[0]?.tools[0]?.strict, false);
});

test("Responses Lite emits the reviewed Codex namespace compatibility serialization", async () => {
	writeSettings({ requestProfile: { responsesMode: "lite" } });
	let requestBody: any;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		requestBody = JSON.parse(String(init?.body));
		return successSseResponse();
	}) as typeof fetch;

	await runCodexProvider({}, {}, [
		{
			name: "web_search",
			description: "Pi web schema must not be forwarded",
			parameters: { type: "object", properties: {} },
		},
		{
			name: "image_generation",
			description: "Pi image schema must not be forwarded",
			parameters: { type: "object", properties: { prompt: { type: "string" } } },
		},
	]);

	const reservedNamespaces = requestBody.input[0].tools.filter(
		(tool: any) => tool.type === "namespace" && (tool.name === "web" || tool.name === "image_gen"),
	);
	assert.equal(requestBody.input[0].tools.length, 2);
	assert.equal(reservedNamespaces.length, 2);
	assert.deepEqual(reservedNamespaces.map((tool: any) => tool.name), ["web", "image_gen"]);
	const { localCompatibilitySerialization: { namespaces } } = JSON.parse(readFileSync(new URL(
		"../../pi-extensions/pi-codex-runtime/provenance/openai-codex-a1604a8c-tool-declarations.json", import.meta.url,
	), "utf8"));
	assert.equal(
		sha256(reservedNamespaces[0]),
		namespaces.web_search.canonicalJsonSha256,
	);
	assert.equal(
		sha256(reservedNamespaces[1]),
		namespaces.image_generation.canonicalJsonSha256,
	);
});

test("Responses Lite native compaction preserves the envelope and refuses the removed unary route", async () => {
	writeSettings({});
	writeModels({
		version: 1,
		models: [{
			id: "openai/gpt-5.6-sol",
			responses: { transport: "sse" },
		}],
	});
	const model = {
		provider: "openai",
		api: "openai-responses",
		id: "gpt-5.6-sol",
		baseUrl: "https://example.test/v1",
		headers: {},
		input: ["text", "image"],
		reasoning: false,
		contextWindow: 400_000,
		maxTokens: 16_384,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	} as any;
	const context = {
		systemPrompt: "stable instructions",
		messages: [{ role: "user", content: "compact this", timestamp: 1 }],
		tools: [{
			name: "apply_patch",
			description: "Apply a patch",
			parameters: {
				type: "object",
				properties: { input: { type: "string" } },
				required: ["input"],
				additionalProperties: false,
			},
		}],
	} as any;
	const settings = loadModelSettings(model);
	assert.equal(settings.requestProfile.responsesMode, "lite");
	assert.equal(settings.compactionMode, "responses");
	assert.equal(settings.openaiTransport, "sse");

	const requests: Array<{ url: string; body: any; headers: Headers }> = [];
	globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body));
		requests.push({ url: String(url), body, headers: new Headers(init?.headers as HeadersInit) });
		return successSseResponse([{ type: "compaction", encrypted_content: "lite-state" }]);
	}) as typeof fetch;

	const responses = await requestOpenAINativeCompaction(model, context, {
		mode: "responses",
		apiKey: "plain-api-key",
		sessionId: "lite-session",
		settings,
		getToolProtocols: () => fixtureToolProtocols,
	});
	await assert.rejects(requestOpenAINativeCompaction(model, context, {
		mode: "responses-compact" as any,
		apiKey: "plain-api-key",
		headers: { "x-openai-internal-codex-responses-lite": null },
		settings: {
			...settings,
			compactionMode: "responses-compact" as any,
		},
	}), /Only Responses compaction_trigger/);

	assert.deepEqual(responses, [
		{ type: "message", role: "user", content: [{ type: "input_text", text: "compact this" }] },
		{ type: "compaction", encrypted_content: "lite-state" },
	]);
	assert.equal(requests.length, 1);
	assert.equal(requests[0]?.headers.get("x-openai-internal-codex-responses-lite"), "true");
	for (const request of requests) {
		assert.equal("instructions" in request.body, false);
		assert.equal("tools" in request.body, false);
		assert.equal(request.body.parallel_tool_calls, false);
		assert.deepEqual(request.body.reasoning, { context: "all_turns" });
		assert.equal(request.body.input[0]?.type, "additional_tools");
		assert.equal(request.body.input[0]?.role, "developer");
		assert.equal(request.body.input[0]?.tools[0]?.type, "namespace");
		assert.equal(request.body.input[0]?.tools[0]?.name, "functions");
		assert.equal(request.body.input[0]?.tools[0]?.tools[0]?.type, "custom");
		assert.equal(request.body.input[0]?.tools[0]?.tools[0]?.name, "apply_patch");
	}
	assert.deepEqual(requests[0]?.body.input.at(-1), { type: "compaction_trigger" });
});

test("Responses Lite adds its WebSocket signal only to WebSocket client metadata", () => {
	const body = { client_metadata: { existing: "value" } };
	assert.equal(withResponsesLiteWebSocketMetadata(body, "standard"), body);
	assert.deepEqual(withResponsesLiteWebSocketMetadata(body, "lite"), {
		client_metadata: {
			existing: "value",
			ws_request_header_x_openai_internal_codex_responses_lite: "true",
		},
	});
});

test("web search special events merge with output items into one rendered activity", async () => {
	const harness = createProviderHarness();
	globalThis.fetch = (async () => webSearchLifecycleSseResponse()) as typeof fetch;

	const stream = harness.providers["openai-codex"].streamSimple(
		{
			provider: "openai-codex",
			api: "openai-codex-responses",
			id: "gpt-5.5",
			baseUrl: "https://example.test/backend-api",
			headers: {},
			input: ["text"],
			reasoning: false,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		},
		{ systemPrompt: "", messages: [{ role: "user", content: "hello" }], tools: [] },
		{ apiKey: codexJwt(), transport: "sse" },
	);
	const updates: Array<{ type: string; content: any[] }> = [];
	for await (const event of stream) {
		if ("partial" in event) {
			updates.push({
				type: event.type,
				content: event.partial.content.map((block: any) => ({ ...block })),
			});
		}
	}
	const result = await stream.result();
	for (const handler of harness.handlers.agent_end ?? []) await handler({});
	await new Promise((resolve) => setTimeout(resolve, 0));

	assert.equal(result.stopReason, "stop");
	assert.equal(harness.messages.length, 0, "web search activity must not wait in pi.sendMessage's steer queue");
	assert.deepEqual(result.content.map((block: any) => block.type), ["thinking", "text", "text"]);
	assert.match((result.content[1] as any).text, /Searched the web.*latest docs/);
	assert.match((result.content[1] as any).textSignature, /^pi:web-search-activity:ws_123/);
	const replayItem = decodeWebSearchActivityTextSignature((result.content[1] as any).textSignature);
	assert.equal(replayItem?.id, "ws_123");
	assert.equal(replayItem?.results?.[0]?.snippet, "citeturn0search0 Latest documentation");
	assert.equal((result.content[2] as any).text, "Final answer");
	const searchUpdateIndex = updates.findIndex((update) =>
		update.content.some((block) => block.type === "text" && /Searching the web|Searched the web/.test(block.text)));
	const finalAnswerUpdateIndex = updates.findIndex((update) =>
		update.content.some((block) => block.type === "text" && block.text === "Final answer"));
	assert.ok(searchUpdateIndex >= 0);
	assert.ok(finalAnswerUpdateIndex > searchUpdateIndex, "web search activity should render before the final reply");

	const theme = {
		bg(_color: string, text: string) { return text; },
		fg(_color: string, text: string) { return text; },
		bold(text: string) { return text; },
	};
	const component = harness.renderers[WEB_SEARCH_ACTIVITY_MESSAGE_TYPE]({
		content: "legacy activity",
		details: {
			searches: [{
				callId: "ws_123",
				status: "completed",
				completed: true,
				query: "latest docs",
				queries: [],
				sources: [
					{ title: "Docs", url: "https://www.example.com/docs" },
					{ title: "Other", url: "https://openai.com/codex" },
					{ title: "Duplicate", url: "https://example.com/other" },
				],
			}],
		},
	}, { expanded: false }, theme);
	const renderedActivity = component.render(120).join("\n");
	assert.match(renderedActivity, /Searched the web for latest docs/);
	assert.match(renderedActivity, /example\.com.*openai\.com/);
});

test("web search special events render even when no output item is returned", async () => {
	const harness = createProviderHarness();
	globalThis.fetch = (async () => webSearchLifecycleSseResponse({ includeDoneItem: false })) as typeof fetch;

	const stream = harness.providers.openai.streamSimple(
		{
			provider: "openai",
			api: "openai-responses",
			id: "gpt-5.5",
			baseUrl: "https://example.test/v1",
			headers: {},
			input: ["text"],
			reasoning: false,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		},
		{ systemPrompt: "", messages: [{ role: "user", content: "hello" }], tools: [] },
		{ apiKey: "plain-api-key", transport: "sse" },
	);
	const result = await stream.result();
	for (const handler of harness.handlers.agent_end ?? []) await handler({});
	await new Promise((resolve) => setTimeout(resolve, 0));

	assert.equal(result.stopReason, "stop");
	assert.equal(harness.messages.length, 0);
	const activity = result.content.find((block: any) => block.type === "text" && block.textSignature?.startsWith("pi:web-search-activity:"));
	assert.ok(activity);
	assert.match(activity.text, /Searched the web/);
});

test("web search progress parsing and action merging preserve authoritative detail", () => {
	const progress = extractWebSearchProgress({
		type: "response.web_search_call.searching",
		item_id: "ws_1",
		output_index: 2,
	});
	assert.deepEqual(progress, {
		callId: "ws_1",
		status: "searching",
		completed: false,
		queries: [],
		sources: [],
	});

	const merged = mergeWebSearchActivity(progress, {
		callId: "ws_1",
		status: "completed",
		completed: true,
		actionType: "find_in_page",
		queries: [],
		url: "https://example.com/docs",
		pattern: "streaming",
		sources: [{ title: "Docs", url: "https://example.com/docs" }],
	});
	assert.equal(buildWebSearchStatusText(merged), "Searched the web for 'streaming' in https://example.com/docs");
	assert.equal(merged.sources.length, 1);
});

test("openai provider applies request profiles with API-key Responses transport", async () => {
	writeSettings({ requestProfile: { patchTransport: "custom", supportsParallelTools: false } });
	const provider = createProviderHarness().providers.openai;
	let requestUrl = "";
	let requestBody: any;
	let accountHeader: string | null = null;
	globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
		requestUrl = String(url);
		requestBody = JSON.parse(String(init?.body));
		accountHeader = new Headers(init?.headers as HeadersInit).get("chatgpt-account-id");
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
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		},
		{
			systemPrompt: "",
			messages: [{ role: "user", content: "hello" }],
			tools: [{
				name: "apply_patch",
				description: "Apply a patch",
				parameters: { type: "object", properties: { input: { type: "string" } }, required: ["input"], additionalProperties: false },
			}],
		},
		{ apiKey: "plain-api-key" },
	);
	const result = await stream.result();

	assert.equal(result.stopReason, "stop");
	assert.equal(result.api, "openai-responses");
	assert.equal(requestUrl, "https://example.test/v1/responses");
	assert.equal(accountHeader, null);
	assert.equal(requestBody.parallel_tool_calls, false);
	assert.equal(requestBody.tools[0].type, "custom");
	assert.equal(requestBody.tools[0].name, "apply_patch");
});

test("user catalog entries enable the Responses shim for custom providers bound to the Responses API", async () => {
	writeSettings({});
	writeModels({
		version: 1,
		models: [{
			id: "custom/my-codex-model",
			extends: "openai/gpt-5.5",
			responses: {
				endpoint: "openai",
				transport: "sse",
			},
		}],
	});
	const harness = createProviderHarness();
	const model = {
		provider: "custom",
		api: "openai-responses",
		id: "my-codex-model",
		baseUrl: "https://custom.example/v1",
		headers: {},
		input: ["text"],
		reasoning: false,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	for (const handler of harness.handlers.model_select ?? []) {
		await handler({}, { cwd: process.cwd(), model });
	}
	const provider = harness.providers.custom;
	assert.ok(provider);
	let requestUrl = "";
	let requestBody: any;
	globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
		requestUrl = String(url);
		requestBody = JSON.parse(String(init?.body));
		return successSseResponse();
	}) as typeof fetch;

	const stream = provider.streamSimple(
		model,
		{
			systemPrompt: "",
			messages: [{ role: "user", content: "hello" }],
			tools: [{
				name: "apply_patch",
				description: "Apply a patch",
				parameters: {
					type: "object",
					properties: { input: { type: "string" } },
					required: ["input"],
					additionalProperties: false,
				},
			}],
		},
		{ apiKey: "plain-api-key" },
	);
	const result = await stream.result();

	assert.equal(result.stopReason, "stop");
	assert.equal(result.provider, "custom");
	assert.equal(requestUrl, "https://custom.example/v1/responses");
	assert.equal(requestBody.model, "my-codex-model");
	assert.equal(requestBody.tools[0]?.type, "custom");
	assert.equal(requestBody.tools[0]?.name, "apply_patch");
});

test("normal OpenAI requests do not compact inline inside a tool turn", async () => {
	writeSettings({
		compactionMode: "responses",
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
	const settings = {
		codexRequestExtensions: true,
		endpoint_config: [],
		enabled: true,
		glyphStyle: "unicode",
		autoEnable: true,
		nativeProviderTools: true,
		openaiTransport: "sse",
		service_tier: "priority",
		compactionMode: "responses",
		requestProfile: {},
		apiKeyMode: false,
		imageGeneration: true,
		webSearchEnabled: false,
		imageOutputDir: ".pi/openai-codex-images",
		imageModel: "gpt-image-2",
		applyPatchEnabled: true,
		deferApplyPatchRendering: false,
	} as const;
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

test("apiKeyMode accepts plain API keys without account-id extraction", async () => {
	enableApiKeyMode();
	let authHeader: string | null = null;
	let accountHeader: string | null = null;
	globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
		const headers = new Headers(init?.headers as HeadersInit);
		authHeader = headers.get("authorization");
		accountHeader = headers.get("chatgpt-account-id");
		return successSseResponse();
	}) as typeof fetch;

	const result = await runCodexProvider({ apiKey: "plain-api-key" });

	assert.equal(result.stopReason, "stop");
	assert.equal(authHeader, "Bearer plain-api-key");
	assert.equal(accountHeader, null);
});

test("apiKeyMode treats /responses baseUrl as complete endpoint", async () => {
	enableApiKeyMode();
	let requestedUrl = "";
	globalThis.fetch = (async (url: RequestInfo | URL) => {
		requestedUrl = String(url);
		return successSseResponse();
	}) as typeof fetch;

	const result = await runCodexProvider({ apiKey: "plain-api-key" }, { baseUrl: "https://example.test/v1/responses" });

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
