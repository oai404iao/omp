import assert from "node:assert/strict";
import test from "node:test";
import { withHttpStatusPrefix } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/errors";
import { installImmediateRetryTimers, mockFetch, runCodexProvider, writeSettings, writeModels, errorResponse, successSseResponse, streamReadErrorSseResponse, webSearchLifecycleSseResponse } from "./provider-shim-http-status-fixtures.js";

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
	writeModels({ version: 1, models: [{ id: "openai-codex/gpt-5.5", tools: { parallelCalls: false, applyPatch: "function" } }] });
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
