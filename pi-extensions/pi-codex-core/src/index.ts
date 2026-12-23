import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ensureCodexCommand, ensureCodexServices } from "@oai404iao/pi-codex-runtime";
import { knownEndpointModel } from "@oai404iao/pi-codex-runtime/internal/endpoint-state";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { loadSettings } from "@oai404iao/pi-codex-runtime/internal/settings";
import { ownsRegisteredTool, snapshotOwnedToolProtocols } from "@oai404iao/pi-codex-runtime/internal/tool-activation";
import { registerResponsesProviderRuntime } from "./extension/provider-runtime.js";
import { prepareAudio } from "./audio.js";
import { registerNativeCompaction } from "./native-compaction.js";
import { rewriteNativeOpenAiTools } from "./provider-native-tools.js";
import { requestBodyToolOptions } from "./providers/openai-codex/request-body.js";
import { registerServiceTier, syncServiceTierStatus } from "./service-tier.js";

export { createAudioMessage } from "./audio.js";

export default function codexCore(pi: ExtensionAPI): void {
	const broker = ensureCodexServices(pi);
	ensureCodexCommand(pi);
	if (!broker.claim("package:core")) return;
	const ownsNativeTool = (name: "web_search" | "image_generation" | "read_audio") => ownsRegisteredTool(pi, broker, name);
	const getToolProtocols = (tools?: Parameters<typeof snapshotOwnedToolProtocols>[2]) => snapshotOwnedToolProtocols(pi, broker, tools);
	let currentCwd = process.cwd();
	pi.on("session_start", (_event, ctx) => { currentCwd = ctx.cwd; });
	pi.on("model_select", (_event, ctx) => { currentCwd = ctx.cwd; });
	let controller: ReturnType<typeof registerResponsesProviderRuntime> | undefined;
	const install = () => {
		broker.coreEnabled = loadSettings(currentCwd).enabled;
		if (controller || !broker.coreEnabled) return;
		controller = registerResponsesProviderRuntime(pi, { getCurrentCwd: () => currentCwd, ownsNativeTool, getToolProtocols }, {
			// Shared services own presentation hooks even when core is absent.
			clear() {}, flush() {}, scheduleFlush() {}, registerRenderers() {},
			streamEffects: () => broker.presentation.streamEffects(),
		});
		broker.engine = {
			customTools: true, hostedWebSearch: true, prepareAudio,
			supports(model) {
				const settings = loadModelSettings(model, currentCwd);
				return !broker.closed && settings.enabled && settings.providerShimActive === true
					&& settings.modelProfile?.effective.enabled === true
					&& (model.api === "openai-responses" || model.api === "openai-codex-responses")
					&& !settings.requestBlockedReason;
			},
		};
		registerNativeCompaction(pi, controller);
	};
	install();
	registerServiceTier(pi);
	broker.onConfigChange("core", ctx => {
		currentCwd = ctx.cwd;
		install();
		controller?.syncForConfigChange(ctx);
		syncServiceTierStatus(ctx);
	});

	pi.on("before_provider_request", (event, ctx) => {
		currentCwd = ctx.cwd;
		const settings = loadSettings(ctx.cwd);
		const model = ctx.model;
		const modelSettings = loadModelSettings(knownEndpointModel(model ?? {}, ctx.sessionManager?.getSessionId?.()), ctx.cwd, settings, ctx.sessionManager?.getSessionId?.());
		if (!modelSettings.providerShimActive) return undefined;
		const result = rewriteNativeOpenAiTools(event.payload, {
			...requestBodyToolOptions(modelSettings),
			ownsNativeTool,
		});
		return result.rewritten.length > 0 || result.removed.length > 0
			? result.payload
			: undefined;
	});
}
