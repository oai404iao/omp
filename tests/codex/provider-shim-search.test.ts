import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildWebSearchStatusText, extractWebSearchProgress, mergeWebSearchActivity, WEB_SEARCH_ACTIVITY_MESSAGE_TYPE } from "@oai404iao/pi-codex-tools/internal/tools/web-search/activity";
import { decodeWebSearchActivityTextSignature } from "@oai404iao/pi-codex-runtime/internal/providers/responses/signatures";
import { codexJwt, createProviderHarness } from "./support/openai-codex-test-support.js";
import { writeSettings, writeModels, successSseResponse, webSearchLifecycleSseResponse } from "./provider-shim-http-status-fixtures.js";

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
	writeModels({ version: 1, models: [{ id: "openai/gpt-5.5", tools: { parallelCalls: false } }] });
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
