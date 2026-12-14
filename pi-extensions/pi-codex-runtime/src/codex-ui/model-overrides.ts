import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CodexBroker } from "../broker.js";
import { modelKey } from "../capabilities.js";
import { bundledEntry, listResolvedModelProfiles, modelsPath, normalizeId } from "../model-catalog/catalog.js";
import {
	previewModelOverrideDiff, readUserModelCatalog, removeUserModelOverride, upsertUserModelOverride,
	type ModelOverrideEdit,
} from "../model-catalog/store.js";
import { applied, choose, SAVE } from "./dialog.js";

const ADD = "+ Add custom model override (provider/model)";
const RESET = "Reset user override";
const NONE = "(none)";

export async function editModelOverrides(ctx: ExtensionContext, broker: CodexBroker) {
	const users = new Map(readUserModelCatalog().models.map(entry => [normalizeId(entry.id), entry]));
	const profiles = new Map(listResolvedModelProfiles().map(profile => [normalizeId(profile.id), profile]));
	const active = ctx.model && modelKey(ctx.model);
	const ids = new Map<string, string>();
	if (active) ids.set(normalizeId(active), active);
	for (const [key, entry] of users) ids.set(key, entry.id);
	for (const [key, profile] of profiles) ids.set(key, profile.id);
	const choices = [...ids].map(([key, value]) => {
		const profile = profiles.get(key);
		const user = users.get(key);
		const parent = user?.extends ?? bundledEntry(value)?.extends ?? "-";
		const source = profile?.sources.join("+") ?? (user ? "user" : "none");
		return {
			value, label: active && normalizeId(active) === key ? `${value} [active]` : value,
			description: `[source: ${source}] enabled=${profile?.effective.enabled ? "on" : "off"} extends=${parent}`,
		};
	});
	let id = await choose(ctx, "Models & Overrides", [ADD, ...choices]);
	if (id === ADD) id = (await ctx.ui.input("Custom model (provider/model)"))?.trim();
	if (id === undefined) return;
	if (!/^[^\s/]+\/\S+$/.test(id)) throw new Error("Expected a model ID in provider/model format.");
	const key = normalizeId(id);
	const user = users.get(key);
	const parents = [...profiles].filter(([parent]) => parent !== key).map(([, profile]) => profile.id);
	const edit: ModelOverrideEdit = {};
	while (true) {
		let preview: string;
		let valid = true;
		try {
			const patch = previewModelOverrideDiff(id, edit);
			preview = patch ? JSON.stringify(patch, null, 2) : "(entry will be removed; matches bundled default)";
		} catch (error) {
			valid = false;
			preview = error instanceof Error ? error.message : String(error);
		}
		const enabled = edit.enabled ?? user?.enabled ?? "inherit";
		const parent = Object.hasOwn(edit, "extends") ? edit.extends : user?.extends;
		const choice = await choose(ctx, `${id}  enabled=${enabled}  extends=${parent ?? NONE}`,
			["enabled", "extends", ...(user ? [RESET] : []), ...(valid ? [SAVE] : [])], `\n${preview}`);
		switch (choice) {
			case "enabled": {
				const value = await choose(ctx, "enabled", ["inherit", "true", "false"]);
				if (value) edit.enabled = value === "inherit" ? value : value === "true";
				break;
			}
			case "extends": {
				const value = await choose(ctx, "extends", [NONE, ...parents]);
				if (value) edit.extends = value === NONE ? undefined : value;
				break;
			}
			case RESET:
				if (!user || !await ctx.ui.confirm(RESET, `Remove the entire user entry for ${id}?`)) break;
				removeUserModelOverride(id);
				applied(ctx, broker, modelsPath());
				return;
			case SAVE:
				if (!valid || !await ctx.ui.confirm(SAVE, `${id}\n${preview}`)) break;
				upsertUserModelOverride(id, edit);
				applied(ctx, broker, modelsPath());
				return;
			default: return;
		}
	}
}
