import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { modelKey } from "@oai404iao/pi-codex-runtime/internal/capabilities";
import { knownEndpointModel } from "@oai404iao/pi-codex-runtime/internal/endpoint-state";
import { loadModelSettings, type ResolvedCodexModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { SERVICE_TIERS, isServiceTier } from "@oai404iao/pi-codex-runtime/internal/service-tier";
import { setSessionServiceTier } from "@oai404iao/pi-codex-runtime/internal/service-tier-state";
import { loadSettings } from "@oai404iao/pi-codex-runtime/internal/settings";

const STATUS_KEY = "codex-service-tier";
const ARGUMENTS = [...SERVICE_TIERS, "unset", "status"];
const USAGE = `/service_tier [${ARGUMENTS.join("|")}]`;

export function serviceTierStatus(settings: ResolvedCodexModelSettings): string {
	const tier = settings.service_tier;
	return tier && !settings.providerShimActive ? `${tier} (Responses shim inactive)` : tier ?? "unset";
}

function syncStatus(ctx: ExtensionContext, report = false): void {
	const defaults = loadSettings(ctx.cwd);
	const sessionId = ctx.sessionManager?.getSessionId?.();
	const model = knownEndpointModel(ctx.model ?? {}, sessionId);
	const settings = loadModelSettings(model, ctx.cwd, defaults, sessionId);
	ctx.ui?.setStatus?.(STATUS_KEY, settings.providerShimActive ? settings.service_tier ?? undefined : undefined);
	if (report) {
		ctx.ui.notify([
			`Codex service tier: ${serviceTierStatus(settings)}`,
			`config default: ${defaults.service_tier ?? "unset"}`,
			`model: ${modelKey(ctx.model)}`,
		].join("\n"), "info");
	}
}

export function registerServiceTier(pi: ExtensionAPI): void {
	pi.registerCommand("service_tier", {
		description: `View or set the Responses service tier for this session. ${USAGE}`,
		getArgumentCompletions: prefix => ARGUMENTS.filter(value => value.startsWith(prefix)).map(value => ({ value, label: value })),
		handler: async (args, ctx) => {
			const command = args.trim().toLowerCase();
			if (command === "" || command === "status") {
				syncStatus(ctx, true);
				return;
			}
			if (command !== "unset" && !isServiceTier(command)) {
				ctx.ui.notify(`Usage: ${USAGE}`, "warning");
				return;
			}
			try {
				setSessionServiceTier(pi, ctx.sessionManager, command === "unset" ? null : command);
			} catch (error) {
				ctx.ui.notify(`Failed to update service tier: ${error instanceof Error ? error.message : String(error)}`, "error");
				return;
			}
			syncStatus(ctx, true);
		},
	});
	pi.on("session_start", (_event, ctx) => syncStatus(ctx));
	pi.on("model_select", (_event, ctx) => syncStatus(ctx));
	pi.on("session_tree", (_event, ctx) => syncStatus(ctx));
	pi.on("session_shutdown", (_event, ctx) => ctx.ui?.setStatus?.(STATUS_KEY, undefined));
}
