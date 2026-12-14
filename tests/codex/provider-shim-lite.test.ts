import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { requestOpenAINativeCompaction } from "@oai404iao/pi-codex-core/internal/adapter/compaction/request";
import { fixtureToolProtocols } from "./support/tool-protocols.js";
import { withResponsesLiteWebSocketMetadata } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/lite";
import { sha256, runCodexProvider, writeSettings, writeModels, successSseResponse, customApplyPatchSseResponse } from "./provider-shim-http-status-fixtures.js";

test("custom patch transport replaces only apply_patch with the canonical freeform tool", async () => {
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
	writeModels({ version: 1, models: [{ id: "openai-codex/gpt-5.5", responses: { mode: "lite" }, tools: { webSearch: false, parallelCalls: false } }] });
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
	writeModels({ version: 1, models: [{ id: "openai-codex/gpt-5.5", responses: { mode: "lite" }, tools: { webSearch: false, parallelCalls: false } }] });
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
	writeModels({ version: 1, models: [{ id: "openai-codex/gpt-5.5", responses: { mode: "lite" }, tools: { webSearch: false, parallelCalls: false } }] });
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
