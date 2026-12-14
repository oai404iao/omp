import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { codexInstallationIdFor } from "../src/codex-installation.js";
import { modelsPath } from "../src/model-catalog/catalog.js";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { SERVICE_TIERS } from "@oai404iao/pi-codex-runtime/internal/service-tier";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pi-codex-"));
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
	const dir = join(agentDir, "extensions", "pi-codex");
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

test("only the new configuration directory is read; installation identity stays in place", () => withAgentDir(agentDir => {
	const old = join(agentDir, "extensions", "pi-codex-minimal-tools");
	mkdirSync(old, { recursive: true });
	writeFileSync(join(old, "config.json"), '{"enabled":false}');
	writeFileSync(join(old, "models.json"), JSON.stringify({ version: 1, models: [{ id: "custom/old" }] }));
	assert.equal(configPath(), join(agentDir, "extensions", "pi-codex", "config.json"));
	assert.equal(modelsPath(), join(agentDir, "extensions", "pi-codex", "models.json"));
	assert.equal(loadSettings().enabled, true);
	assert.equal(loadModelSettings({ provider: "custom", id: "old" }).modelProfile, undefined);
	assert.equal(existsSync(configPath()), false);
	assert.equal(existsSync(modelsPath()), false);
	const id = "cc255592-9d7c-4397-a3a7-b4978a3b38e0";
	const identity = join(agentDir, "pi-codex-minimal-tools");
	mkdirSync(identity);
	writeFileSync(join(identity, "installation_id"), id);
	assert.equal(codexInstallationIdFor(), id);
	assert.equal(existsSync(join(agentDir, "pi-codex", "installation_id")), false);
}));

test("every legacy global is diagnosed without changing model resolution", () => withAgentDir(agentDir => {
	const model = { provider: "openai", api: "openai-responses", id: "gpt-5.6-sol" };
	const original = loadModelSettings(model);
	const legacy = {
		nativeProviderTools: false, openaiTransport: "sse", openaiWebSocketPrewarm: false,
		compactionMode: "pi", requestProfile: { responsesMode: "standard" }, apiKeyMode: false,
		webSearchEnabled: false, applyPatchEnabled: false, additionalModelIds: ["custom/old"],
	};
	writeConfig(agentDir, legacy);
	assert.deepEqual(loadSettings(), DEFAULT_SETTINGS);
	assert.deepEqual(loadModelSettings(model), original);
	assert.equal(loadModelSettings({ provider: "custom", id: "old" }).modelProfile, undefined);
	const warnings = settingsDiagnostics();
	assert.equal(warnings.length, 9);
	for (const key of Object.keys(legacy)) {
		assert.ok(warnings.some(line => line.includes(`"${key}" is a legacy config.json setting and is ignored;`)), key);
	}
}));

test("settingsDiagnostics reports malformed config.json", () => {
	withAgentDir((agentDir) => {
		writeConfig(agentDir, "{");
		const diagnostics = settingsDiagnostics();
		assert.equal(diagnostics.length, 1);
		assert.match(diagnostics[0]!, /extensions[/\\]pi-codex[/\\]config\.json/);
	});
});

test("loadSettings reads package settings and rejects invalid presentation values", () => withAgentDir(agentDir => {
	writeConfig(agentDir, {
		autoEnable: false, webSocketEnabled: false, service_tier: "priority",
		imageOutputDir: "custom-images", imageModel: "gpt-image-1",
	});
	assert.deepEqual(loadSettings(), {
		...DEFAULT_SETTINGS, autoEnable: false, webSocketEnabled: false, service_tier: "priority",
		imageOutputDir: "custom-images", imageModel: "gpt-image-1",
	});
	writeConfig(agentDir, { imageModel: "bad-model", glyphStyle: "bad-style" });
	assert.deepEqual(loadSettings(), DEFAULT_SETTINGS);
}));

test("removed execution paths require migration without unloading checkpoint protection", () => withAgentDir(agentDir => {
	writeConfig(agentDir, { directImageApiFallback: true });
	assert.equal(loadSettings().imageGeneration, false);
	assert.ok(settingsDiagnostics().some(line => line.includes("directImageApiFallback was removed")));
	writeConfig(agentDir, { compactionMode: "responses-compact" });
	assert.equal(loadModelSettings({ provider: "openai", id: "gpt-5.5" }).compactionMode, "pi");
	assert.ok(settingsDiagnostics().some(line => line.includes("responses-compact was removed")));
	assert.match(loadModelSettings({ provider: "openai", id: "gpt-5.5" }).requestBlockedReason ?? "", /responses-compact was removed/);
}));

test("updateConfig preserves existing keys and writes the service tier default", () => {
	withAgentDir((agentDir) => {
		writeConfig(agentDir, {
			$schema: "/tmp/config.schema.json",
			webSearch: true,
		});
		updateConfig({
			service_tier: "flex",
		});
		const raw = JSON.parse(readFileSync(configPath(), "utf8"));
		assert.equal(raw.$schema, "/tmp/config.schema.json");
		assert.equal(raw.webSearch, true);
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
