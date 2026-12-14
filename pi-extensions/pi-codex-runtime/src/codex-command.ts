import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ensureCodexServices } from "./tool-activation.js";
import { doctorReport } from "./codex-ui/diagnostics.js";
import { openCodexMenu } from "./codex-ui/menu.js";

export function ensureCodexCommand(pi: ExtensionAPI): void {
	const broker = ensureCodexServices(pi);
	if (!broker.claim("command:codex")) return;
	pi.registerCommand("codex", {
		description: "Manage Pi Codex settings, model overrides, and diagnostics",
		async handler(args, ctx) {
			switch (args.trim().toLowerCase()) {
				case "": return openCodexMenu(pi, broker, ctx);
				case "doctor":
				case "status": return ctx.ui.notify(doctorReport(pi, broker, ctx), "info");
				default: ctx.ui.notify("Usage: /codex [doctor]", "warning");
			}
		},
	});
}
