import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { modelKey } from "@oai404iao/pi-codex-runtime/internal/capabilities";
import { knownEndpointModel } from "@oai404iao/pi-codex-runtime/internal/endpoint-state";
import { loadModelSettings, type ResolvedCodexModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { SERVICE_TIERS, isServiceTier } from "@oai404iao/pi-codex-runtime/internal/service-tier";
import { setSessionServiceTier } from "@oai404iao/pi-codex-runtime/internal/service-tier-state";
import { loadSettings } from "@oai404iao/pi-codex-runtime/internal/settings";

const STATUS_KEY = "codex-service-tier";
const OPTIONS = [...SERVICE_TIERS, "unset"] as const;

export function serviceTierStatus(settings: ResolvedCodexModelSettings): string {
	const tier = settings.service_tier;
	return tier && !settings.providerShimActive ? `${tier} (Responses shim inactive)` : tier ?? "unset";
}

function readStatus(ctx: ExtensionContext) {
	const defaults = loadSettings(ctx.cwd);
	const sessionId = ctx.sessionManager?.getSessionId?.();
	const model = knownEndpointModel(ctx.model ?? {}, sessionId);
	const settings = loadModelSettings(model, ctx.cwd, defaults, sessionId);
	const message = [
		`Codex service tier: ${serviceTierStatus(settings)}`,
		`config default: ${defaults.service_tier ?? "unset"}`,
		`model: ${modelKey(ctx.model)}`,
	].join("\n");
	return { settings, message };
}

export function syncServiceTierStatus(ctx: ExtensionContext, report = false): void {
	const { settings, message } = readStatus(ctx);
	ctx.ui?.setStatus?.(STATUS_KEY, settings.providerShimActive ? settings.service_tier ?? undefined : undefined);
	if (report) ctx.ui.notify(message, "info");
}

export function registerServiceTier(pi: ExtensionAPI): void {
	pi.registerCommand("service_tier", {
		description: "Choose the Responses service tier for this session",
		handler: async (_args, ctx) => {
			const { settings, message } = readStatus(ctx);
			const current = settings.service_tier ?? "unset";
			const selected = await ctx.ui.select(message, [
				`${current} (current)`,
				...OPTIONS.filter(tier => tier !== current),
			]);
			if (selected !== "unset" && !isServiceTier(selected)) return;
			try {
				setSessionServiceTier(pi, ctx.sessionManager, selected === "unset" ? null : selected);
			} catch (error) {
				ctx.ui.notify(`Failed to update service tier: ${error instanceof Error ? error.message : String(error)}`, "error");
				return;
			}
			syncServiceTierStatus(ctx, true);
		},
	});
	pi.on("session_start", (_event, ctx) => syncServiceTierStatus(ctx));
	pi.on("model_select", (_event, ctx) => syncServiceTierStatus(ctx));
	pi.on("session_tree", (_event, ctx) => syncServiceTierStatus(ctx));
	pi.on("session_shutdown", (_event, ctx) => ctx.ui?.setStatus?.(STATUS_KEY, undefined));
}
