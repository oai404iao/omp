import { existsSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CodexBroker } from "../broker.js";
import { computeToolCapabilities, modelKey } from "../capabilities.js";
import { knownEndpointModel } from "../endpoint-state.js";
import { modelCatalogDiagnostics, modelsPath, resolveModelProfile } from "../model-catalog/catalog.js";
import { loadModelSettings } from "../model-catalog/runtime.js";
import { readUserModelCatalog } from "../model-catalog/store.js";
import { hasSessionServiceTierOverride } from "../service-tier-state.js";
import { configPath, loadSettings, settingsDiagnostics } from "../settings.js";

function snapshot(ctx: ExtensionContext) {
	const settings = loadSettings(ctx.cwd);
	const sessionId = ctx.sessionManager?.getSessionId?.();
	const model = knownEndpointModel(ctx.model ?? {}, sessionId);
	const runtime = loadModelSettings(model, ctx.cwd, settings, sessionId);
	const profile = resolveModelProfile(ctx.model);
	const catalog = modelCatalogDiagnostics();
	const active = new Set([...profile?.diagnostics ?? [], ...runtime.requestDiagnostics]);
	if (runtime.requestBlockedReason) active.add(runtime.requestBlockedReason);
	const groups = {
		"settings diagnostics": settingsDiagnostics(),
		"model catalog diagnostics": catalog,
		"active model diagnostics": [...active].filter(line => !catalog.includes(line)),
	};
	return { settings, model, sessionId, runtime, profile, groups };
}

export function menuHeader(ctx: ExtensionContext) {
	const count = Object.values(snapshot(ctx).groups).flat().length;
	return [
		`Model: ${ctx.model ? modelKey(ctx.model) : "(none)"}`,
		`Config: ${configPath()} [${existsSync(configPath()) ? "exists" : "not created"}]`,
		`Models: ${modelsPath()} [${existsSync(modelsPath()) ? "exists" : "not created"}]`,
		...(count ? [`Warnings: ${count} (open Diagnostics to inspect)`] : []),
	].join("\n");
}

export function doctorReport(pi: ExtensionAPI, broker: CodexBroker, ctx: ExtensionContext) {
	const { settings, model, sessionId, runtime, profile, groups } = snapshot(ctx);
	const active = new Set(pi.getActiveTools?.() ?? []);
	const auth = model.provider ? ctx.modelRegistry?.getProviderAuthStatus?.(model.provider) : undefined;
	const capabilities = computeToolCapabilities(model, settings);
	const status = (path: string, defaults: string) => existsSync(path) ? "exists" :
		`not found — using ${defaults}; saving in /codex creates this file`;
	return [
		`model: ${ctx.model ? modelKey(ctx.model) : "(none)"}`,
		`config: ${configPath()} (${status(configPath(), "built-in defaults")})`,
		`models: ${modelsPath()} (${status(modelsPath(), "bundled catalog")})`,
		`model profile: ${profile ? `${profile.sources.join("+")} #${profile.profileHash} enabled=${profile.effective.enabled}` : "(none)"}`,
		`enabled: ${settings.enabled}, autoEnable: ${settings.autoEnable}, codexRequestExtensions: ${settings.codexRequestExtensions}`,
		`provider shim: ${broker.coreEnabled && runtime.providerShimActive ? "active" : "inactive"}`,
		`responses endpoint: ${runtime.responsesEndpoint}`,
		`endpoint policy: ${model.baseUrl ? "resolved by Pi authentication" : "awaiting request authentication"}`,
		`WebSocket enabled: ${settings.webSocketEnabled}, transport: ${runtime.openaiTransport}, prewarm: ${runtime.openaiWebSocketPrewarm}`,
		`service_tier: ${runtime.service_tier ?? "unset"} (default: ${settings.service_tier ?? "unset"}, session override: ${hasSessionServiceTierOverride(sessionId)})`,
		`compaction: ${runtime.compactionMode}`,
		`requestProfile: ${JSON.stringify(runtime.requestProfile)}`,
		`webSearch: ${runtime.webSearchImplementation ?? "off"}`,
		`imageGeneration: ${runtime.imageGenerationImplementation ?? "off"}`,
		`imageOutputDir: ${settings.imageOutputDir}`,
		`authentication: Pi managed${auth ? ` (${auth.source ?? "unconfigured"})` : ""}`,
		"tools:",
		...Object.entries(capabilities).map(([name, capability]) =>
			`- ${name}: ${capability.enabled ? "supported" : "disabled"}, active=${active.has(name)} — ${capability.reason}`),
		...Object.entries(groups).flatMap(([label, lines]) => [`${label}:`, ...lines.length ? lines.map(line => `- ${line}`) : ["(none)"]]),
	].join("\n");
}

export function advancedConfig(ctx: ExtensionContext) {
	const { endpoint_config } = loadSettings(ctx.cwd);
	const profile = resolveModelProfile(ctx.model);
	const json = (data: unknown) => JSON.stringify(data, null, 2);
	return [
		`endpoint_config: ${endpoint_config.length ? json(endpoint_config) : "(none)"}`,
		`Current model: ${profile ? `${profile.id}\n${json(profile.effective)}` : "(none)"}`,
		`User models: ${json(readUserModelCatalog().models)}`,
		`Advanced fields (endpoint_config and deep model profile fields) are read-only here. Edit ${configPath()} or ${modelsPath()} directly.`,
	].join("\n");
}
