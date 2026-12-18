import { collapseSystemMessages, type Api, type TranscriptContext, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
// Pi's extension loader maps pi-ai imports to a compatibility facade, which does not resolve API subpaths.
import { streamSimpleOpenAICodexResponses, streamSimpleOpenAIResponses } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { installCodexIdentityLifecycle } from "@oai404iao/pi-codex-runtime/internal/codex-identity-extension";
import { currentCodexTurn, resolveCodexRequestIdentity } from "@oai404iao/pi-codex-runtime/internal/codex-wire-identity";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { checkAudioRequest } from "@oai404iao/pi-codex-runtime/internal/providers/responses/audio";
import { hasAudio } from "../audio.js";
import { createCodexStream } from "../providers/openai-codex/stream.js";
import { projectCodexTranscript } from "../providers/openai-codex/transcript.js";
import type { OpenAIResponsesProviderController } from "@oai404iao/pi-codex-runtime/internal/providers/openai-codex/types";
import { closeProviderWebSocketSessions } from "../providers/openai-codex/websocket-session.js";
import type { ProviderPresentation } from "@oai404iao/pi-codex-runtime/internal/extension/provider-presentation";
import { createStartupPrewarmLifecycle } from "./startup-prewarm.js";
import { loadSettings } from "@oai404iao/pi-codex-runtime/internal/settings";
import type { ToolProtocolSnapshot } from "@oai404iao/pi-codex-runtime/internal/broker";

export function registerResponsesProviderRuntime(
	pi: ExtensionAPI,
	options: { getCurrentCwd: () => string; ownsNativeTool?: OpenAIResponsesProviderController["ownsNativeTool"]; getToolProtocols?: ToolProtocolSnapshot },
	presentation?: ProviderPresentation,
): OpenAIResponsesProviderController & { syncForConfigChange(ctx: ExtensionContext): void } {
	installCodexIdentityLifecycle(pi);
	const prewarm = createStartupPrewarmLifecycle(pi, options.ownsNativeTool, options.getToolProtocols);
	let selectedModel: Model<Api> | undefined;
	let selectedProfileHash: string | undefined;
	const streamSimple = <TApi extends Api>(model: Model<TApi>, context: TranscriptContext, streamOptions?: SimpleStreamOptions) => {
		const settings = loadModelSettings(model, options.getCurrentCwd());
		if (
			(!settings.enabled || !settings.modelProfile?.effective.enabled || !settings.providerShimActive)
			&& !hasAudio(context.messages)
		) {
			// The exact stream advertises checkpoint projection even when a
			// native model supports preserving intermediate system messages.
			const checkpoint = collapseSystemMessages(context);
			const fallback: SimpleStreamOptions = {
				...streamOptions,
				async onPayload(body, target) {
					const next = await streamOptions?.onPayload?.(body, target);
					const snapshot = JSON.parse(JSON.stringify(next === undefined ? body : next));
					checkAudioRequest(snapshot, { model: model.id, clips: [], total: 0 });
					return snapshot;
				},
			};
			return model.api === "openai-codex-responses"
				? streamSimpleOpenAICodexResponses(model as Model<"openai-codex-responses">, checkpoint, fallback)
				: streamSimpleOpenAIResponses(model as Model<"openai-responses">, checkpoint, fallback);
		}
		return createCodexStream(model, projectCodexTranscript(context), streamOptions, {
			configuredModel: selectedModel?.provider === model.provider && selectedModel?.id === model.id ? selectedModel : model,
			ownsNativeTool: options.ownsNativeTool,
			getToolProtocols: options.getToolProtocols,
			...presentation?.streamEffects(),
			getCurrentCwd: options.getCurrentCwd,
			getCurrentTurnId: (sessionId) => currentCodexTurn(sessionId)?.turnId,
			getStartupPrewarm: prewarm.get,
		});
	};
	type CodexResponsesApi = "openai-responses" | "openai-codex-responses";
	const registeredProviderApis = new Map<string, CodexResponsesApi>();
	const registerProviderShim = (provider: string, api: CodexResponsesApi): void => {
		if (!provider || registeredProviderApis.get(provider) === api) return;
		pi.registerProvider(provider, { api, streamSimple });
		registeredProviderApis.set(provider, api);
	};
	const ensureProviderShimForModel = (model: Model<Api> | undefined, cwd?: string, settings = loadModelSettings(model, cwd)): void => {
		selectedModel = model;
		selectedProfileHash = settings.modelProfileHash;
		if (!model) return;
		if (
			!settings.enabled
			|| !settings.modelProfile?.effective.enabled
			|| !settings.providerShimActive
		) {
			return;
		}
		if (model.api === "openai-responses" || model.api === "openai-codex-responses") {
			registerProviderShim(model.provider, model.api as CodexResponsesApi);
		}
	};

	// Register built-ins first; custom providers require an actual selected
	// model so their URL, auth and model list are never created or overwritten.
	registerProviderShim("openai-codex", "openai-codex-responses");
	registerProviderShim("openai", "openai-responses");

	pi.on("session_start", async (_event, ctx) => {
		prewarm.reset();
		ensureProviderShimForModel(ctx?.model as Model<Api> | undefined, ctx?.cwd);
		presentation?.clear();
		prewarm.start(ctx);
	});
	pi.on("model_select", async (_event, ctx) => {
		ensureProviderShimForModel(ctx?.model as Model<Api> | undefined, ctx?.cwd);
	});
	pi.on("session_shutdown", async (_event, ctx) => {
		prewarm.reset();
		presentation?.flush();
		closeProviderWebSocketSessions(ctx?.sessionManager?.getSessionId?.());
		presentation?.clear();
	});
	pi.on("before_agent_start", async (_event, ctx) => {
		ensureProviderShimForModel(ctx.model as Model<Api> | undefined, ctx.cwd);
	});
	pi.on("agent_end", async () => {
		presentation?.scheduleFlush();
	});
	presentation?.registerRenderers();

	return {
		syncForConfigChange(ctx) {
			const settings = loadModelSettings(ctx.model, ctx.cwd);
			if (!settings.enabled || !settings.webSocketEnabled || settings.modelProfileHash !== selectedProfileHash) {
				prewarm.reset();
				closeProviderWebSocketSessions(ctx.sessionManager?.getSessionId?.());
			}
			ensureProviderShimForModel(ctx.model, ctx.cwd, settings);
		},
		ownsNativeTool: options.ownsNativeTool,
		getToolProtocols: options.getToolProtocols,
		getCurrentTurnId(sessionId) {
			return currentCodexTurn(sessionId)?.turnId;
		},
		getRequestIdentity(sessionId, requestKind = "turn") {
			if (!loadSettings().codexRequestExtensions) return undefined;
			return resolveCodexRequestIdentity(sessionId, undefined, requestKind);
		},
	};
}
