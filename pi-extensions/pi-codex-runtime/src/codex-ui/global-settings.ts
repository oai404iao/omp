import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SettingItem } from "@earendil-works/pi-tui";
import type { CodexBroker } from "../broker.js";
import { loadSettings, updateConfig, type CodexGlobalSettings } from "../settings.js";
import { applied, isTui, SAVE } from "./dialog.js";

const toggle = ["true", "false"];
const options = {
	enabled: { label: "Codex extension", values: toggle,
		description: "Master switch for Pi Codex provider shim, tools, and compaction" },
	autoEnable: { label: "Auto-activate tools", values: toggle,
		description: "Automatically add supported Codex tools to activeTools on model switch" },
	codexRequestExtensions: { label: "Codex wire extensions", values: toggle,
		description: "Include Codex-specific Responses request fields and headers" },
	applyPatch: { label: "Patch editing (apply_patch)", values: toggle,
		description: "Allow apply_patch file edits when supported by the active model profile" },
	webSearch: { label: "Web search mode", values: ["live", "cached", "indexed", "off"],
		description: "Default search freshness mode, or off to disable web_search globally" },
	imageGeneration: { label: "Image generation", values: toggle,
		description: "Enable standalone image_generation when supported by the model" },
	imageModel: { label: "Image model", values: ["gpt-image-2", "gpt-image-1.5", "gpt-image-1"],
		description: "Default model for standalone image_generation requests" },
	imageOutputDir: { label: "Image output directory", values: undefined,
		description: "Folder for generated images; relative paths use the nearest directory with .git or .pi, or cwd if none is found" },
	webSocketEnabled: { label: "Responses WebSocket", values: toggle,
		description: "Allow WebSocket transport and prewarm; disable to force SSE" },
	service_tier: { label: "Default service tier", values: ["unset", "default", "auto", "flex", "priority"],
		description: "Persisted config.json default tier; use /service_tier for session-only overrides" },
	glyphStyle: { label: "UI glyph style", values: ["unicode", "ascii"],
		description: "Character set for tool output indicators and diff markers" },
	deferApplyPatchRendering: { label: "Defer patch rendering", values: ["false", "true"],
		description: "Wait until apply_patch finishes before rendering full diff output" },
	readAudio: { label: "Read workspace audio", values: toggle,
		description: "Allow read_audio in trusted projects on models with audio input" },
} satisfies Record<Exclude<keyof CodexGlobalSettings, "endpoint_config">, { label: string; values: string[] | undefined; description: string }>;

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
		id, ...options[id],
		currentValue: id === "webSearch" ? (settings.webSearch ? settings.webSearch.mode : "off") : String(settings[id] ?? "unset"),
		description: `${options[id].description} (config: ${id}).`,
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
			if (!await editSettings(ctx, items, change, title(), SAVE, () => changes.size)) return;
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
