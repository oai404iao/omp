import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { CodexRequestProfileOverride } from "./codex-request-profile.js";
import { parseEndpointConfig, type EndpointConfig } from "./endpoint-config.js";
import type { WebSearchProfile } from "./model-catalog/types.js";
import { isServiceTier, type ServiceTier } from "./service-tier.js";

export const PACKAGE_NAME = "pi-codex-minimal-tools";
export const CONFIG_FILE_NAME = "config.json";
export const DEFAULT_WEB_SEARCH_MODE: NonNullable<WebSearchProfile["mode"]> = "live";

export interface CodexGlobalSettings {
	codexRequestExtensions: boolean;
	endpoint_config: EndpointConfig[];
	enabled: boolean;
	glyphStyle: "unicode" | "ascii";
	autoEnable: boolean;
	webSocketEnabled: boolean;
	service_tier: ServiceTier | null;
	applyPatch: boolean;
	webSearch: false | { mode: NonNullable<WebSearchProfile["mode"]> };
	imageGeneration: boolean;
	imageOutputDir: string;
	imageModel: "gpt-image-2" | "gpt-image-1.5" | "gpt-image-1";
	deferApplyPatchRendering: boolean;
}

export interface CodexMinimalToolsSettings extends CodexGlobalSettings {
	nativeProviderTools: boolean;
	openaiTransport: "sse" | "websocket" | "websocket-cached" | "auto";
	openaiWebSocketPrewarm: boolean;
	compactionMode: "pi" | "responses";
	requestProfile: CodexRequestProfileOverride;
	apiKeyMode: boolean;
	webSearchEnabled: boolean;
	applyPatchEnabled: boolean;
	additionalModelIds: string[];
}

export const DEFAULT_GLOBAL_SETTINGS: Readonly<CodexGlobalSettings> = {
	codexRequestExtensions: true,
	endpoint_config: [],
	enabled: true,
	glyphStyle: "unicode",
	autoEnable: true,
	webSocketEnabled: true,
	service_tier: null,
	applyPatch: true,
	webSearch: { mode: DEFAULT_WEB_SEARCH_MODE },
	imageGeneration: true,
	imageOutputDir: ".pi/openai-codex-images",
	imageModel: "gpt-image-2",
	deferApplyPatchRendering: false,
};

export const DEFAULT_SETTINGS: CodexMinimalToolsSettings = {
	...DEFAULT_GLOBAL_SETTINGS,
	nativeProviderTools: true,
	openaiTransport: "sse",
	openaiWebSocketPrewarm: true,
	compactionMode: "pi",
	requestProfile: {},
	apiKeyMode: false,
	webSearchEnabled: false,
	applyPatchEnabled: true,
	additionalModelIds: [],
};

type SettingsRecord = Record<string, unknown>;
const settingsParseWarnings = new Map<string, string>();
const SETTINGS_SOURCE = Symbol("pi-codex-minimal-tools.settings-source");

function expandHome(input: string): string {
	if (input === "~") return homedir();
	if (input.startsWith("~/")) return join(homedir(), input.slice(2));
	return input;
}

export function piUserDir(): string {
	const envDir = process.env.PI_CODING_AGENT_DIR?.trim();
	if (envDir) return resolve(expandHome(envDir));

	const xdgConfigHome = process.env.XDG_CONFIG_HOME?.trim();
	const xdgAgentDir = xdgConfigHome
		? resolve(expandHome(xdgConfigHome), "pi", "agent")
		: join(homedir(), ".config", "pi", "agent");
	if (existsSync(xdgAgentDir)) return xdgAgentDir;

	return resolve(expandHome("~/.pi/agent"));
}

export function configDir(agentDir = piUserDir()): string {
	return join(agentDir, "extensions", PACKAGE_NAME);
}

export function configPath(agentDir = piUserDir()): string {
	return join(configDir(agentDir), CONFIG_FILE_NAME);
}

function asRecord(value: unknown): SettingsRecord | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as SettingsRecord) : undefined;
}

export function readRawConfig(): SettingsRecord {
	const path = configPath();
	if (!existsSync(path)) return {};
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8"));
		settingsParseWarnings.delete(path);
		return asRecord(parsed) ?? {};
	} catch (error) {
		settingsParseWarnings.set(path, error instanceof Error ? error.message : String(error));
		return {};
	}
}

export function settingsDiagnostics(): string[] {
	const raw = readRawConfig();
	const path = configPath();
	const warning = settingsParseWarnings.get(path);
	return [...(warning ? [`${path}: ${warning}`] : []),
		...(raw.directImageApiFallback === true ? ["directImageApiFallback was removed; image execution is disabled until this setting is removed. Configure tools.imageGeneration: standalone in models.json."] : []),
		...(raw.compactionMode === "responses-compact" ? ["compactionMode responses-compact was removed; select responses or pi explicitly. Requests are blocked until migrated; checkpoint protection remains active."] : []),
		...parseEndpointConfig(raw.endpoint_config).diagnostics];
}

function boolSetting(raw: SettingsRecord, key: keyof CodexMinimalToolsSettings): boolean {
	const fallback = DEFAULT_SETTINGS[key];
	const value = raw[key as string];
	return typeof value === "boolean" ? value : Boolean(fallback);
}

function stringSetting(raw: SettingsRecord, key: keyof CodexMinimalToolsSettings): string {
	const fallback = String(DEFAULT_SETTINGS[key]);
	const value = raw[key as string];
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}

function modelIdListSetting(raw: SettingsRecord): string[] {
	const value = raw.additionalModelIds;
	if (!Array.isArray(value)) return [...DEFAULT_SETTINGS.additionalModelIds];

	const seen = new Set<string>();
	const modelIds: string[] = [];
	for (const item of value) {
		if (typeof item !== "string") continue;
		const modelId = item.trim();
		if (!modelId.includes("/")) continue;
		const normalized = modelId.toLowerCase();
		if (seen.has(normalized)) continue;
		seen.add(normalized);
		modelIds.push(modelId);
	}
	return modelIds;
}

function imageModelSetting(raw: SettingsRecord): CodexMinimalToolsSettings["imageModel"] {
	const value = raw.imageModel;
	return value === "gpt-image-2" || value === "gpt-image-1.5" || value === "gpt-image-1" ? value : DEFAULT_SETTINGS.imageModel;
}

function glyphStyleSetting(raw: SettingsRecord): CodexMinimalToolsSettings["glyphStyle"] {
	const value = raw.glyphStyle;
	return value === "ascii" || value === "unicode" ? value : DEFAULT_SETTINGS.glyphStyle;
}

function openaiTransportSetting(raw: SettingsRecord): CodexMinimalToolsSettings["openaiTransport"] {
	const value = raw.openaiTransport;
	return value === "sse" || value === "websocket" || value === "websocket-cached" || value === "auto"
		? value
		: DEFAULT_SETTINGS.openaiTransport;
}

function compactionModeSetting(raw: SettingsRecord): CodexMinimalToolsSettings["compactionMode"] {
	const value = raw.compactionMode;
	if (value === "responses-context-management") return "responses";
	return value === "pi" || value === "responses"
		? value
		: DEFAULT_SETTINGS.compactionMode;
}

function requestProfileSetting(raw: SettingsRecord): CodexRequestProfileOverride {
	const value = asRecord(raw.requestProfile);
	if (!value) return {};
	const profile: CodexRequestProfileOverride = {};
	if (value.responsesMode === "standard" || value.responsesMode === "lite") profile.responsesMode = value.responsesMode;
	if (
		value.reasoningSummary === "auto"
		|| value.reasoningSummary === "concise"
		|| value.reasoningSummary === "detailed"
		|| value.reasoningSummary === "none"
	) {
		profile.reasoningSummary = value.reasoningSummary;
	}
	if (value.systemPromptPlacement === "instructions" || value.systemPromptPlacement === "developer") profile.systemPromptPlacement = value.systemPromptPlacement;
	if (value.patchTransport === "function" || value.patchTransport === "custom") profile.patchTransport = value.patchTransport;
	if (typeof value.supportsHostedTools === "boolean") profile.supportsHostedTools = value.supportsHostedTools;
	if (typeof value.supportsParallelTools === "boolean") profile.supportsParallelTools = value.supportsParallelTools;
	return profile;
}

export function loadSettings(_cwd?: string): CodexMinimalToolsSettings {
	const raw = readRawConfig();
	const webSearchMode = asRecord(raw.webSearch)?.mode;
	const settings: CodexMinimalToolsSettings = {
		codexRequestExtensions: boolSetting(raw, "codexRequestExtensions"),
		endpoint_config: parseEndpointConfig(raw.endpoint_config).entries,
		enabled: boolSetting(raw, "enabled"),
		glyphStyle: glyphStyleSetting(raw),
		autoEnable: boolSetting(raw, "autoEnable"),
		webSocketEnabled: boolSetting(raw, "webSocketEnabled"),
		nativeProviderTools: boolSetting(raw, "nativeProviderTools"),
		openaiTransport: openaiTransportSetting(raw),
		openaiWebSocketPrewarm: boolSetting(raw, "openaiWebSocketPrewarm"),
		service_tier: isServiceTier(raw.service_tier) ? raw.service_tier : DEFAULT_GLOBAL_SETTINGS.service_tier,
		applyPatch: boolSetting(raw, "applyPatch"),
		webSearch: raw.webSearch === false ? false : {
			mode: webSearchMode === "cached" || webSearchMode === "indexed" || webSearchMode === "live"
				? webSearchMode : DEFAULT_WEB_SEARCH_MODE,
		},
		compactionMode: compactionModeSetting(raw),
		requestProfile: requestProfileSetting(raw),
		apiKeyMode: boolSetting(raw, "apiKeyMode"),
		imageGeneration: raw.directImageApiFallback !== true && boolSetting(raw, "imageGeneration"),
		webSearchEnabled: boolSetting(raw, "webSearchEnabled"),
		imageOutputDir: stringSetting(raw, "imageOutputDir"),
		imageModel: imageModelSetting(raw),
		applyPatchEnabled: boolSetting(raw, "applyPatchEnabled"),
		additionalModelIds: modelIdListSetting(raw),
		deferApplyPatchRendering: boolSetting(raw, "deferApplyPatchRendering"),
	};
	Object.defineProperty(settings, SETTINGS_SOURCE, {
		value: raw,
		enumerable: false,
		configurable: false,
		writable: false,
	});
	return settings;
}

export function getSettingsSource(settings: CodexMinimalToolsSettings): SettingsRecord | undefined {
	return (settings as CodexMinimalToolsSettings & { [SETTINGS_SOURCE]?: SettingsRecord })[SETTINGS_SOURCE];
}

export function updateConfig(patch: Partial<CodexMinimalToolsSettings>): string {
	const path = configPath();
	let raw: SettingsRecord = {};
	if (existsSync(path)) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(path, "utf8"));
		} catch (error) {
			throw new Error(`Cannot update malformed config ${path}: ${error instanceof Error ? error.message : String(error)}`);
		}
		const record = asRecord(parsed);
		if (!record) throw new Error(`Cannot update config ${path}: root value must be a JSON object`);
		raw = record;
	}

	const next = { ...raw, ...patch };
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	settingsParseWarnings.delete(path);
	return path;
}

export function resolveSettingsRelativePath(value: string, settingsPath = configPath()): string {
	const expanded = expandHome(value.trim());
	return isAbsolute(expanded) ? expanded : resolve(dirname(settingsPath), expanded);
}
