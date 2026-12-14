import { existsSync, readFileSync } from "node:fs";
import { atomicWriteJsonFile } from "../settings.js";
import { buildCatalog, bundledEntry, modelsPath } from "./catalog.js";
import { isRecord, normalizeId, parseCatalog, validModelId } from "./parse.js";
import type { ModelCatalogFile, ModelProfilePatch } from "./types.js";

export interface ModelOverrideEdit {
	enabled?: boolean | "inherit";
	extends?: string;
}

export function readUserModelCatalog(): ModelCatalogFile {
	const path = modelsPath();
	if (!existsSync(path)) return { version: 1, models: [] };
	const doc = JSON.parse(readFileSync(path, "utf8"));
	const parsed = parseCatalog(doc, path);
	if (!isRecord(doc) || doc.version !== 1 || !Array.isArray(doc.models) || parsed.models.length !== doc.models.length) {
		throw new Error(parsed.diagnostics.join("\n"));
	}
	return doc as unknown as ModelCatalogFile;
}

function pruneEmpty(value: unknown): void {
	if (!isRecord(value)) return;
	for (const [key, child] of Object.entries(value)) {
		if (key === "serviceTierCostMultipliers") continue; // An empty map explicitly clears inherited prices.
		pruneEmpty(child);
		if (isRecord(child) && Object.keys(child).length === 0) delete value[key];
	}
}

function prepare(id: string, edit?: ModelOverrideEdit) {
	if (!validModelId(id)) throw new Error("Expected an exact provider/model id");
	const doc = readUserModelCatalog();
	const key = normalizeId(id);
	const bundled = bundledEntry(id);
	const index = doc.models.findIndex(model => normalizeId(model.id) === key);
	let patch: ModelProfilePatch | undefined;
	if (edit) {
		patch = doc.models[index] ?? { id: id.trim() };
		if (Object.hasOwn(edit, "extends")) {
			if (edit.extends === undefined) delete patch.extends;
			else if (validModelId(edit.extends)) patch.extends = edit.extends.trim();
			else throw new Error("Expected an exact provider/model parent id");
		}
		if (bundled?.extends && validModelId(patch.extends) && normalizeId(patch.extends) === normalizeId(bundled.extends)) {
			delete patch.extends;
		}
		if (edit.enabled !== undefined) delete patch.enabled;
		pruneEmpty(patch);
		doc.models[index < 0 ? doc.models.length : index] = patch;
	} else if (index >= 0) doc.models.splice(index, 1);

	const parsed = parseCatalog(doc, modelsPath());
	const catalog = buildCatalog(parsed);
	if (catalog.resolved.size !== catalog.entries.size || doc.models.some(model => model.extends !== undefined && !validModelId(model.extends))) {
		throw new Error(catalog.diagnostics.join("\n"));
	}
	if (patch) {
		const baseline = catalog.resolved.get(key)?.enabled ?? true;
		if (typeof edit?.enabled === "boolean" && edit.enabled !== baseline) patch.enabled = edit.enabled;
		if (bundled && Object.keys(patch).length === 1) {
			doc.models.splice(doc.models.indexOf(patch), 1);
			patch = undefined;
		}
	}
	return { doc, patch };
}

export function computeMinimalModelPatch(id: string, edit: ModelOverrideEdit): ModelProfilePatch | undefined {
	return prepare(id, edit).patch;
}

export const previewModelOverrideDiff = computeMinimalModelPatch;

export function upsertUserModelOverride(id: string, edit: ModelOverrideEdit): void {
	atomicWriteJsonFile(modelsPath(), prepare(id, edit).doc);
}

export function removeUserModelOverride(id: string): void {
	atomicWriteJsonFile(modelsPath(), prepare(id).doc);
}
