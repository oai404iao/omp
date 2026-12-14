import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CodexBroker } from "../broker.js";
import { modelKey } from "../capabilities.js";
import { bundledEntry, listResolvedModelProfiles, modelsPath, normalizeId } from "../model-catalog/catalog.js";
import {
	previewModelOverrideDiff, readUserModelCatalog, removeUserModelOverride, upsertUserModelOverride,
	type ModelOverrideEdit,
} from "../model-catalog/store.js";
import { applied, choose, chooseSearchable, SAVE } from "./dialog.js";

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
	const rank = (key: string) => active && key === normalizeId(active) ? 0 : users.has(key) ? 1 : 2;
	const choices = [...ids].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)).map(([key, value]) => {
		const profile = profiles.get(key);
		const effective = profile?.effective;
		const parent = users.get(key)?.extends ?? bundledEntry(value)?.extends;
		const source = profile?.sources.join("+") ?? (users.has(key) ? "user" : "none");
		const enabled = effective?.enabled ? "on" : "off";
		const isActive = rank(key) === 0;
		return {
			value, label: value, active: isActive,
			searchText: `${value} ${source} ${effective?.enabled ? "enabled on" : "disabled off"} ${parent ?? ""}${isActive ? " active" : ""}`,
			metadata: `${source.padEnd(12)}  ${enabled.padEnd(3)}  ${parent ? `extends ${parent}` : "standalone"}`,
			detail: `Selected: ${value} · source: ${source} · enabled: ${enabled} · extends: ${parent ?? NONE}\n` +
				(effective ? `Effective: Responses ${effective.responses.mode} · transport: ${effective.responses.transport} · compaction: ${effective.compaction}` : "Effective: no resolved profile"),
		};
	});
	let id = await chooseSearchable(ctx, `Models & Overrides  (${choices.length} total · ${users.size} user)`, [
		{ value: ADD, label: ADD, searchText: "add custom model override", detail: "Add a new provider/model entry to models.json (only edited fields are written)." },
		...choices,
	]);
	if (id === ADD) id = (await ctx.ui.input("Custom model (provider/model)"))?.trim();
	if (id === undefined) return;
	if (!/^[^\s/]+\/\S+$/.test(id)) throw new Error("Expected a model ID in provider/model format.");
	const key = normalizeId(id);
	const user = users.get(key);
	const parents = choices.filter(row => normalizeId(row.value) !== key && profiles.has(normalizeId(row.value)));
	const profile = profiles.get(key);
	const bundled = bundledEntry(id);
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
		const changed = Number(enabled !== (user?.enabled ?? "inherit")) + Number(parent !== user?.extends);
		const pending = user || bundled ? changed : Math.max(1, changed);
		const source = profile?.sources.join("+") ?? (user ? "user" : "none");
		const base = parent ?? bundled?.extends;
		const inherited = parent ? profiles.get(normalizeId(parent))?.effective.enabled :
			bundled?.enabled ?? (base ? profiles.get(normalizeId(base))?.effective.enabled : true);
		const state = enabled === "inherit" ? `inherit (${inherited === false ? "off" : "on"})` : String(enabled);
		const title = `Model Override: ${id}${pending ? `  * unsaved changes (${pending})` : ""}\nSource: ${source} · Enabled: ${state} · Extends: ${base ?? NONE}`;
		const choice = await choose(ctx, title, [
			{ value: "enabled", label: "Model enabled", description: `Current: ${state} · Override Codex handling` },
			{ value: "extends", label: "Inherit profile (extends)", description: `Current: ${parent ?? NONE} · Search & select base profile` },
			...(user ? [{ value: RESET, label: RESET, description: "Delete this entry from models.json" }] : []),
			...(valid ? [{ value: SAVE, label: SAVE, description: pending ? `${pending} pending (Ctrl+S) · Write minimal diff to models.json (0600)` : "0 pending · No unsaved changes" }] : []),
		], `\nMinimal models.json write preview:\n${preview}`, { pending, save: SAVE });
		switch (choice) {
			case "enabled": {
				const value = await choose(ctx, "enabled", ["inherit", "true", "false"]);
				if (value) edit.enabled = value === "inherit" ? value : value === "true";
				break;
			}
			case "extends": {
				const value = await chooseSearchable(ctx, "Inherit profile (extends)", [
					{ value: NONE, label: NONE, searchText: "none", detail: "Remove the user-defined parent." }, ...parents,
				]);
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
