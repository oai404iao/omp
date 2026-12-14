import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { ensureCodexCommand } from "../src/codex-command.js";
import { modelsPath } from "../src/model-catalog/catalog.js";
import { configPath } from "../src/settings.js";

test("/codex previews and confirms only edited settings and model overrides", async t => {
	const dir = mkdtempSync(join(tmpdir(), "codex-command-"));
	const previous = { ...process.env };
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(() => {
		process.env = previous;
		rmSync(dir, { recursive: true, force: true });
	});
	let run!: Parameters<ExtensionAPI["registerCommand"]>[1]["handler"];
	const pi = {
		on() {},
		registerCommand(name: string, command: { handler: typeof run }) {
			assert.equal(name, "codex");
			run = command.handler;
		},
	} as unknown as ExtensionAPI;
	ensureCodexCommand(pi);
	const messages: string[] = [];
	const prompts: string[] = [];
	const answers: string[] = [];
	const confirmations: string[] = [];
	const ctx = {
		cwd: dir,
		model: { provider: "openai", id: "gpt-5.5", api: "openai-responses" },
		ui: {
			notify(message: string) { messages.push(message); },
			async select(title: string, options: string[]) {
				prompts.push(title);
				const answer = answers.shift();
				assert.ok(answer === undefined || options.includes(answer), `Unexpected option ${answer} in ${title}`);
				return answer;
			},
			async input() { return "custom/foo"; },
			async confirm(_title: string, message: string) { confirmations.push(message); return true; },
		},
	} as unknown as ExtensionCommandContext;
	await run("doctor", ctx);
	assert.ok(messages[0].includes(`${configPath()} (not found — using built-in defaults`));
	assert.ok(messages[0].includes(`${modelsPath()} (not found — using bundled catalog`));
	await run("status", ctx);
	assert.equal(messages[0], messages[1]);
	assert.match(messages[0], /Model Profile & Transport.*Tools & Capabilities.*Compaction & Tier.*Config Files.*Warnings & Diagnostics/s);
	assert.doesNotMatch(messages[0], /\{/);
	answers.push("Global Settings", "enabled", "false");
	await run("", ctx);
	assert.equal(existsSync(configPath()), false);
	assert.match(prompts[0], /config\.json \[not created\].*models\.json \[not created\]/);
	assert.match(prompts[0], /Transport:.*\nTools:/);
	assert.match(prompts.at(-2)!, /unsaved changes \(1\)/);
	answers.push("Global Settings", "webSearch", "cached", "webSocketEnabled", "false", "Save & Apply");
	await run("", ctx);
	const patch = { webSearch: { mode: "cached" }, webSocketEnabled: false };
	assert.deepEqual(JSON.parse(confirmations[0]), patch);
	assert.deepEqual(JSON.parse(readFileSync(configPath(), "utf8")), patch);
	assert.equal(statSync(configPath()).mode & 0o777, 0o600);
	answers.push("Models & Overrides", "+ Add custom model override (provider/model)", "extends", "openai/gpt-5.5", "Save & Apply");
	await run("", ctx);
	const entry = { id: "custom/foo", extends: "openai/gpt-5.5" };
	assert.ok(confirmations[1].includes(JSON.stringify(entry, null, 2)));
	assert.deepEqual(JSON.parse(readFileSync(modelsPath(), "utf8")), { version: 1, models: [entry] });
	assert.equal(statSync(modelsPath()).mode & 0o777, 0o600);
	answers.push("Advanced Config (RO)");
	await run("", ctx);
	assert.match(messages.at(-1)!, /endpoint_config.*read-only here/);
	assert.ok(messages.at(-1)!.includes("custom/foo"));
	assert.match(messages.at(-1)!, /Endpoint Rules.*Active Model Deep Profile.*User Model Overrides.*Read-Only Notice/s);
	assert.doesNotMatch(messages.at(-1)!, /chezmoi|\{/i);
	writeFileSync(configPath(), "{");
	answers.push("Global Settings", "enabled", "false", "Save & Apply");
	await run("", ctx);
	assert.match(messages.at(-1)!, /malformed|invalid|JSON/i);
	assert.equal(readFileSync(configPath(), "utf8"), "{");
});

test("declining confirmation keeps the same image directory in the list, input and subsequent confirmation", async () => {
	const { editGlobalSettings } = await import("../src/codex-ui/global-settings.js");
	const { withCodexSettings } = await import("../../../tests/codex/support/provider-lifecycle-test-support.js");
	await withCodexSettings({ imageOutputDir: "images" }, async cwd => {
		const move = Array(7).fill(down);
		const { ctx, broker, frames, confirmations } = await tuiSession(cwd, [
			[...move, enter, "x", save, enter, save], [...move, enter, esc, save],
		], 2);
		await editGlobalSettings(ctx, broker);
		assert.deepEqual(confirmations.map(text => JSON.parse(text).imageOutputDir), ["ximages", "ximages"]);
		assert.match(frames[1][0], /ximages/);
		assert.match(frames[1][8], /ximages/);
		assert.match(frames[0][7].replace(/\s+/g, " "), /nearest .*\.git or \.pi.*cwd.*\(config: imageOutputDir\)/);
	});
});

const down = "\x1b[B";
const up = "\x1b[A";
const esc = "\x1b";
const save = "\x13";
const enter = "\r";

async function tuiSession(cwd: string, scripts: string[][], acceptOn = 0, width = 92, model = { provider: "openai", id: "gpt-5.5" }) {
	const { initTheme } = await import("@earendil-works/pi-coding-agent");
	const { ensureCodexServices } = await import("../src/tool-activation.js");
	initTheme("dark");
	const frames: string[][] = [];
	const confirmations: string[] = [];
	const ctx = {
		cwd, mode: "tui", model: { ...model, api: "openai-responses" },
		ui: {
			custom(factory: Function) {
				const results: unknown[] = [];
				const view = factory({ requestRender() {} }, { fg: (_: string, text: string) => text }, {}, (result: unknown) => results.push(result));
				const render = () => view.render(width).join("\n").replace(/\x1b_pi:[^\x07]*\x07/g, "").replace(/\x1b\[[0-9;]*m/g, "");
				const page = [render()];
				for (const key of scripts.shift()!) {
					assert.equal(results.length, 0);
					view.handleInput(key);
					page.push(render());
				}
				assert.equal(results.length, 1);
				frames.push(page);
				return results[0];
			},
			confirm(title: string, message: string) {
				assert.equal(title, "Save & Apply");
				confirmations.push(message);
				return confirmations.length === acceptOn;
			},
			notify() {},
		},
	} as unknown as ExtensionCommandContext;
	return { ctx, frames, confirmations, broker: ensureCodexServices({ on() {} } as unknown as ExtensionAPI) };
}

test("global settings describe the selection, quick-save and guard discard", async () => {
	const { editGlobalSettings } = await import("../src/codex-ui/global-settings.js");
	const { withCodexSettings } = await import("../../../tests/codex/support/provider-lifecycle-test-support.js");
	await withCodexSettings({}, async cwd => {
		const { ctx, broker, frames, confirmations } = await tuiSession(cwd, [[down, enter, esc, save], [up, esc, esc]]);
		await editGlobalSettings(ctx, broker);
		assert.match(frames[0][0], /Codex extension.*\(config: enabled\)/s);
		assert.match(frames[0][1], /Auto-activate tools.*\(config:\s+autoEnable\)/s);
		assert.match(frames[0][2], /\* unsaved changes \(1\)/);
		assert.match(frames[0][3], /press Esc again to discard/);
		assert.deepEqual(confirmations.map(text => JSON.parse(text)), [{ autoEnable: false }]);
		assert.match(frames[1][1], /Defer patch rendering.*1 pending \(Ctrl\+S\)/s);
		assert.match(frames[1][2], /press Esc again to discard/);
		assert.deepEqual(JSON.parse(readFileSync(configPath(), "utf8")), {});
	});
});

test("model search prioritizes active then user entries and clears before exit", async () => {
	const { editModelOverrides } = await import("../src/codex-ui/model-overrides.js");
	const { withCodexSettings } = await import("../../../tests/codex/support/provider-lifecycle-test-support.js");
	const models = [{ id: "custom/astra", extends: "openai/gpt-5.5" }, { id: "openai/gpt-6.2-sol", enabled: false }];
	await withCodexSettings({ models }, async cwd => {
		const { ctx, broker, frames } = await tuiSession(cwd, [[down, down, ..."astra", esc, esc]]);
		await editModelOverrides(ctx, broker);
		const [page] = frames;
		assert.match(page[0], /\+ Add custom.*\n  openai\/gpt-5\.5 \[active\].*\n  custom\/astra +user +on +extends openai\/gpt-5\.5.*\n  openai\/gpt-6\.2-sol +bundled\+user +off +extends openai\/gpt-6-astra.*\n  \S+ +bundled +on/);
		const rows = page[0].split("\n").slice(6, 15);
		for (const row of rows) assert.match(row, / (?:bundled\+user|bundled|user) +(on|off) +(extends \S+|standalone) *$/);
		assert.match(page[2], /Selected: custom\/astra · source: user · enabled: on · extends: openai\/gpt-5\.5/);
		assert.match(page[2], /Effective: Responses .* · transport: .* · compaction:/);
		assert.match(page[7], /→ custom\/astra.*filtered from/s);
		assert.doesNotMatch(page[7], /Add custom/);
		assert.equal(page[8], page[0]);
	});
});

test("model editor quick-saves the minimal preview with private permissions", async () => {
	const { editModelOverrides } = await import("../src/codex-ui/model-overrides.js");
	const { withCodexSettings } = await import("../../../tests/codex/support/provider-lifecycle-test-support.js");
	await withCodexSettings({}, async cwd => {
		const { ctx, broker, frames, confirmations } = await tuiSession(cwd, [[down, enter], [enter], [up, enter], [save]], 1);
		await editModelOverrides(ctx, broker);
		const patch = { id: "openai/gpt-5.5", enabled: false };
		assert.match(frames[3][0], /\* unsaved changes \(1\).*Model enabled.*Inherit profile \(extends\).*Minimal models.json write preview:.*"enabled": false/s);
		assert.equal(confirmations[0], `${patch.id}\n${JSON.stringify(patch, null, 2)}`);
		assert.deepEqual(JSON.parse(readFileSync(modelsPath(), "utf8")), { version: 1, models: [patch] });
		assert.equal(statSync(modelsPath()).mode & 0o777, 0o600);
	});
});

test("Ctrl+S on an unchanged model stays in the editor without creating a catalog", async () => {
	const { editModelOverrides } = await import("../src/codex-ui/model-overrides.js");
	const { withCodexSettings } = await import("../../../tests/codex/support/provider-lifecycle-test-support.js");
	await withCodexSettings({}, async cwd => {
		const { ctx, broker, frames, confirmations } = await tuiSession(cwd, [[down, enter], [save, esc]], 1);
		await editModelOverrides(ctx, broker);
		assert.match(frames[1][1], /No unsaved changes\./);
		assert.deepEqual(confirmations, []);
		assert.equal(existsSync(modelsPath()), false);
	});
});

test("a slash cannot reorder the model or parent picker", async () => {
	const { editModelOverrides } = await import("../src/codex-ui/model-overrides.js");
	const { withCodexSettings } = await import("../../../tests/codex/support/provider-lifecycle-test-support.js");
	await withCodexSettings({ models: [{ id: "custom/child" }] }, async cwd => {
		const { ctx, broker, frames } = await tuiSession(cwd, [
			["/", esc, down, down, enter], [down, enter], ["/", esc, esc], [esc],
		]);
		await editModelOverrides(ctx, broker);
		assert.match(frames[0][1], /→ \+ Add custom/);
		assert.match(frames[2][1], /→ \(none\)/);
		for (const page of [frames[0], frames[2]]) {
			assert.doesNotMatch(page[1], /filtered from/);
			assert.equal(page[2], page[0]);
		}
	});
});

test("long active IDs keep their marker and full details at 72 and 92 columns", async () => {
	const { editModelOverrides } = await import("../src/codex-ui/model-overrides.js");
	const { withCodexSettings } = await import("../../../tests/codex/support/provider-lifecycle-test-support.js");
	await withCodexSettings({}, async cwd => {
		for (const width of [72, 92]) {
			const model = { provider: "openai-codex", id: "codex-auto-review" };
			const { ctx, broker, frames } = await tuiSession(cwd, [[down, esc]], 0, width, model);
			await editModelOverrides(ctx, broker);
			assert.match(frames[0][1], /→ openai-codex\/.* \[active\] +bundled/);
			assert.match(frames[0][1], /Selected: openai-codex\/codex-auto-review/);
		}
	});
});

test("diagnostics separate global switches from disabled model implementations", async () => {
	const { doctorReport } = await import("../src/codex-ui/diagnostics.js");
	const { withCodexSettings } = await import("../../../tests/codex/support/provider-lifecycle-test-support.js");
	await withCodexSettings({ models: [{ id: "openai/gpt-5.5", enabled: false }] }, async cwd => {
		const { ctx, broker } = await tuiSession(cwd, []);
		const report = doctorReport({} as ExtensionAPI, broker, ctx);
		assert.match(report, /Global switches: .*applyPatch=on · webSearch=live · imageGeneration=on/);
		assert.match(report, /Active implementations: webSearch=off · imageGeneration=off/);
	});
});
