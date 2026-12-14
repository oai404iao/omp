import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CodexBroker } from "../broker.js";
import { advancedConfig, doctorReport, menuHeader } from "./diagnostics.js";
import { choose, isTui } from "./dialog.js";
import { editGlobalSettings } from "./global-settings.js";
import { editModelOverrides } from "./model-overrides.js";

export async function openCodexMenu(pi: ExtensionAPI, broker: CodexBroker, ctx: ExtensionContext) {
	const options = ["Global Settings", "Models & Overrides", "Advanced Config (RO)", "Diagnostics"];
	while (true) {
		const choice = await choose(ctx, menuHeader(ctx), options);
		try {
			switch (choice) {
				case "Global Settings": await editGlobalSettings(ctx, broker); break;
				case "Models & Overrides": await editModelOverrides(ctx, broker); break;
				case "Advanced Config (RO)":
				case "Diagnostics": {
					const content = choice === "Diagnostics" ? doctorReport(pi, broker, ctx) : advancedConfig(ctx);
					if (isTui(ctx)) await (await import("./native.js")).readOnly(ctx, choice, content);
					else ctx.ui.notify(content, "info");
					break;
				}
				default: return;
			}
		} catch (error) {
			ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
		}
	}
}
