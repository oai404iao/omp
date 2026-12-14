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
	answers.push("Global Settings", "enabled", "false");
	await run("", ctx);
	assert.equal(existsSync(configPath()), false);
	assert.match(prompts[0], /Config: .*\[not created\]/);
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
	writeFileSync(configPath(), "{");
	answers.push("Global Settings", "enabled", "false", "Save & Apply");
	await run("", ctx);
	assert.match(messages.at(-1)!, /malformed|invalid|JSON/i);
	assert.equal(readFileSync(configPath(), "utf8"), "{");
});

test("declining confirmation keeps the same image directory in the list, input and subsequent confirmation", async () => {
	const { initTheme } = await import("@earendil-works/pi-coding-agent");
	const { editGlobalSettings } = await import("../src/codex-ui/global-settings.js");
	const { withCodexSettings } = await import("../../../tests/codex/support/provider-lifecycle-test-support.js");
	initTheme("dark");
	await withCodexSettings({ imageOutputDir: "images" }, async cwd => {
		const down = Array(6).fill("\x1b[B");
		const keys = [[...down, "\r", "x", "\r", ...down, "\r"], [...down, "\r", "\x1b", ...down, "\r"]];
		const renders: string[][] = [];
		const summaries: string[] = [];
		const ctx = { cwd, mode: "tui", ui: {
			custom(factory: Function) {
				let result: boolean | undefined;
				const view = factory({ requestRender() {} }, { fg: (_: string, text: string) => text }, {}, (v: boolean) => { result = v; });
				const screen = () => view.render(100).join("\n").replace(/\x1b_pi:[^\x07]*\x07/g, "");
				const frames = [screen()];
				for (const key of keys.shift()!) {
					view.handleInput(key);
					frames.push(screen());
				}
				renders.push(frames);
				return result;
			},
			confirm: (_: string, message: string) => summaries.push(JSON.parse(message).imageOutputDir) === 2,
			notify() {},
		} } as unknown as ExtensionCommandContext;
		const { ensureCodexServices } = await import("../src/tool-activation.js");
		await editGlobalSettings(ctx, ensureCodexServices({ on() {} } as unknown as ExtensionAPI));
		assert.deepEqual(summaries, ["ximages", "ximages"]);
		assert.match(renders[1][0], /ximages/);
		assert.match(renders[1][7], /ximages/);
	});
});
