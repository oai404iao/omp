import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { modelCatalogDiagnostics, resolveModelProfile } from "@oai404iao/pi-codex-runtime/internal/model-catalog/catalog";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { DEFAULT_SETTINGS } from "@oai404iao/pi-codex-runtime/internal/settings";
import { withAgentDir, writeModels } from "./model-catalog-fixtures.js";

test("removed model execution choices fail closed instead of inheriting a different route", () => withAgentDir(agentDir => {
	writeModels(agentDir, { version: 1, models: [{
		id: "openai/gpt-5.5", tools: { imageGeneration: "hosted" }, compaction: "responses-compact",
	}] });
	const settings = loadModelSettings({ provider: "openai", id: "gpt-5.5" });
	assert.equal(settings.imageGeneration, false);
	assert.equal(settings.compactionMode, "pi");
	assert.match(settings.modelProfile!.diagnostics.join("\n"), /hosted image generation was removed/);
	assert.match(settings.modelProfile!.diagnostics.join("\n"), /responses-compact was removed/);
}));

test("verified execution defaults and search policy are resolved without guessing unknown models", () => withAgentDir(agentDir => {
	const standard = loadModelSettings({ provider: "openai", id: "gpt-5.5" });
	assert.equal(standard.modelProfile!.effective.responses.defaultReasoningEffort, "medium");
	assert.equal(standard.modelProfile!.effective.responses.defaultVerbosity, "low");
	assert.equal(standard.modelProfile!.effective.responses.systemPromptPlacement, "developer");
	const webSearch = {
		implementation: "standalone", mode: "indexed", contentTypes: ["text"], searchContextSize: "high",
		maxOutputTokens: 2500, filters: { allowedDomains: ["example.com"] },
		userLocation: { type: "approximate", country: "US" },
	};
	writeModels(agentDir, { version: 1, models: [{
		id: "openai/gpt-5.5", tools: { webSearch },
	}, { id: "custom/unknown", responses: { providerShim: true } }] });
	assert.deepEqual(loadModelSettings({ provider: "openai", id: "gpt-5.5" }).modelProfile!.effective.tools.webSearch, webSearch);
	const unknown = loadModelSettings({ provider: "custom", id: "unknown" }).modelProfile!.effective.responses;
	assert.equal(unknown.supportsVerbosity, false);
	assert.equal(unknown.defaultReasoningEffort, undefined);
	assert.equal(unknown.supportsReasoningSummary, false);
}));

test("catalog diagnoses a hosted model-level mode without disabling hosted search", () => withAgentDir(agentDir => {
	writeModels(agentDir, { version: 1, models: [{
		id: "openai/gpt-5.5", tools: { webSearch: { implementation: "hosted", mode: "cached" } },
	}] });
	const settings = loadModelSettings({ provider: "openai", id: "gpt-5.5" });
	assert.equal(settings.webSearchImplementation, "hosted");
	assert.deepEqual(settings.webSearch, { mode: "live" });
	assert.ok(modelCatalogDiagnostics().some(line => line.includes("use webSearch.mode in config.json")));
}));

test("exact GPT-6.2 OpenAI profiles inherit the Astra Standard policy", () => withAgentDir(() => {
	const modern = { provider: "openai", api: "openai-responses" };
	const astra = loadModelSettings({ ...modern, id: "gpt-6-astra" });
	assert(astra.modelProfile);
	for (const id of ["gpt-6.2-astra", "gpt-6.2-sol"]) {
		const settings = loadModelSettings({ ...modern, id });
		assert.equal(settings.providerShimActive, true);
		assert.deepEqual(settings.modelProfile?.effective, astra.modelProfile.effective);
		assert.deepEqual(settings.modelProfile?.sources, ["bundled"]);
		assert.equal(loadModelSettings({ provider: "openai-codex", api: "openai-codex-responses", id }).providerShimActive, false);
	}
	assert.equal(loadModelSettings({ ...modern, id: "gpt-6.2-unknown" }).providerShimActive, false);
}));

test("removed responses.endpoint is diagnosed without changing routing or profile hashes", () => withAgentDir(agentDir => {
	const model = { provider: "openai-codex", api: "openai-codex-responses", id: "gpt-5.6-sol" };
	const before = loadModelSettings(model);
	writeModels(agentDir, { version: 1, models: [{
		id: "openai-codex/gpt-5.6-sol", responses: { endpoint: "openai" },
	}] });
	const resolved = loadModelSettings(model);
	assert.equal(resolved.responsesEndpoint, "codex");
	assert.equal(resolved.modelProfileHash, before.modelProfileHash);
	assert.equal(loadModelSettings({ ...model, api: "openai-responses" }).responsesEndpoint, "openai");
	assert.match(modelCatalogDiagnostics().join("\n"), /responses\.endpoint was removed and is ignored/);
}));

test("bundled profiles expose independent Standard and Lite Codex capabilities", () => withAgentDir(() => {
	const standard = resolveModelProfile(
		{ provider: "openai", id: "gpt-5.5" },
	);
	assert.ok(standard);
	assert.deepEqual(standard.sources, ["bundled"]);
	assert.equal(standard.effective.responses.mode, "standard");
	assert.equal(standard.effective.responses.reasoningSummary, "auto");
	assert.equal(standard.effective.responses.transport, "auto");
	assert.equal(standard.effective.tools.applyPatch, "custom");
	assert.deepEqual(standard.effective.tools.webSearch, {
		implementation: "hosted",
		contentTypes: ["text", "image"],
	});
	assert.equal(standard.effective.tools.imageGeneration, "standalone");
	assert.equal(standard.effective.compaction, "responses");
	assert.deepEqual(standard.effective.serviceTierCostMultipliers, { priority: 2.5 });

	const lite = resolveModelProfile(
		{ provider: "openai-codex", id: "gpt-5.6-sol" },
	);
	assert.ok(lite);
	assert.deepEqual(lite.diagnostics, []);
	assert.equal(lite.effective.responses.mode, "lite");
	assert.equal(lite.effective.responses.reasoningSummary, "none");
	assert.equal(lite.effective.responses.systemPromptPlacement, "developer");
	assert.equal(lite.effective.tools.parallelCalls, false);
	assert.equal(lite.effective.tools.applyPatch, "custom");
	assert.equal(lite.effective.tools.webSearch && lite.effective.tools.webSearch.implementation, "standalone");
	assert.equal(lite.effective.tools.imageGeneration, "standalone");
	assert.equal(lite.effective.compaction, "responses");

	const astra = loadModelSettings(
		{
			provider: "openai-codex",
			id: "gpt-6-astra",
			api: "openai-codex-responses",
		},
		undefined,
		DEFAULT_SETTINGS,
	);
	assert.deepEqual(astra.modelProfile?.sources, ["bundled"]);
	assert.equal(astra.providerShimActive, true);
	assert.equal(astra.responsesEndpoint, "codex");
	assert.equal(astra.openaiTransport, "auto");
	assert.equal(astra.openaiWebSocketPrewarm, true);
	assert.equal(astra.requestProfile.responsesMode, "lite");
	assert.equal(astra.requestProfile.reasoningSummary, "none");
	assert.equal(astra.requestProfile.supportsParallelTools, false);
	assert.equal(astra.requestProfile.patchTransport, "custom");
	assert.equal(astra.webSearchImplementation, "standalone");
	assert.equal(astra.imageGenerationImplementation, "standalone");
	assert.equal(astra.compactionMode, "responses");
	assert.deepEqual(astra.serviceTierCostMultipliers, { priority: 2 });
	assert.equal(
		resolveModelProfile(
			{ provider: "openai", id: "gpt-6-astra" },
		)?.effective.responses.mode,
		"standard",
	);
}));

test("global image gate preserves the selected model protocol profile", () => withAgentDir(() => {
	const settings = loadModelSettings(
		{
			provider: "openai-codex",
			id: "gpt-6-astra",
			api: "openai-codex-responses",
		},
		undefined,
		{ ...DEFAULT_SETTINGS, imageGeneration: false },
	);
	assert.deepEqual(settings.modelProfile?.sources, ["bundled"]);
	assert.equal(settings.modelProfile?.effective.tools.imageGeneration, "standalone");
	assert.equal(settings.imageGeneration, false);
	assert.equal(settings.imageGenerationImplementation, undefined);
	assert.equal(settings.providerShimActive, true);
	assert.equal(settings.openaiTransport, "auto");
	assert.equal(settings.openaiWebSocketPrewarm, true);
	assert.equal(settings.requestProfile.responsesMode, "lite");
	assert.equal(settings.requestProfile.patchTransport, "custom");
	assert.equal(settings.compactionMode, "responses");
	assert.equal(settings.webSearchImplementation, "standalone");
}));

test("global WebSocket gate preserves the model profile while forcing SSE", () => withAgentDir(() => {
	const settings = loadModelSettings(
		{
			provider: "openai-codex",
			id: "gpt-6-astra",
			api: "openai-codex-responses",
		},
		undefined,
		{ ...DEFAULT_SETTINGS, webSocketEnabled: false },
	);
	assert.equal(settings.modelProfile?.effective.responses.transport, "auto");
	assert.equal(settings.modelProfile?.effective.responses.websocketPrewarm, true);
	assert.equal(settings.webSocketEnabled, false);
	assert.equal(settings.openaiTransport, "sse");
	assert.equal(settings.openaiWebSocketPrewarm, false);
	assert.equal(settings.providerShimActive, true);
	assert.equal(settings.requestProfile.responsesMode, "lite");
	assert.equal(settings.compactionMode, "responses");
}));

test("endpoint transport policy never switches an explicitly selected transport", () => withAgentDir(agentDir => {
	for (const transport of ["sse", "websocket", "websocket-cached"] as const) {
		writeModels(agentDir, { version: 1, models: [{ id: "openai/gpt-5.5", responses: { transport } }] });
		const settings = loadModelSettings(
			{ provider: "openai", id: "gpt-5.5", api: "openai-responses", baseUrl: "https://fixture.invalid/v1" },
			undefined, { ...DEFAULT_SETTINGS, endpoint_config: [
				{ provider: "openai", baseUrl: "https://fixture.invalid/v1", transport: transport === "sse" ? ["websocket"] : ["sse"] },
			] },
		);
		assert.equal(settings.openaiTransport, transport);
		assert.match(settings.requestBlockedReason!, /transport is disabled/);
		assert.equal(settings.openaiWebSocketPrewarm, false);
		assert.equal(settings.webSearchEnabled, true);
		assert.equal(settings.compactionMode, "responses");
	}
}));
