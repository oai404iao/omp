import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { modelCatalogDiagnostics, resolveModelProfile } from "@oai404iao/pi-codex-runtime/internal/model-catalog/catalog";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { configPath, DEFAULT_SETTINGS } from "@oai404iao/pi-codex-runtime/internal/settings";
import { withAgentDir, writeModels } from "./model-catalog-fixtures.js";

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
		{ ...DEFAULT_SETTINGS, webSearch: DEFAULT_SETTINGS.webSearch, applyPatch: true },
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
	);
	assert.ok(profile);
	assert.equal(profile.effective.responses.reasoningSummary, "concise");
	assert.equal(profile.effective.responses.systemPromptPlacement, "developer");
	assert.equal(profile.effective.tools.parallelCalls, false);
	assert.equal(profile.effective.tools.webSearch, false);
	assert.equal(profile.effective.tools.imageGeneration, false);
	assert.equal(profile.effective.compaction, "responses");
	assert.ok(profile.diagnostics.some((line) => line.includes("Responses Lite cannot use hosted web search")));
	assert.match(profile.diagnostics.join("\n"), /Responses Lite disables parallel tool calls/);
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
	assert.equal(resolveModelProfile({ provider: "custom", id: "missing" }), undefined);
	assert.equal(resolveModelProfile({ provider: "custom", id: "a" }), undefined);
	const diagnostics = modelCatalogDiagnostics();
	assert.ok(diagnostics.some((line) => line.includes("extends missing or invalid profile")));
	assert.ok(diagnostics.some((line) => line.includes("cyclic extends")));

	writeModels(agentDir, { version: 2, models: [{ id: "custom/version-two" }] });
	assert.equal(resolveModelProfile({ provider: "custom", id: "version-two" }), undefined);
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
	const resolve = (id: string) => resolveModelProfile({ provider: "custom", id })!;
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
	);
	assert.ok(profile);
	assert.equal(profile.effective.responses.reasoningSummary, "auto");
	assert.ok(profile.diagnostics.some((line) => line.includes("invalid responses.reasoningSummary")));
}));

test("profile hashes change when effective request behavior changes", () => withAgentDir((agentDir) => {
	const before = resolveModelProfile(
		{ provider: "openai", id: "gpt-5.5" },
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
	);
	assert.ok(after);
	assert.equal(after.effective.responses.reasoningSummary, "detailed");
	assert.notEqual(after.profileHash, before.profileHash);
}));
