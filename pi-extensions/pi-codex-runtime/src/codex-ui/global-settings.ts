import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SettingItem } from "@earendil-works/pi-tui";
import type { CodexBroker } from "../broker.js";
import { loadSettings, updateConfig, type CodexGlobalSettings } from "../settings.js";
import { applied, isTui, SAVE } from "./dialog.js";

const toggle = ["true", "false"];
const options = {
	enabled: toggle,
	autoEnable: toggle,
	applyPatch: toggle,
	webSearch: ["live", "cached", "indexed", "off"],
	imageGeneration: toggle,
	imageModel: ["gpt-image-2", "gpt-image-1.5", "gpt-image-1"],
	imageOutputDir: undefined,
	webSocketEnabled: toggle,
	service_tier: ["unset", "default", "auto", "flex", "priority"],
	codexRequestExtensions: toggle,
	glyphStyle: ["unicode", "ascii"],
	deferApplyPatchRendering: ["false", "true"],
} satisfies Record<Exclude<keyof CodexGlobalSettings, "endpoint_config">, string[] | undefined>;

function decode(key: string, value: string) {
	switch (key) {
		case "webSearch": return value === "off" ? false : { mode: value };
		case "service_tier": return value === "unset" ? null : value;
		case "imageOutputDir":
		case "imageModel":
		case "glyphStyle": return value;
		default: return value === "true";
	}
}

export async function editGlobalSettings(ctx: ExtensionContext, broker: CodexBroker) {
	const settings = loadSettings(ctx.cwd);
	const items: SettingItem[] = (Object.keys(options) as (keyof typeof options)[]).map(id => ({
		id, label: id, values: options[id],
		currentValue: id === "webSearch" ? (settings.webSearch ? settings.webSearch.mode : "off") : String(settings[id] ?? "unset"),
		description: id === "service_tier" ? "Default only. Use /service_tier for this session." : undefined,
	}));
	const original = new Map(items.map(item => [item.id, item.currentValue]));
	const changes = new Map<string, string>();
	const title = () => `Global Settings${changes.size ? `  * unsaved changes (${changes.size})` : ""}`;
	const change = (key: string, value: string) => {
		if (original.get(key) === value) changes.delete(key);
		else changes.set(key, value);
		return title();
	};
	while (true) {
		if (isTui(ctx)) {
			const { editSettings } = await import("./native.js");
			if (!await editSettings(ctx, items, change, title(), SAVE)) return;
		} else {
			const key = await ctx.ui.select(title(), [...original.keys(), SAVE]);
			if (!key) return;
			if (key !== SAVE) {
				const item = items.find(item => item.id === key);
				if (!item) return;
				const prompt = `${key}: ${item.currentValue} ${item.description ?? ""}`;
				const value = item.values ? await ctx.ui.select(prompt, item.values) : (await ctx.ui.input(prompt))?.trim();
				if (value === "") ctx.ui.notify(`${key} cannot be empty.`, "error");
				else if (value && (!item.values || item.values.includes(value))) {
					item.currentValue = value;
					change(key, value);
				}
				continue;
			}
		}
		if (!changes.size) return;
		const patch = Object.fromEntries([...changes].map(([key, value]) => [key, decode(key, value)]));
		if (!await ctx.ui.confirm(SAVE, JSON.stringify(patch, null, 2))) continue;
		const path = updateConfig(patch);
		applied(ctx, broker, path);
		return;
	}
}
