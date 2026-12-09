import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	modelCatalogDiagnostics,
	resolveModelProfile,
} from "@oai404iao/pi-codex-runtime/internal/model-catalog/catalog";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { configPath, DEFAULT_SETTINGS } from "@oai404iao/pi-codex-runtime/internal/settings";

function withAgentDir<T>(fn: (agentDir: string) => T): T {
	const previous = process.env.PI_CODING_AGENT_DIR;
	const agentDir = mkdtempSync(join(tmpdir(), "pi-codex-model-catalog-"));
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		return fn(agentDir);
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(agentDir, { recursive: true, force: true });
	}
}

function writeModels(agentDir: string, value: unknown): void {
	const path = join(agentDir, "extensions", "pi-codex-minimal-tools", "models.json");
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}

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

test("deprecated routing config cannot change modern API or activate the legacy profile", () => withAgentDir(agentDir => {
	writeModels(agentDir, { version: 1, models: [{
		id: "openai/gpt-5.6-sol", responses: { endpoint: "codex" },
	}] });
	writeFileSync(configPath(agentDir), JSON.stringify({ apiKeyMode: false }));
	const modern = loadModelSettings({ provider: "openai", api: "openai-responses", id: "gpt-5.6-sol" });
	assert.equal(modern.responsesEndpoint, "openai");
	assert.equal(modern.requestProfile.responsesMode, "lite");
	assert.equal(modern.modelProfile?.sources.includes("legacy"), false);
	assert.equal(modern.requestDiagnostics.length, 2);
	assert.match(modern.requestDiagnostics.join("\n"), /responses.endpoint.*ignored/);
	assert.match(modern.requestDiagnostics.join("\n"), /apiKeyMode.*ignored/);
}));

test("legacy apiKeyMode omitted, false and true preserve their prior profile semantics", () => withAgentDir(agentDir => {
	writeModels(agentDir, { version: 1, models: [{
		id: "openai-codex/gpt-5.6-sol", responses: { endpoint: "openai" },
	}] });
	for (const value of [undefined, false, true]) {
		writeFileSync(configPath(agentDir), JSON.stringify(value === undefined ? {} : { apiKeyMode: value }));
		const legacy = loadModelSettings({ provider: "openai-codex", api: "openai-codex-responses", id: "gpt-5.6-sol" });
		assert.equal(legacy.responsesEndpoint, value === false ? "codex" : "openai");
		assert.equal(legacy.requestProfile.responsesMode, value === undefined ? "lite" : "standard");
		assert.equal(legacy.openaiTransport, value === undefined ? "auto" : "sse");
		assert.equal(legacy.compactionMode, value === undefined ? "responses" : "pi");
		assert.match(legacy.requestDiagnostics[0]!, /deprecated compatibility only/);
	}
}));

test("persisted legacy globals remain explicit overrides of new OpenAI profiles", () => withAgentDir(agentDir => {
	mkdirSync(join(configPath(agentDir), ".."), { recursive: true });
	writeFileSync(configPath(agentDir), JSON.stringify({ webSearchEnabled: false }));
	const settings = loadModelSettings({ provider: "openai", api: "openai-responses", id: "gpt-6.1-sol" });
	assert(settings.modelProfile?.sources.includes("legacy"));
	assert.equal(settings.applyPatchEnabled, false);
	assert.equal(settings.openaiTransport, "sse");
	assert.equal(settings.compactionMode, "pi");
	assert.equal(settings.webSearchImplementation, undefined);
}));

test("compaction-only global overrides preserve every other effective profile field", () => withAgentDir(agentDir => {
	mkdirSync(join(configPath(agentDir), ".."), { recursive: true });
	for (const model of [
		{ provider: "openai", api: "openai-responses", id: "gpt-5.5" },
		{ provider: "openai", api: "openai-responses", id: "gpt-6.1-sol" },
		{ provider: "openai-codex", api: "openai-codex-responses", id: "gpt-5.6-sol" },
	]) {
		writeFileSync(configPath(agentDir), "{}");
		const original = loadModelSettings(model);
		for (const compactionMode of ["responses", "pi", "responses"] as const) {
			writeFileSync(configPath(agentDir), JSON.stringify({ compactionMode }));
			const resolved = loadModelSettings(model);
			assert.deepEqual(resolved.modelProfile!.effective, { ...original.modelProfile!.effective, compaction: compactionMode });
			assert.deepEqual(resolved.requestProfile, original.requestProfile);
			assert.equal(resolved.responsesEndpoint, original.responsesEndpoint);
			assert.equal(resolved.openaiTransport, original.openaiTransport);
			assert.equal(resolved.openaiWebSocketPrewarm, original.openaiWebSocketPrewarm);
			assert.equal(resolved.webSearchImplementation, original.webSearchImplementation);
			assert.equal(resolved.imageGenerationImplementation, original.imageGenerationImplementation);
			assert.equal(resolved.applyPatchEnabled, original.applyPatchEnabled);
			assert.equal(resolved.compactionMode, compactionMode);
			assert.equal(resolved.opaqueReplayAllowed, true);
			if (compactionMode === "responses") assert.equal(resolved.modelProfileHash, original.modelProfileHash);
			else assert.notEqual(resolved.modelProfileHash, original.modelProfileHash);
		}
	}
}));

test("compaction alongside other legacy keys retains the prior full legacy projection", () => withAgentDir(agentDir => {
	mkdirSync(join(configPath(agentDir), ".."), { recursive: true });
	for (const [model, legacy] of [
		[{ provider: "openai", id: "gpt-6.1-sol" }, { webSearchEnabled: false }],
		[{ provider: "openai-codex", id: "gpt-5.6-sol" }, { apiKeyMode: false }],
	] as const) {
		writeFileSync(configPath(agentDir), JSON.stringify({ ...legacy, compactionMode: "responses" }));
		const resolved = loadModelSettings(model);
		assert.equal(resolved.requestProfile.responsesMode, "standard");
		assert.equal(resolved.openaiTransport, "sse");
		assert.equal(resolved.compactionMode, "responses");
		assert.equal(resolved.webSearchImplementation, undefined);
	}
}));

test("bundled profiles expose independent Standard and Lite Codex capabilities", () => withAgentDir(() => {
	const standard = resolveModelProfile(
		{ provider: "openai", id: "gpt-5.5" },
		{ settings: DEFAULT_SETTINGS },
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
		{ settings: DEFAULT_SETTINGS },
	);
	assert.ok(lite);
	assert.equal(lite.effective.responses.endpoint, "codex");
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
			{ settings: DEFAULT_SETTINGS },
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

test("user entries deep-override bundled profiles by exact provider/model id", () => withAgentDir((agentDir) => {
	writeModels(agentDir, {
		version: 1,
		models: [{
			id: "openai/gpt-5.5",
			responses: {
				reasoningSummary: "detailed",
				transport: "sse",
				websocketPrewarm: false,
			},
			tools: {
				webSearch: false,
			},
			serviceTierCostMultipliers: {},
		}],
	});

	const profile = resolveModelProfile(
		{ provider: "openai", id: "gpt-5.5" },
		{ settings: DEFAULT_SETTINGS },
	);
	assert.ok(profile);
	assert.deepEqual(profile.sources, ["bundled", "user"]);
	assert.equal(profile.effective.responses.mode, "standard");
	assert.equal(profile.effective.responses.reasoningSummary, "detailed");
	assert.equal(profile.effective.responses.transport, "sse");
	assert.equal(profile.effective.responses.websocketPrewarm, false);
	assert.equal(profile.effective.tools.applyPatch, "custom");
	assert.equal(profile.effective.tools.webSearch, false);
	assert.deepEqual(profile.effective.serviceTierCostMultipliers, {});
}));

test("catalog tier pricing inherits when omitted and replaces the entire map when set", () => withAgentDir(agentDir => {
	writeModels(agentDir, { version: 1, models: [
		{ id: "openai/gpt-5.5", serviceTierCostMultipliers: { flex: 0.4 } },
		{ id: "custom/inherit", extends: "openai/gpt-5.5" },
		{ id: "custom/replace", extends: "openai/gpt-5.5", serviceTierCostMultipliers: { ultrafast: 3 } },
		{ id: "custom/clear", extends: "openai/gpt-5.5", serviceTierCostMultipliers: {} },
	] });
	for (const [provider, id, expected] of [
		["openai", "gpt-5.5", { flex: 0.4 }],
		["custom", "inherit", { flex: 0.4 }],
		["custom", "replace", { ultrafast: 3 }],
		["custom", "clear", {}],
	] as const) {
		const settings = loadModelSettings({ provider, id, api: "openai-responses" });
		assert.equal(settings.providerShimActive, true);
		assert.deepEqual(settings.serviceTierCostMultipliers, expected);
	}
}));

test("catalog diagnoses invalid tier pricing and keeps valid named multipliers", () => withAgentDir(agentDir => {
	writeModels(agentDir, { version: 1, models: [{
		id: "openai/gpt-5.5",
		serviceTierCostMultipliers: { flex: 0.5, turbo: 3, default: 0, auto: -2, priority: "2" },
	}] });
	const settings = loadModelSettings({ provider: "openai", id: "gpt-5.5" });
	assert.deepEqual(settings.serviceTierCostMultipliers, { flex: 0.5 });
	const diagnostics = modelCatalogDiagnostics().join("\n");
	assert.match(diagnostics, /unknown tier turbo/);
	for (const tier of ["default", "auto", "priority"]) {
		assert.match(diagnostics, new RegExp(`serviceTierCostMultipliers\\.${tier} must be a positive finite number`));
	}
}));

test("users can add an exact custom model profile with extends", () => withAgentDir((agentDir) => {
	writeModels(agentDir, {
		version: 1,
		models: [{
			id: "my-provider/my-codex-model",
			extends: "openai/gpt-5.5",
			responses: {
				endpoint: "openai",
				transport: "websocket-cached",
			},
			tools: {
				imageGeneration: false,
			},
		}],
	});

	const settings = loadModelSettings(
		{ provider: "my-provider", id: "my-codex-model", api: "openai-responses" },
		undefined,
		DEFAULT_SETTINGS,
	);
	assert.equal(settings.modelProfile?.sources.join("+"), "user");
	assert.equal(settings.openaiTransport, "websocket-cached");
	assert.equal(settings.requestProfile.reasoningSummary, "auto");
	assert.equal(settings.requestProfile.patchTransport, "custom");
	assert.equal(settings.webSearchImplementation, "hosted");
	assert.equal(settings.imageGenerationImplementation, undefined);
	assert.equal(settings.responsesEndpoint, "openai");
	assert.equal(settings.modelProfile?.effective.responses.providerShim, true);
}));

test("provider-shim features require an OpenAI Responses API binding", () => withAgentDir((agentDir) => {
	writeModels(agentDir, {
		version: 1,
		models: [{
			id: "custom/wrong-api",
			extends: "openai/gpt-5.5",
		}],
	});
	const settings = loadModelSettings(
		{ provider: "custom", id: "wrong-api", api: "openai-completions" },
		undefined,
		DEFAULT_SETTINGS,
	);
	assert.equal(settings.providerShimActive, false);
	assert.equal(settings.webSearchImplementation, undefined);
	assert.equal(settings.imageGenerationImplementation, "standalone");
	assert.equal(settings.compactionMode, "pi");
	assert.deepEqual(settings.serviceTierCostMultipliers, {});
}));

test("global package disable keeps the model profile visible but disables derived behavior", () => withAgentDir(() => {
	const settings = loadModelSettings(
		{ provider: "openai", id: "gpt-5.5", api: "openai-responses" },
		undefined,
		{ ...DEFAULT_SETTINGS, enabled: false },
	);
	assert.ok(settings.modelProfile);
	assert.equal(settings.providerShimActive, false);
	assert.equal(settings.webSearchImplementation, undefined);
	assert.equal(settings.imageGenerationImplementation, undefined);
	assert.equal(settings.compactionMode, "pi");
	assert.equal(settings.applyPatchEnabled, false);
	assert.deepEqual(settings.serviceTierCostMultipliers, {});
}));

test("global tool enables and legacy compatibility settings cannot reactivate disabled model profiles", () => withAgentDir(agentDir => {
	writeModels(agentDir, { version: 1, models: [{ id: "openai/gpt-5.5", enabled: false }] });
	const settings = loadModelSettings(
		{ provider: "openai", id: "gpt-5.5", api: "openai-responses" }, undefined,
		{ ...DEFAULT_SETTINGS, webSearchEnabled: true, applyPatch: true },
	);
	assert.equal(settings.providerShimActive, false);
	assert.equal(settings.applyPatchEnabled, false);
	assert.equal(settings.webSearchEnabled, false);
	assert.equal(settings.imageGeneration, false);
	writeFileSync(configPath(agentDir), JSON.stringify({ compactionMode: "pi" }));
	const disabled = resolveModelProfile({ provider: "openai", id: "gpt-5.5" });
	assert.equal(disabled?.effective.enabled, false);
	assert.equal(loadModelSettings({ provider: "openai", id: "gpt-5.5" }).providerShimActive, false);
}));

test("profiles without the provider shim retain standalone and function tools but disable wire-only features", () => withAgentDir((agentDir) => {
	writeModels(agentDir, {
		version: 1,
		models: [{
			id: "custom/no-shim",
			extends: "openai/gpt-5.5",
			responses: { providerShim: false },
			tools: {
				applyPatch: "function",
				webSearch: {
					implementation: "standalone",
					contentTypes: ["text"],
				},
				imageGeneration: "standalone",
			},
		}],
	});
	const profile = resolveModelProfile(
		{ provider: "custom", id: "no-shim", api: "openai-completions" },
		{ settings: DEFAULT_SETTINGS },
	);
	assert.ok(profile);
	assert.equal(profile.effective.responses.providerShim, false);
	assert.equal(profile.effective.tools.applyPatch, "function");
	assert.deepEqual(profile.effective.tools.webSearch, {
		implementation: "standalone",
		contentTypes: ["text"],
	});
	assert.equal(profile.effective.tools.imageGeneration, "standalone");
	assert.equal(profile.effective.compaction, "pi");
	assert.deepEqual(profile.effective.serviceTierCostMultipliers, {});
	assert.ok(profile.diagnostics.some((line) => line.includes("native compaction requires responses.providerShim")));
	assert.ok(profile.diagnostics.some((line) => line.includes("serviceTierCostMultipliers require responses.providerShim")));
	const resolved = loadModelSettings(
		{ provider: "custom", id: "no-shim", api: "openai-completions", baseUrl: "https://fixture.invalid/v1" },
		undefined, { ...DEFAULT_SETTINGS, endpoint_config: [
			{ provider: "custom", baseUrl: "https://fixture.invalid/v1", responsesMode: [], transport: [], compaction: [] },
		] },
	);
	assert.equal(resolved.requestBlockedReason, undefined);
	assert.equal(resolved.webSearchImplementation, "standalone");
	assert.equal(resolved.imageGenerationImplementation, "standalone");
	assert.equal(resolved.applyPatchEnabled, true);
	assert.equal(resolved.opaqueReplayAllowed, false);
}));

test("Lite normalization rejects hosted tools but preserves remote compaction", () => withAgentDir((agentDir) => {
	writeModels(agentDir, {
		version: 1,
		models: [{
			id: "custom/lite",
			extends: "openai/gpt-5.5",
			responses: { mode: "lite", reasoningSummary: "concise" },
			tools: {
				parallelCalls: true,
				webSearch: { implementation: "hosted" },
				imageGeneration: "hosted",
			},
			compaction: "responses",
		}],
	});
	const profile = resolveModelProfile(
		{ provider: "custom", id: "lite" },
		{ settings: DEFAULT_SETTINGS },
	);
	assert.ok(profile);
	assert.equal(profile.effective.responses.reasoningSummary, "concise");
	assert.equal(profile.effective.responses.systemPromptPlacement, "developer");
	assert.equal(profile.effective.tools.parallelCalls, false);
	assert.equal(profile.effective.tools.webSearch, false);
	assert.equal(profile.effective.tools.imageGeneration, false);
	assert.equal(profile.effective.compaction, "responses");
	assert.ok(profile.diagnostics.some((line) => line.includes("Responses Lite cannot use hosted web search")));
}));

test("invalid versions, missing parents, and cycles are diagnosed without enabling models", () => withAgentDir((agentDir) => {
	writeModels(agentDir, {
		version: 1,
		models: [
			{ id: "custom/missing", extends: "custom/nope" },
			{ id: "custom/a", extends: "custom/b" },
			{ id: "custom/b", extends: "custom/a" },
		],
	});
	assert.equal(resolveModelProfile({ provider: "custom", id: "missing" }, { settings: DEFAULT_SETTINGS }), undefined);
	assert.equal(resolveModelProfile({ provider: "custom", id: "a" }, { settings: DEFAULT_SETTINGS }), undefined);
	const diagnostics = modelCatalogDiagnostics();
	assert.ok(diagnostics.some((line) => line.includes("extends missing or invalid profile")));
	assert.ok(diagnostics.some((line) => line.includes("cyclic extends")));

	writeModels(agentDir, { version: 2, models: [{ id: "custom/version-two" }] });
	assert.equal(resolveModelProfile({ provider: "custom", id: "version-two" }, { settings: DEFAULT_SETTINGS }), undefined);
	assert.ok(modelCatalogDiagnostics().some((line) => line.includes("version must be 1")));
}));

test("removed hosted image provenance follows inheritance and resets on valid overrides without changing hashes", () => withAgentDir(agentDir => {
	const models = [
		{ id: "custom/parent", tools: { imageGeneration: "hosted" as string | false } },
		{ id: "custom/child", extends: "custom/parent" },
		{ id: "custom/grandchild", extends: "custom/child" },
		{ id: "custom/disabled", extends: "custom/grandchild", tools: { imageGeneration: false } },
		{ id: "custom/fixed", extends: "custom/grandchild", tools: { imageGeneration: "standalone" } },
	];
	writeModels(agentDir, { version: 1, models });
	const resolve = (id: string) => resolveModelProfile({ provider: "custom", id }, { settings: DEFAULT_SETTINGS })!;
	for (const id of ["parent", "child", "grandchild"]) assert.equal(resolve(id).removedHostedImageGeneration, true);
	for (const id of ["disabled", "fixed"]) assert.equal(resolve(id).removedHostedImageGeneration, undefined);
	const before = resolve("grandchild");
	models[0]!.tools!.imageGeneration = false;
	writeModels(agentDir, { version: 1, models });
	const after = resolve("grandchild");
	assert.equal(after.removedHostedImageGeneration, undefined);
	assert.deepEqual(after.effective, before.effective);
	assert.equal(after.profileHash, before.profileHash);
}));

test("invalid reasoning summary values are diagnosed and fall back to the mode default", () => withAgentDir((agentDir) => {
	writeModels(agentDir, {
		version: 1,
		models: [{
			id: "custom/invalid-summary",
			responses: { reasoningSummary: "verbose" },
		}],
	});
	const profile = resolveModelProfile(
		{ provider: "custom", id: "invalid-summary" },
		{ settings: DEFAULT_SETTINGS },
	);
	assert.ok(profile);
	assert.equal(profile.effective.responses.reasoningSummary, "auto");
	assert.ok(profile.diagnostics.some((line) => line.includes("invalid responses.reasoningSummary")));
}));

test("profile hashes change when effective request behavior changes", () => withAgentDir((agentDir) => {
	const before = resolveModelProfile(
		{ provider: "openai", id: "gpt-5.5" },
		{ settings: DEFAULT_SETTINGS },
	);
	assert.ok(before);
	writeModels(agentDir, {
		version: 1,
		models: [{
			id: "openai/gpt-5.5",
			responses: { reasoningSummary: "detailed" },
		}],
	});
	const after = resolveModelProfile(
		{ provider: "openai", id: "gpt-5.5" },
		{ settings: DEFAULT_SETTINGS },
	);
	assert.ok(after);
	assert.equal(after.effective.responses.reasoningSummary, "detailed");
	assert.notEqual(after.profileHash, before.profileHash);
}));
