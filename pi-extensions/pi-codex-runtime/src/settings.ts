import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, openSync, renameSync, unlinkSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parseEndpointConfig, type EndpointConfig } from "./endpoint-config.js";
import type { WebSearchProfile } from "./model-catalog/types.js";
import { isServiceTier, type ServiceTier } from "./service-tier.js";

export const PACKAGE_NAME = "pi-codex";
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
	readAudio?: boolean;
	applyPatch: boolean;
	webSearch: false | { mode: NonNullable<WebSearchProfile["mode"]> };
	imageGeneration: boolean;
	imageOutputDir: string;
	imageModel: "gpt-image-2" | "gpt-image-1.5" | "gpt-image-1";
	deferApplyPatchRendering: boolean;
}

export type CodexMinimalToolsSettings = CodexGlobalSettings;

export const DEFAULT_GLOBAL_SETTINGS: Readonly<CodexGlobalSettings> = {
	codexRequestExtensions: true,
	endpoint_config: [],
	enabled: true,
	glyphStyle: "unicode",
	autoEnable: true,
	webSocketEnabled: true,
	service_tier: null,
	readAudio: true,
	applyPatch: true,
	webSearch: { mode: DEFAULT_WEB_SEARCH_MODE },
	imageGeneration: true,
	imageOutputDir: ".pi/openai-codex-images",
	imageModel: "gpt-image-2",
	deferApplyPatchRendering: false,
};

export const DEFAULT_SETTINGS = DEFAULT_GLOBAL_SETTINGS;

const LEGACY_CONFIG_DIAGNOSTICS: Readonly<Record<string, string>> = {
	nativeProviderTools: "configure responses.providerShim and tools in models.json",
	openaiTransport: "configure responses.transport in models.json",
	openaiWebSocketPrewarm: "configure responses.websocketPrewarm in models.json",
	compactionMode: "configure compaction in models.json",
	requestProfile: "configure responses and tools in models.json",
	apiKeyMode: "configure authentication and api in Pi",
	webSearchEnabled: "use webSearch",
	applyPatchEnabled: "use applyPatch",
	additionalModelIds: "add exact provider/model entries to models.json",
};

type SettingsRecord = Record<string, unknown>;
const settingsParseWarnings = new Map<string, string>();
const SETTINGS_SOURCE = Symbol("pi-codex.settings-source");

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
	settingsParseWarnings.delete(path);
	if (!existsSync(path)) return {};
	try {
		const parsed = asRecord(JSON.parse(readFileSync(path, "utf8")));
		if (!parsed) throw new Error("root value must be a JSON object");
		return parsed;
	} catch (error) {
		settingsParseWarnings.set(path, error instanceof Error ? error.message : String(error));
		return {};
	}
}

export function settingsDiagnostics(): string[] {
	const raw = readRawConfig();
	const path = configPath();
	const warning = settingsParseWarnings.get(path);
	const legacy = Object.entries(LEGACY_CONFIG_DIAGNOSTICS)
		.filter(([key]) => Object.hasOwn(raw, key) && !(key === "compactionMode" && raw.compactionMode === "responses-compact"))
		.map(([key, hint]) => `"${key}" is a legacy config.json setting and is ignored; ${hint}.`);
	return [...legacy, ...(warning ? [`${path}: ${warning}`] : []),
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

function imageModelSetting(raw: SettingsRecord): CodexMinimalToolsSettings["imageModel"] {
	const value = raw.imageModel;
	return value === "gpt-image-2" || value === "gpt-image-1.5" || value === "gpt-image-1" ? value : DEFAULT_SETTINGS.imageModel;
}

function glyphStyleSetting(raw: SettingsRecord): CodexMinimalToolsSettings["glyphStyle"] {
	const value = raw.glyphStyle;
	return value === "ascii" || value === "unicode" ? value : DEFAULT_SETTINGS.glyphStyle;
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
		service_tier: isServiceTier(raw.service_tier) ? raw.service_tier : DEFAULT_GLOBAL_SETTINGS.service_tier,
		readAudio: boolSetting(raw, "readAudio"),
		applyPatch: boolSetting(raw, "applyPatch"),
		webSearch: raw.webSearch === false ? false : {
			mode: webSearchMode === "cached" || webSearchMode === "indexed" || webSearchMode === "live"
				? webSearchMode : DEFAULT_WEB_SEARCH_MODE,
		},
		imageGeneration: raw.directImageApiFallback !== true && boolSetting(raw, "imageGeneration"),
		imageOutputDir: stringSetting(raw, "imageOutputDir"),
		imageModel: imageModelSetting(raw),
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

	const changes = Object.entries(patch).filter(([key]) => Object.hasOwn(DEFAULT_SETTINGS, key));
	atomicWriteJsonFile(path, { ...raw, ...Object.fromEntries(changes) });
	settingsParseWarnings.delete(path);
	return path;
}

export function resolveSettingsRelativePath(value: string, settingsPath = configPath()): string {
	const expanded = expandHome(value.trim());
	return isAbsolute(expanded) ? expanded : resolve(dirname(settingsPath), expanded);
}

export function atomicWriteJsonFile(path: string, data: unknown): void {
	const dir = dirname(path);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const tmp = join(dir, `.${basename(path)}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
	const fd = openSync(tmp, "wx", 0o600);
	try {
		try {
			writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		chmodSync(tmp, 0o600);
		renameSync(tmp, path);
	} catch (error) {
		try { unlinkSync(tmp); } catch {}
		throw error;
	}
}
