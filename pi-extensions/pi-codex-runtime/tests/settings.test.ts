import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	DEFAULT_GLOBAL_SETTINGS,
	DEFAULT_SETTINGS,
	configPath,
	loadSettings,
	settingsDiagnostics,
	updateConfig,
} from "@oai404iao/pi-codex-runtime/internal/settings";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { SERVICE_TIERS } from "@oai404iao/pi-codex-runtime/internal/service-tier";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pi-codex-minimal-tools-"));
}

function withAgentDir<T>(fn: (agentDir: string) => T): T {
	const root = tempDir();
	const agentDir = join(root, "agent");
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		return fn(agentDir);
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(root, { recursive: true, force: true });
	}
}

function writeConfig(agentDir: string, value: unknown): void {
	const dir = join(agentDir, "extensions", "pi-codex-minimal-tools");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "config.json"), typeof value === "string" ? value : JSON.stringify(value));
}

test("config schema exposes only global settings and their defaults", () => {
	const schema = JSON.parse(readFileSync(new URL("../config.schema.json", import.meta.url), "utf8"));
	assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
	assert.equal(schema.additionalProperties, false);
	assert.deepEqual(
		Object.keys(schema.properties).filter((key) => key !== "$schema").sort(),
		Object.keys(DEFAULT_GLOBAL_SETTINGS).sort(),
	);
	for (const [key, value] of Object.entries(DEFAULT_GLOBAL_SETTINGS)) {
		assert.deepEqual(schema.properties[key].default, value, `schema default for ${key}`);
	}
	assert.deepEqual(schema.properties.service_tier.enum, [null, ...SERVICE_TIERS]);
	assert.equal(
		Object.values(schema.properties).some(
			(value: any) => value?.deprecated === true,
		),
		false,
	);
});

test("global tool gates load independently without becoming legacy profile overrides", () => withAgentDir(agentDir => {
	writeConfig(agentDir, { applyPatch: false, webSearch: false, imageGeneration: false });
	const base = loadSettings();
	assert.equal(base.applyPatch, false);
	assert.equal(base.webSearch, false);
	assert.equal(base.imageGeneration, false);
	const resolved = loadModelSettings({ provider: "openai", id: "gpt-5.6-sol", api: "openai-responses" }, undefined, base);
	assert.deepEqual(resolved.modelProfile?.sources, ["bundled"]);
	assert.equal(resolved.modelProfile?.effective.tools.applyPatch, "custom");
	assert.equal(resolved.applyPatchEnabled, false);
	assert.equal(resolved.webSearchEnabled, false);
	assert.equal(resolved.imageGeneration, false);
	assert.equal(resolved.requestProfile.responsesMode, "lite");
	assert.equal(resolved.openaiTransport, "auto");
	assert.equal(resolved.compactionMode, "responses");
	writeConfig(agentDir, { applyPatch: "false", webSearch: null });
	assert.equal(loadSettings().applyPatch, true);
	assert.deepEqual(loadSettings().webSearch, { mode: "live" });
}));

test("global webSearch accepts a shared mode or the existing boolean switches", () => withAgentDir(agentDir => {
	assert.deepEqual(loadSettings().webSearch, { mode: "live" });
	for (const [webSearch, expected] of [
		[true, { mode: "live" }],
		[false, false],
		[{}, { mode: "live" }],
		[{ mode: "cached" }, { mode: "cached" }],
		[{ mode: "indexed" }, { mode: "indexed" }],
	] as const) {
		writeConfig(agentDir, { webSearch });
		assert.deepEqual(loadSettings().webSearch, expected);
	}
}));

test("global service_tier accepts supported tiers and defaults to null", () => withAgentDir(agentDir => {
	assert.equal(loadSettings().service_tier, null);
	for (const tier of [null, "auto", "default", "flex", "priority", "ultrafast"]) {
		writeConfig(agentDir, { service_tier: tier });
		assert.equal(loadSettings().service_tier, tier);
	}
	for (const invalid of [true, "fast", " Priority "]) {
		writeConfig(agentDir, { service_tier: invalid });
		assert.equal(loadSettings().service_tier, null);
	}
}));

test("global tool gates intersect legacy settings without changing their precedence", () => withAgentDir(agentDir => {
	writeConfig(agentDir, { applyPatch: false, webSearch: false, applyPatchEnabled: true, webSearchEnabled: true });
	const resolved = loadModelSettings({ provider: "openai", id: "gpt-5.5", api: "openai-responses" });
	assert.ok(resolved.modelProfile?.sources.includes("legacy"));
	assert.equal(resolved.modelProfile?.effective.tools.applyPatch, "function");
	assert.equal(resolved.modelProfile?.effective.tools.webSearch && resolved.modelProfile.effective.tools.webSearch.implementation, "hosted");
	assert.equal(resolved.applyPatchEnabled, false);
	assert.equal(resolved.webSearchEnabled, false);
	writeConfig(agentDir, { applyPatch: true, webSearch: true, applyPatchEnabled: false, webSearchEnabled: false });
	const legacyDisabled = loadModelSettings({ provider: "openai", id: "gpt-5.5", api: "openai-responses" });
	assert.equal(legacyDisabled.applyPatchEnabled, false);
	assert.equal(legacyDisabled.webSearchEnabled, false);
}));

test("settingsDiagnostics reports malformed config.json", () => {
	withAgentDir((agentDir) => {
		writeConfig(agentDir, "{");
		const diagnostics = settingsDiagnostics();
		assert.equal(diagnostics.length, 1);
		assert.match(diagnostics[0]!, /extensions[/\\]pi-codex-minimal-tools[/\\]config\.json/);
	});
});

test("loadSettings reads package config and nested request profile", () => {
	withAgentDir((agentDir) => {
		writeConfig(agentDir, {
			autoEnable: false,
			webSocketEnabled: false,
			apiKeyMode: true,
			openaiTransport: "websocket-cached",
			openaiWebSocketPrewarm: false,
			service_tier: "priority",
			imageOutputDir: "custom-images",
			imageModel: "gpt-image-1",
			webSearchEnabled: true,
			additionalModelIds: [
				" openai/deepseek-v4-flash ",
				"OPENAI/deepseek-v4-flash",
				"invalid",
			],
			compactionMode: "responses",
			requestProfile: {
				responsesMode: "standard",
				reasoningSummary: "detailed",
				systemPromptPlacement: "developer",
				patchTransport: "function",
				supportsHostedTools: false,
				supportsParallelTools: false,
			},
		});
		const settings = loadSettings();
		assert.equal(settings.autoEnable, false);
		assert.equal(settings.webSocketEnabled, false);
		assert.equal(settings.apiKeyMode, true);
		assert.equal(settings.openaiTransport, "websocket-cached");
		assert.equal(settings.openaiWebSocketPrewarm, false);
		assert.equal(settings.service_tier, "priority");
		assert.equal(settings.imageOutputDir, "custom-images");
		assert.equal(settings.imageModel, "gpt-image-1");
		assert.equal(settings.webSearchEnabled, true);
		assert.deepEqual(settings.additionalModelIds, ["openai/deepseek-v4-flash"]);
		assert.equal(settings.compactionMode, "responses");
		assert.deepEqual(settings.requestProfile, {
			responsesMode: "standard",
			reasoningSummary: "detailed",
			systemPromptPlacement: "developer",
			patchTransport: "function",
			supportsHostedTools: false,
			supportsParallelTools: false,
		});
		assert.equal(settings.applyPatchEnabled, true);
	});
});

test("removed execution paths require migration without unloading checkpoint protection", () => withAgentDir(agentDir => {
	writeConfig(agentDir, { directImageApiFallback: true });
	assert.equal(loadSettings().imageGeneration, false);
	assert.ok(settingsDiagnostics().some(line => line.includes("directImageApiFallback was removed")));
	writeConfig(agentDir, { compactionMode: "responses-compact" });
	assert.equal(loadSettings().compactionMode, "pi");
	assert.ok(settingsDiagnostics().some(line => line.includes("responses-compact was removed")));
	assert.match(loadModelSettings({ provider: "openai", id: "gpt-5.5" }).requestBlockedReason ?? "", /responses-compact was removed/);
}));

test("updateConfig preserves existing keys and writes the service tier default", () => {
	withAgentDir((agentDir) => {
		writeConfig(agentDir, {
			$schema: "/tmp/config.schema.json",
			webSearchEnabled: true,
		});
		updateConfig({
			service_tier: "flex",
		});
		const raw = JSON.parse(readFileSync(configPath(), "utf8"));
		assert.equal(raw.$schema, "/tmp/config.schema.json");
		assert.equal(raw.webSearchEnabled, true);
		assert.equal(raw.service_tier, "flex");
		assert.equal(loadSettings().service_tier, "flex");
	});
});

test("updateConfig refuses to overwrite malformed config", () => {
	withAgentDir((agentDir) => {
		writeConfig(agentDir, "{");
		assert.throws(() => updateConfig({ service_tier: "priority" }), /Cannot update malformed config/);
		assert.equal(readFileSync(configPath(), "utf8"), "{");
	});
});

test("loadSettings migrates the old context-management compaction name", () => {
	withAgentDir((agentDir) => {
		writeConfig(agentDir, {
			compactionMode: "responses-context-management",
		});
		assert.equal(loadSettings().compactionMode, "responses");
	});
});

test("loadSettings accepts Lite with custom patch transport", () => {
	withAgentDir((agentDir) => {
		writeConfig(agentDir, {
			imageModel: "bad-model",
			glyphStyle: "bad-style",
			openaiTransport: "bad-transport",
			requestProfile: {
				responsesMode: "lite",
				reasoningSummary: "concise",
				patchTransport: "custom",
			},
		});
		const settings = loadSettings();
		assert.equal(settings.imageModel, DEFAULT_SETTINGS.imageModel);
		assert.equal(settings.glyphStyle, DEFAULT_SETTINGS.glyphStyle);
		assert.equal(settings.openaiTransport, DEFAULT_SETTINGS.openaiTransport);
		assert.deepEqual(settings.requestProfile, {
			responsesMode: "lite",
			reasoningSummary: "concise",
			patchTransport: "custom",
		});
	});
});
