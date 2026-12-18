import { sanitizeServiceTierCostMultipliers, sanitizeWebSearch } from "./profile-options.js";
import type {
	ModelProfilePatch,
	NativeCompactionMode,
	ReasoningSummary,
	ResponsesMode,
	ResponsesProfilePatch,
	ResponsesTransport,
	SystemPromptPlacement,
} from "./types.js";

type JsonRecord = Record<string, unknown>;
export const removedHostedImagePatches = new WeakSet<ModelProfilePatch>();

export function isRecord(value: unknown): value is JsonRecord {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function diagnoseUnknownKeys(
	value: JsonRecord,
	allowed: readonly string[],
	path: string,
	diagnostics: string[],
): void {
	const allowedKeys = new Set(allowed);
	for (const key of Object.keys(value)) {
		if (!allowedKeys.has(key)) diagnostics.push(`${path}: unknown property ${key}`);
	}
}

export function normalizeId(value: string): string {
	return value.trim().toLowerCase();
}

export function validModelId(value: unknown): value is string {
	return typeof value === "string" && /^[^\s/]+\/\S+$/.test(value.trim());
}

function stringEnum<T extends string>(value: unknown, values: readonly T[]): T | undefined {
	return typeof value === "string" && values.includes(value as T) ? value as T : undefined;
}

function sanitizeResponses(
	value: unknown,
	path: string,
	diagnostics: string[],
): ResponsesProfilePatch | undefined {
	if (value === undefined) return undefined;
	if (!isRecord(value)) {
		diagnostics.push(`${path}: responses must be an object`);
		return undefined;
	}
	diagnoseUnknownKeys(
		value,
		["audioInput", "providerShim", "endpoint", "mode", "reasoningSummary", "systemPromptPlacement", "transport", "websocketPrewarm",
			"supportsVerbosity", "defaultVerbosity", "defaultReasoningEffort", "supportsReasoningSummary"],
		`${path}.responses`,
		diagnostics,
	);
	const result: ResponsesProfilePatch = {};
	if (typeof value.audioInput === "boolean") result.audioInput = value.audioInput;
	else if (value.audioInput !== undefined) diagnostics.push(`${path}: responses.audioInput must be boolean`);
	if (typeof value.providerShim === "boolean") result.providerShim = value.providerShim;
	else if (value.providerShim !== undefined) diagnostics.push(`${path}: responses.providerShim must be boolean`);
	if (value.endpoint !== undefined) diagnostics.push(`${path}: responses.endpoint was removed and is ignored; endpoint protocol follows Pi's model api.`);
	const mode = stringEnum<ResponsesMode>(value.mode, ["standard", "lite"]);
	if (mode) result.mode = mode;
	else if (value.mode !== undefined) diagnostics.push(`${path}: invalid responses.mode`);
	const reasoningSummary = stringEnum<ReasoningSummary>(
		value.reasoningSummary,
		["auto", "concise", "detailed", "none"],
	);
	if (reasoningSummary) result.reasoningSummary = reasoningSummary;
	else if (value.reasoningSummary !== undefined) diagnostics.push(`${path}: invalid responses.reasoningSummary`);
	const placement = stringEnum<SystemPromptPlacement>(value.systemPromptPlacement, ["instructions", "developer"]);
	if (placement) result.systemPromptPlacement = placement;
	else if (value.systemPromptPlacement !== undefined) diagnostics.push(`${path}: invalid responses.systemPromptPlacement`);
	const transport = stringEnum<ResponsesTransport>(value.transport, ["sse", "websocket", "websocket-cached", "auto"]);
	if (transport) result.transport = transport;
	else if (value.transport !== undefined) diagnostics.push(`${path}: invalid responses.transport`);
	if (typeof value.websocketPrewarm === "boolean") result.websocketPrewarm = value.websocketPrewarm;
	else if (value.websocketPrewarm !== undefined) diagnostics.push(`${path}: responses.websocketPrewarm must be boolean`);
	for (const key of ["supportsVerbosity", "supportsReasoningSummary"] as const) {
		if (typeof value[key] === "boolean") result[key] = value[key];
		else if (value[key] !== undefined) diagnostics.push(`${path}: responses.${key} must be boolean`);
	}
	const verbosity = stringEnum(value.defaultVerbosity, ["low", "medium", "high"] as const);
	if (verbosity) result.defaultVerbosity = verbosity;
	else if (value.defaultVerbosity !== undefined) diagnostics.push(`${path}: invalid defaultVerbosity`);
	const effort = stringEnum(value.defaultReasoningEffort, ["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
	if (effort) result.defaultReasoningEffort = effort;
	else if (value.defaultReasoningEffort !== undefined) diagnostics.push(`${path}: invalid defaultReasoningEffort`);
	return result;
}

function sanitizeProfile(
	value: unknown,
	path: string,
	diagnostics: string[],
): ModelProfilePatch | undefined {
	if (!isRecord(value)) {
		diagnostics.push(`${path}: model entry must be an object`);
		return undefined;
	}
	diagnoseUnknownKeys(
		value,
		["id", "extends", "enabled", "responses", "tools", "compaction", "serviceTierCostMultipliers"],
		path,
		diagnostics,
	);
	if (!validModelId(value.id)) {
		diagnostics.push(`${path}: id must be an exact provider/model id`);
		return undefined;
	}
	const id = value.id.trim();
	const result: ModelProfilePatch = { id };
	if (value.extends !== undefined) {
		if (validModelId(value.extends)) result.extends = value.extends.trim();
		else diagnostics.push(`${path}: extends must be an exact provider/model id`);
	}
	if (typeof value.enabled === "boolean") result.enabled = value.enabled;
	else if (value.enabled !== undefined) diagnostics.push(`${path}: enabled must be boolean`);
	const responses = sanitizeResponses(value.responses, path, diagnostics);
	if (responses) result.responses = responses;
	if (value.tools !== undefined) {
		if (!isRecord(value.tools)) {
			diagnostics.push(`${path}: tools must be an object`);
		} else {
			diagnoseUnknownKeys(
				value.tools,
				["parallelCalls", "applyPatch", "webSearch", "imageGeneration"],
				`${path}.tools`,
				diagnostics,
			);
			const tools: NonNullable<ModelProfilePatch["tools"]> = {};
			if (typeof value.tools.parallelCalls === "boolean") tools.parallelCalls = value.tools.parallelCalls;
			else if (value.tools.parallelCalls !== undefined) diagnostics.push(`${path}: tools.parallelCalls must be boolean`);
			if (value.tools.applyPatch === false || value.tools.applyPatch === "function" || value.tools.applyPatch === "custom") {
				tools.applyPatch = value.tools.applyPatch;
			} else if (value.tools.applyPatch !== undefined) {
				diagnostics.push(`${path}: tools.applyPatch must be false, function, or custom`);
			}
			const webSearch = sanitizeWebSearch(value.tools.webSearch, path, diagnostics);
			if (webSearch !== undefined) tools.webSearch = webSearch;
			if (
				value.tools.imageGeneration === false
				|| value.tools.imageGeneration === "standalone"
			) {
				tools.imageGeneration = value.tools.imageGeneration;
			} else if (value.tools.imageGeneration !== undefined) {
				diagnostics.push(`${path}: ${value.id}: tools.imageGeneration must be false or standalone; hosted image generation was removed`);
				tools.imageGeneration = false;
				removedHostedImagePatches.add(result);
			}
			result.tools = tools;
		}
	}
	const compaction = stringEnum<NativeCompactionMode>(value.compaction, ["pi", "responses"]);
	if (compaction) result.compaction = compaction;
	else if (value.compaction !== undefined) {
		diagnostics.push(`${path}: invalid compaction mode; responses-compact was removed`);
		result.compaction = "pi";
	}
	const multipliers = sanitizeServiceTierCostMultipliers(value.serviceTierCostMultipliers, path, diagnostics);
	if (multipliers !== undefined) result.serviceTierCostMultipliers = multipliers;
	return result;
}

export function parseCatalog(value: unknown, path: string): { models: ModelProfilePatch[]; diagnostics: string[] } {
	const diagnostics: string[] = [];
	if (!isRecord(value)) return { models: [], diagnostics: [`${path}: root value must be an object`] };
	diagnoseUnknownKeys(value, ["$schema", "version", "models"], path, diagnostics);
	if (value.version !== 1) return { models: [], diagnostics: [`${path}: version must be 1`] };
	if (!Array.isArray(value.models)) return { models: [], diagnostics: [...diagnostics, `${path}: models must be an array`] };
	const models: ModelProfilePatch[] = [];
	const seen = new Set<string>();
	for (const [index, candidate] of value.models.entries()) {
		const profile = sanitizeProfile(candidate, `${path}: models[${index}]`, diagnostics);
		if (!profile) continue;
		const key = normalizeId(profile.id);
		if (seen.has(key)) {
			diagnostics.push(`${path}: duplicate model id ${profile.id}`);
			continue;
		}
		seen.add(key);
		models.push(profile);
	}
	return { models, diagnostics };
}
