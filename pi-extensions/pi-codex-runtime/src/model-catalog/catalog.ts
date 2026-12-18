import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	configDir,
	type CodexMinimalToolsSettings,
} from "../settings.js";
import { resolveCodexRequestProfile } from "../codex-request-profile.js";
import { isRecord, normalizeId, parseCatalog, removedHostedImagePatches } from "./parse.js";
export { normalizeId } from "./parse.js";
import type { EffectiveModelProfile, ModelCatalogFile, ModelIdentityLike, ModelProfilePatch, ModelProfileSource, ResolvedModelProfile } from "./types.js";

export const MODELS_FILE_NAME = "models.json";

type JsonRecord = Record<string, unknown>;

interface CatalogEntry {
	patch: ModelProfilePatch;
	sources: ModelProfileSource[];
	removedHostedImageGeneration?: boolean;
	explicitParallelCalls?: boolean;
}

interface LoadedCatalog {
	entries: Map<string, CatalogEntry>;
	resolved: Map<string, ModelProfilePatch>;
	removedHostedImageGeneration: Set<string>;
	diagnostics: string[];
}

const SAFE_PROFILE: EffectiveModelProfile = {
	enabled: true,
	responses: {
		providerShim: false,
		mode: "standard",
		reasoningSummary: "auto",
		systemPromptPlacement: "developer",
		transport: "sse",
		websocketPrewarm: false,
		supportsVerbosity: false,
		supportsReasoningSummary: false,
	},
	tools: {
		parallelCalls: true,
		applyPatch: false,
		webSearch: false,
		imageGeneration: false,
	},
	compaction: "pi",
	serviceTierCostMultipliers: {},
};

const BUNDLED_CATALOG = parseBundledCatalog();

export function bundledEntry(id: string) {
	return BUNDLED_CATALOG.find(entry => normalizeId(entry.id) === normalizeId(id));
}

function parseBundledCatalog(): ModelProfilePatch[] {
	const path = new URL("./default-models.json", import.meta.url);
	const parsed = JSON.parse(readFileSync(path, "utf8")) as ModelCatalogFile;
	const result = parseCatalog(parsed, "bundled model catalog");
	if (result.diagnostics.length > 0) {
		throw new Error(result.diagnostics.join("\n"));
	}
	return result.models;
}

function deepMerge<T>(base: T, patch: unknown): T {
	if (!isRecord(base) || !isRecord(patch)) return patch as T;
	const output: JsonRecord = { ...base };
	for (const [key, value] of Object.entries(patch)) {
		const current = output[key];
		output[key] = isRecord(current) && isRecord(value)
			? deepMerge(current, value)
			: value;
	}
	return output as T;
}

function mergeProfilePatches(base: ModelProfilePatch, patch: ModelProfilePatch): ModelProfilePatch {
	const { serviceTierCostMultipliers, ...rest } = patch;
	return {
		...deepMerge(base, rest),
		...(serviceTierCostMultipliers === undefined ? {} : { serviceTierCostMultipliers }),
	};
}

export function modelsPath(agentDir?: string): string {
	return join(configDir(agentDir), MODELS_FILE_NAME);
}

function loadUserCatalog(): { models: ModelProfilePatch[]; diagnostics: string[] } {
	const path = modelsPath();
	if (!existsSync(path)) {
		return { models: [], diagnostics: [] };
	}
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8"));
		return parseCatalog(parsed, path);
	} catch (error) {
		const diagnostics = [`${path}: ${error instanceof Error ? error.message : String(error)}`];
		return { models: [], diagnostics };
	}
}

export function buildCatalog(user = loadUserCatalog()): LoadedCatalog {
	const entries = new Map<string, CatalogEntry>();
	for (const patch of BUNDLED_CATALOG) {
		entries.set(normalizeId(patch.id), { patch, sources: ["bundled"] });
	}
	for (const patch of user.models) {
		const key = normalizeId(patch.id);
		const existing = entries.get(key);
		const merged = existing ? mergeProfilePatches(existing.patch, patch) : patch;
		if (patch.extends && patch.enabled === undefined) delete merged.enabled;
		entries.set(key, {
			patch: merged,
			sources: existing ? ["bundled", "user"] : ["user"],
			removedHostedImageGeneration: removedHostedImagePatches.has(patch),
			explicitParallelCalls: patch.tools?.parallelCalls,
		});
	}

	const diagnostics = [...user.diagnostics];
	const resolved = new Map<string, ModelProfilePatch>();
	const removedHostedImageGeneration = new Set<string>();
	const resolving: string[] = [];
	const invalid = new Set<string>();
	const resolveEntry = (key: string): ModelProfilePatch | undefined => {
		if (resolved.has(key)) return resolved.get(key);
		if (invalid.has(key)) return undefined;
		const entry = entries.get(key);
		if (!entry) return undefined;
		const cycleIndex = resolving.indexOf(key);
		if (cycleIndex >= 0) {
			const cycle = [...resolving.slice(cycleIndex), key]
				.map((item) => entries.get(item)?.patch.id ?? item)
				.join(" -> ");
			diagnostics.push(`model catalog: cyclic extends: ${cycle}`);
			for (const item of resolving.slice(cycleIndex)) invalid.add(item);
			return undefined;
		}
		resolving.push(key);
		let patch = entry.patch;
		let removedImageSetting = entry.removedHostedImageGeneration === true;
		if (patch.extends) {
			const parentKey = normalizeId(patch.extends);
			const parent = resolveEntry(parentKey);
			if (!parent) {
				if (!invalid.has(key)) diagnostics.push(`model catalog: ${patch.id} extends missing or invalid profile ${patch.extends}`);
				invalid.add(key);
				resolving.pop();
				return undefined;
			}
			if (patch.tools?.imageGeneration === undefined) {
				removedImageSetting = removedHostedImageGeneration.has(parentKey);
			}
			patch = {
				...mergeProfilePatches(parent, patch),
				id: entry.patch.id,
				extends: entry.patch.extends,
			};
		}
		resolving.pop();
		if (!invalid.has(key)) {
			resolved.set(key, patch);
			if (removedImageSetting) removedHostedImageGeneration.add(key);
		}
		return invalid.has(key) ? undefined : patch;
	};
	for (const key of entries.keys()) resolveEntry(key);
	return { entries, resolved, removedHostedImageGeneration, diagnostics };
}

function stableValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(stableValue);
	if (!isRecord(value)) return value;
	return Object.fromEntries(
		Object.entries(value)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, item]) => [key, stableValue(item)]),
	);
}

function profileHash(profile: EffectiveModelProfile): string {
	return createHash("sha256")
		.update(JSON.stringify(stableValue(profile)))
		.digest("hex")
		.slice(0, 16);
}

function normalizeProfile(
	patch: ModelProfilePatch,
	diagnostics: string[],
	explicitParallelCalls?: boolean,
): EffectiveModelProfile {
	const effective: EffectiveModelProfile = {
		enabled: patch.enabled ?? SAFE_PROFILE.enabled,
		responses: deepMerge(SAFE_PROFILE.responses, patch.responses ?? {}),
		tools: deepMerge(SAFE_PROFILE.tools, patch.tools ?? {}),
		compaction: patch.compaction ?? SAFE_PROFILE.compaction,
		serviceTierCostMultipliers: { ...(patch.serviceTierCostMultipliers ?? SAFE_PROFILE.serviceTierCostMultipliers) },
	};
	effective.responses.reasoningSummary = resolveCodexRequestProfile({
		responsesMode: effective.responses.mode,
		reasoningSummary: patch.responses?.reasoningSummary,
	}).reasoningSummary;
	if (effective.responses.systemPromptPlacement !== "developer") {
		diagnostics.push(`${patch.id}: Responses instructions now use developer input; systemPromptPlacement is normalized to developer`);
		effective.responses.systemPromptPlacement = "developer";
	}

	if (effective.responses.mode === "lite") {
		if (explicitParallelCalls) {
			diagnostics.push(`${patch.id}: Responses Lite disables parallel tool calls; tools.parallelCalls was normalized to false`);
		}
		effective.tools.parallelCalls = false;
		if (effective.tools.webSearch && effective.tools.webSearch.implementation === "hosted") {
			diagnostics.push(`${patch.id}: Responses Lite cannot use hosted web search; webSearch was disabled`);
			effective.tools.webSearch = false;
		}
	}
	if (!effective.responses.providerShim) {
		if (effective.tools.applyPatch === "custom") {
			diagnostics.push(`${patch.id}: custom apply_patch requires responses.providerShim; applyPatch was disabled`);
			effective.tools.applyPatch = false;
		}
		if (effective.tools.webSearch && effective.tools.webSearch.implementation === "hosted") {
			diagnostics.push(`${patch.id}: hosted web search requires responses.providerShim; webSearch was disabled`);
			effective.tools.webSearch = false;
		}
		if (effective.compaction !== "pi") {
			diagnostics.push(`${patch.id}: native compaction requires responses.providerShim; compaction was reset to pi`);
			effective.compaction = "pi";
		}
		if (Object.keys(effective.serviceTierCostMultipliers).length > 0) {
			diagnostics.push(`${patch.id}: serviceTierCostMultipliers require responses.providerShim`);
			effective.serviceTierCostMultipliers = {};
		}
	}
	return effective;
}

function modelId(model: ModelIdentityLike | undefined): string | undefined {
	const provider = model?.provider?.trim();
	const id = model?.id?.trim() || model?.name?.trim();
	return provider && id ? `${provider}/${id}` : undefined;
}

export function resolveModelProfile(
	model: ModelIdentityLike | undefined,
	options: { settings?: CodexMinimalToolsSettings } = {},
): ResolvedModelProfile | undefined {
	const id = modelId(model);
	return id ? resolveEntryProfile(buildCatalog(), id) : undefined;
}

function resolveEntryProfile(catalog: LoadedCatalog, id: string): ResolvedModelProfile | undefined {
	const key = normalizeId(id);
	const patch = catalog.resolved.get(key);
	if (!patch) return undefined;
	const diagnostics = [...catalog.diagnostics];
	const entry = catalog.entries.get(key)!;
	const effective = normalizeProfile(patch, diagnostics, entry.explicitParallelCalls);
	if (!entry.patch.responses?.audioInput) delete effective.responses.audioInput;
	return {
		id,
		sources: entry.sources,
		profileHash: profileHash(effective),
		effective,
		diagnostics,
		...(catalog.removedHostedImageGeneration.has(key) ? { removedHostedImageGeneration: true } : {}),
	};
}

export function listResolvedModelProfiles(
	options: { settings?: CodexMinimalToolsSettings } = {},
): ResolvedModelProfile[] {
	const catalog = buildCatalog();
	const profiles: ResolvedModelProfile[] = [];
	for (const entry of catalog.resolved.values()) {
		const resolved = resolveEntryProfile(catalog, entry.id);
		if (resolved) profiles.push(resolved);
	}
	return profiles;
}

export function modelCatalogDiagnostics(): string[] {
	return buildCatalog().diagnostics;
}
