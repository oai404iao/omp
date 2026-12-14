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
		"Settings diagnostics": settingsDiagnostics(),
		"Model catalog diagnostics": catalog,
		"Active model diagnostics": [...active].filter(line => !catalog.includes(line)),
	};
	return { settings, model, sessionId, runtime, profile, groups };
}

const on = (value?: boolean) => value ? "on" : "off";
const yes = (value?: boolean) => value ? "yes" : "no";
const modelName = (ctx: ExtensionContext) => ctx.model ? modelKey(ctx.model) : "(none)";
const shim = (broker: CodexBroker, active?: boolean) => broker.coreEnabled && active ? "active" : "inactive";

export function warningCount(ctx: ExtensionContext) {
	return Object.values(snapshot(ctx).groups).flat().length;
}

export function menuHeader(ctx: ExtensionContext, broker?: CodexBroker) {
	const { settings, sessionId, runtime, profile, groups } = snapshot(ctx);
	const count = Object.values(groups).flat().length;
	const file = (path: string) => existsSync(path) ? "exists" : "not created";
	const source = profile ? `${profile.sources.join("+")} (${profile.effective.enabled ? profile.effective.responses.mode : "disabled"})` : "none";
	return [
		`Pi Codex Settings${settings.enabled ? "" : " [disabled]"}`,
		`Model: ${modelName(ctx)} · Profile: ${source}${broker ? ` · Shim: ${shim(broker, runtime.providerShimActive)}` : ""}`,
		`Transport: ${runtime.openaiTransport} (WS ${on(settings.webSocketEnabled)}) · Service tier: ${runtime.service_tier ?? "unset"} (${hasSessionServiceTierOverride(sessionId) ? "session" : "default"})`,
		`Tools: apply_patch ${on(settings.applyPatch)} · web_search ${settings.webSearch ? settings.webSearch.mode : "off"} · image_generation ${on(settings.imageGeneration)}`,
		`Files: config.json [${file(configPath())}] · models.json [${file(modelsPath())}]` +
			(count ? `\nWarnings: ${count} issue(s) — open Diagnostics to inspect` : " · Warnings: 0"),
	].join("\n");
}

export function formatSections(sections: { title: string; lines: string[] }[]) {
	return sections.map(({ title, lines }) => [title, ...lines.map(line => `  ${line}`)].join("\n")).join("\n\n");
}

export function doctorReportSections(pi: ExtensionAPI, broker: CodexBroker, ctx: ExtensionContext) {
	const { settings, model, sessionId, runtime, profile, groups } = snapshot(ctx);
	const active = new Set(pi.getActiveTools?.() ?? []);
	const auth = model.provider ? ctx.modelRegistry?.getProviderAuthStatus?.(model.provider) : undefined;
	const capabilities = computeToolCapabilities(model, settings);
	const status = (path: string, defaults: string) => existsSync(path) ? "exists" :
		`not found — using ${defaults}; saving in /codex creates this file`;
	const request = runtime.requestProfile;
	return [
		{ title: "Model Profile & Transport", lines: [
			`Model: ${modelName(ctx)}`,
			`Profile: ${profile ? `${profile.sources.join("+")} #${profile.profileHash} (enabled=${profile.effective.enabled})` : "(none)"}`,
			`Responses: mode=${request.responsesMode} · shim=${shim(broker, runtime.providerShimActive)} · endpoint=${runtime.responsesEndpoint} · wire extensions=${on(settings.codexRequestExtensions)}`,
			`Request profile: reasoning=${request.reasoningSummary} · prompt=${request.systemPromptPlacement} · patch=${request.patchTransport} · hostedTools=${yes(request.supportsHostedTools)} · parallelTools=${yes(request.supportsParallelTools)}`,
			`Transport: ${runtime.openaiTransport} · WebSocket=${on(settings.webSocketEnabled)} · prewarm=${on(runtime.openaiWebSocketPrewarm)}`,
			`Authentication: Pi managed (${auth?.source ?? "unconfigured"}) · endpoint policy: ${model.baseUrl ? "resolved by Pi authentication" : "awaiting request authentication"}`,
		] },
		{ title: "Tools & Capabilities", lines: [
			`Global switches: enabled=${settings.enabled} · autoEnable=${settings.autoEnable} · applyPatch=${on(settings.applyPatch)} · webSearch=${settings.webSearch ? settings.webSearch.mode : "off"} · imageGeneration=${on(settings.imageGeneration)}`,
			`Active implementations: webSearch=${runtime.webSearchImplementation ?? "off"} · imageGeneration=${runtime.imageGenerationImplementation ?? "off"}`,
			`Image output dir: ${settings.imageOutputDir}`,
			...Object.entries(capabilities).map(([name, tool]) => `- ${name}: ${tool.enabled ? "supported" : "disabled"} (active=${active.has(name)}) — ${tool.reason}`),
		] },
		{ title: "Compaction & Tier", lines: [
			`Compaction: ${runtime.compactionMode}`,
			`Service tier: ${runtime.service_tier ?? "unset"} (default: ${settings.service_tier ?? "unset"}, session override: ${hasSessionServiceTierOverride(sessionId)})`,
		] },
		{ title: "Config Files", lines: [
			`Config: ${configPath()} (${status(configPath(), "built-in defaults")})`,
			`Models: ${modelsPath()} (${status(modelsPath(), "bundled catalog")})`,
		] },
		{ title: "Warnings & Diagnostics", lines: Object.entries(groups).flatMap(([label, lines]) =>
			[`${label}:`, ...lines.length ? lines.map(line => `- ${line}`) : ["(none)"]]) },
	];
}

export function doctorReport(pi: ExtensionAPI, broker: CodexBroker, ctx: ExtensionContext) {
	return formatSections(doctorReportSections(pi, broker, ctx));
}

function deepProfile(ctx: ExtensionContext) {
	const profile = resolveModelProfile(ctx.model);
	if (!profile) return [`Model: ${modelName(ctx)} (no resolved profile)`];
	const { enabled, responses: r, tools, compaction, serviceTierCostMultipliers } = profile.effective;
	const search = tools.webSearch;
	const prices = Object.entries(serviceTierCostMultipliers).map(([tier, rate]) => `${tier}:${rate}x`);
	return [
		`Model: ${profile.id}  [source: ${profile.sources.join("+")}]  [enabled: ${enabled}]`,
		`Responses: mode=${r.mode} · shim=${on(r.providerShim)} · transport=${r.transport} · prewarm=${on(r.websocketPrewarm)}`,
		`Reasoning: summary=${r.reasoningSummary} (supported=${yes(r.supportsReasoningSummary)}) · verbosity=${r.defaultVerbosity ?? "auto"} (supported=${yes(r.supportsVerbosity)}) · prompt=${r.systemPromptPlacement}` +
			(r.defaultReasoningEffort ? ` · effort=${r.defaultReasoningEffort}` : ""),
		`Tools: apply_patch=${tools.applyPatch || "off"} · web_search=${search ? [search.implementation, search.mode, search.searchContextSize].filter(Boolean).join(" ") : "off"} · image_generation=${tools.imageGeneration || "off"} · parallel=${on(tools.parallelCalls)}`,
		`Compaction & Tier Pricing: compaction=${compaction} · multipliers=${prices.join(", ") || "(none)"}`,
	];
}

export function advancedConfigSections(ctx: ExtensionContext) {
	const { endpoint_config } = loadSettings(ctx.cwd);
	const { models } = readUserModelCatalog();
	return [
		{ title: "Endpoint Rules (endpoint_config)", lines: endpoint_config.length ? endpoint_config.flatMap(({ provider, baseUrl, ...rules }) => [
			`${provider} · ${baseUrl}`,
			Object.entries(rules).map(([key, values]) => `${key}: ${values.join(", ") || "none"}`).join(" · ") || "(no declared capabilities)",
		]) : ["(none — endpoint capabilities follow model profile and Pi auth)"] },
		{ title: "Active Model Deep Profile", lines: deepProfile(ctx) },
		{ title: "User Model Overrides (models.json)", lines: [`${models.length} user entries`, ...models.map(({ id, extends: parent, enabled, responses, tools, ...rest }) => {
			const fields = [...Object.keys(responses ?? {}).map(key => `responses.${key}`), ...Object.keys(tools ?? {}).map(key => `tools.${key}`), ...Object.keys(rest)];
			return [id, parent && `extends ${parent}`, enabled !== undefined && `enabled=${enabled}`, fields.length > 0 && `deep: ${fields.join(", ")}`].filter(Boolean).join(" · ");
		})] },
		{ title: "Read-Only Notice & Files", lines: [
			"Advanced fields (endpoint_config and deep model profile fields) are read-only here.",
			`Config: ${configPath()}`, `Models: ${modelsPath()}`,
		] },
	];
}

export function advancedConfig(ctx: ExtensionContext) {
	return formatSections(advancedConfigSections(ctx));
}
