import type { CodexRequestProfileOverride } from "../codex-request-profile.js";
import { responsesProtocol, type ResponsesProtocol } from "../codex-http.js";
import {
	loadSettings,
	getSettingsSource,
	type CodexMinimalToolsSettings,
} from "../settings.js";
import { resolveModelProfile } from "./catalog.js";
import { requestConfigurationDiagnostics } from "./request-diagnostics.js";
import { endpointDeclares, type EndpointCapability } from "../endpoint-config.js";
import { endpointWasRejected } from "../endpoint-state.js";
import { sessionServiceTier } from "../service-tier-state.js";
import type {
	ModelIdentityLike,
	ResolvedModelProfile,
	ServiceTierCostMultipliers,
} from "./types.js";

export interface ResolvedCodexModelSettings extends CodexMinimalToolsSettings {
	nativeProviderTools: boolean;
	openaiTransport: "sse" | "websocket" | "websocket-cached" | "auto";
	openaiWebSocketPrewarm: boolean;
	compactionMode: "pi" | "responses";
	requestProfile: CodexRequestProfileOverride;
	webSearchEnabled: boolean;
	applyPatchEnabled: boolean;
	responsesEndpoint: ResponsesProtocol;
	requestDiagnostics: string[];
	requestBlockedReason?: string;
	endpointDisabledWebSearch?: boolean;
	modelProfile?: ResolvedModelProfile;
	modelProfileHash?: string;
	providerShimActive?: boolean;
	opaqueReplayAllowed?: boolean;
	webSearchImplementation?: "hosted" | "standalone";
	imageGenerationImplementation?: "standalone";
	serviceTierCostMultipliers: ServiceTierCostMultipliers;
}

export function supportsCodexResponsesApi(model: ModelIdentityLike | undefined): boolean {
	if (model?.api === "openai-responses" || model?.api === "openai-codex-responses") return true;
	if (model?.api) return false;
	return model?.provider === "openai" || model?.provider === "openai-codex";
}

function resolveModelSettings(
	model: ModelIdentityLike | undefined,
	cwd?: string,
	baseSettings = loadSettings(cwd),
): ResolvedCodexModelSettings {
	const modelProfile = resolveModelProfile(model, { settings: baseSettings });
	if (!modelProfile || !modelProfile.effective.enabled) {
		return {
			...baseSettings,
			providerShimActive: false,
			nativeProviderTools: false,
			openaiTransport: "sse",
			openaiWebSocketPrewarm: false,
			compactionMode: "pi",
			requestProfile: {
				responsesMode: "standard",
				reasoningSummary: "auto",
				systemPromptPlacement: "developer",
				patchTransport: "function",
				supportsHostedTools: false,
				supportsParallelTools: true,
			},
			responsesEndpoint: responsesProtocol(model),
			requestDiagnostics: requestConfigurationDiagnostics(model),
			imageGeneration: false,
			webSearchEnabled: false,
			applyPatchEnabled: false,
			serviceTierCostMultipliers: {},
		};
	}

	const effective = modelProfile.effective;
	const packageEnabled = baseSettings.enabled;
	const providerShimActive = packageEnabled
		&& effective.responses.providerShim
		&& supportsCodexResponsesApi(model);
	const configuredWebSearchImplementation = baseSettings.webSearch && effective.tools.webSearch
		? effective.tools.webSearch.implementation
		: undefined;
	const configuredImageGenerationImplementation = baseSettings.imageGeneration
		? effective.tools.imageGeneration || undefined
		: undefined;
	const webSearchImplementation = !packageEnabled
		|| (configuredWebSearchImplementation === "hosted" && !providerShimActive)
		? undefined
		: configuredWebSearchImplementation;
	const imageGenerationImplementation = packageEnabled ? configuredImageGenerationImplementation : undefined;
	const supportsHostedTools = webSearchImplementation === "hosted";
	const usesProviderToolRewrite = Boolean(webSearchImplementation || imageGenerationImplementation);
	const requestProfile: CodexRequestProfileOverride = {
		responsesMode: effective.responses.mode,
		reasoningSummary: effective.responses.reasoningSummary,
		systemPromptPlacement: effective.responses.systemPromptPlacement,
		patchTransport: effective.tools.applyPatch === "custom" ? "custom" : "function",
		supportsHostedTools,
		supportsParallelTools: effective.tools.parallelCalls,
	};
	return {
		...baseSettings,
		providerShimActive,
		nativeProviderTools: providerShimActive && usesProviderToolRewrite,
		openaiTransport: baseSettings.webSocketEnabled
			? effective.responses.transport
			: "sse",
		openaiWebSocketPrewarm:
			baseSettings.webSocketEnabled
			&& effective.responses.websocketPrewarm,
		compactionMode: providerShimActive ? effective.compaction : "pi",
		requestProfile,
		responsesEndpoint: responsesProtocol(model),
		requestDiagnostics: requestConfigurationDiagnostics(model),
		imageGeneration: imageGenerationImplementation !== undefined,
		webSearchEnabled: webSearchImplementation !== undefined,
		applyPatchEnabled: packageEnabled && baseSettings.applyPatch && effective.tools.applyPatch !== false
			&& (effective.tools.applyPatch !== "custom" || providerShimActive),
		modelProfile,
		modelProfileHash: modelProfile.profileHash,
		webSearchImplementation,
		imageGenerationImplementation,
		serviceTierCostMultipliers: providerShimActive ? effective.serviceTierCostMultipliers : {},
	};
}

export function loadModelSettings(
	model: ModelIdentityLike | undefined,
	cwd?: string,
	baseSettings = loadSettings(cwd),
	sessionId?: string,
): ResolvedCodexModelSettings {
	const resolved = resolveModelSettings(model, cwd, baseSettings);
	if (getSettingsSource(baseSettings)?.compactionMode === "responses-compact") {
		resolved.compactionMode = "pi";
		resolved.openaiWebSocketPrewarm = false;
		resolved.requestBlockedReason = "compactionMode responses-compact was removed. Select responses or pi explicitly; historical checkpoint protection remains active.";
		resolved.requestDiagnostics.push(resolved.requestBlockedReason);
	}
	return applyEndpointPolicy(resolved, model, sessionId);
}

export function applyEndpointPolicy(
	resolved: ResolvedCodexModelSettings, model: ModelIdentityLike | undefined, sessionId?: string,
): ResolvedCodexModelSettings {
	const settings = { ...resolved, requestDiagnostics: [...resolved.requestDiagnostics] };
	settings.service_tier = sessionServiceTier(sessionId, settings.service_tier);
	settings.opaqueReplayAllowed = Boolean(settings.providerShimActive
		&& endpointDeclares(settings.endpoint_config, model ?? {}, "compaction.responses")
		&& !endpointWasRejected(model ?? {}, sessionId, "compaction.responses"));
	const allows = (capability: EndpointCapability): boolean => {
		if (endpointDeclares(settings.endpoint_config, model ?? {}, capability)
			&& !endpointWasRejected(model ?? {}, sessionId, capability)) return true;
		settings.requestDiagnostics.push(`${capability} is disabled by endpoint_config or an explicit rejection in this session; no implementation fallback was selected.`);
		return false;
	};
	if (settings.webSearchImplementation && !allows(`webSearch.${settings.webSearchImplementation}`)) {
		settings.endpointDisabledWebSearch = true;
		settings.webSearchImplementation = undefined;
		settings.webSearchEnabled = false;
	}
	if (settings.imageGenerationImplementation && !allows(`imageGeneration.${settings.imageGenerationImplementation}`)) {
		settings.imageGenerationImplementation = undefined;
		settings.imageGeneration = false;
	}
	if (settings.compactionMode !== "pi" && !allows(`compaction.${settings.compactionMode}`)) {
		settings.compactionMode = "pi";
	}
	if (settings.providerShimActive) {
		const mode = settings.requestProfile.responsesMode ?? "standard";
		if (!allows(`responsesMode.${mode}`)) {
			settings.opaqueReplayAllowed = false;
			settings.requestBlockedReason ??= `Responses ${mode} is disabled for this endpoint; select an explicitly supported profile.`;
			settings.openaiWebSocketPrewarm = false;
		}
		const websocketAllowed = allows("transport.websocket");
		if (!websocketAllowed) settings.openaiWebSocketPrewarm = false;
		if (settings.openaiTransport === "auto" && !websocketAllowed) settings.openaiTransport = "sse";
		const transport = settings.openaiTransport === "sse" ? "sse" : settings.openaiTransport === "auto" ? undefined : "websocket";
		if (transport && !(transport === "websocket" ? websocketAllowed : allows("transport.sse"))) {
			settings.requestBlockedReason ??= `Responses ${transport} transport is disabled for this endpoint; select an explicitly supported transport.`;
			settings.openaiWebSocketPrewarm = false;
		}
	}
	if (!settings.codexRequestExtensions && !settings.modelProfileHash?.endsWith(":wire-off")) {
		settings.modelProfileHash = `${settings.modelProfileHash ?? "native"}:wire-off`;
	}
	settings.requestProfile = { ...settings.requestProfile,
		supportsHostedTools: settings.webSearchImplementation === "hosted" };
	return settings;
}
