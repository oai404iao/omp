import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CodexBroker } from "../broker.js";

export const SAVE = "Save & Apply";
export type Choice = string | { value: string; label: string; description?: string };

export function isTui(ctx: ExtensionContext): boolean {
	return ctx.mode === "tui" && typeof ctx.ui.custom === "function";
}

export async function choose(ctx: ExtensionContext, title: string, choices: Choice[], footer = "") {
	const items = choices.map(choice => typeof choice === "string" ? { label: choice, value: choice } : choice);
	if (isTui(ctx)) return (await import("./native.js")).select(ctx, title, items, footer);
	return ctx.ui.select([title, footer].filter(Boolean).join("\n"), items.map(item => item.value));
}

export function applied(ctx: ExtensionContext, broker: CodexBroker, path: string) {
	broker.notifyConfigChange(ctx);
	ctx.ui.notify(`Saved ${path} and applied to current session.`, "info");
}
