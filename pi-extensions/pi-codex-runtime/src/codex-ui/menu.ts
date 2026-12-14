import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CodexBroker } from "../broker.js";
import { advancedConfigSections, doctorReportSections, formatSections, menuHeader, warningCount } from "./diagnostics.js";
import { buildCatalog } from "../model-catalog/catalog.js";
import { choose, isTui } from "./dialog.js";
import { editGlobalSettings } from "./global-settings.js";
import { editModelOverrides } from "./model-overrides.js";

export async function openCodexMenu(pi: ExtensionAPI, broker: CodexBroker, ctx: ExtensionContext) {
	while (true) {
		const { entries } = buildCatalog();
		const users = [...entries.values()].filter(entry => entry.sources.includes("user")).length;
		const warnings = warningCount(ctx);
		const options = [
			{ value: "Global Settings", description: "Switches, search, image generation, WebSocket, and default tier" },
			{ value: "Models & Overrides", description: `Search models and edit minimal overrides (${entries.size} models, ${users} user)` },
			{ value: "Advanced Config (RO)", description: "Read-only summary of endpoint rules and deep model profiles" },
			{ value: "Diagnostics", description: warnings ? `${warnings} warning(s) · Runtime status, paths and tools` : "Runtime status, config paths, tool states, and warnings" },
		];
		const choice = await choose(ctx, menuHeader(ctx, broker), options.map(item => ({ ...item, label: item.value })));
		try {
			switch (choice) {
				case "Global Settings": await editGlobalSettings(ctx, broker); break;
				case "Models & Overrides": await editModelOverrides(ctx, broker); break;
				case "Advanced Config (RO)":
				case "Diagnostics": {
					const content = choice === "Diagnostics" ? doctorReportSections(pi, broker, ctx) : advancedConfigSections(ctx);
					if (isTui(ctx)) await (await import("./native.js")).readOnly(ctx, choice, content);
					else ctx.ui.notify(formatSections(content), "info");
					break;
				}
				default: return;
			}
		} catch (error) {
			ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
		}
	}
}
