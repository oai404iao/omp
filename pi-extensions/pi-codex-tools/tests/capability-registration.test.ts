import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI, ToolDefinition, ToolLoadout } from "@earendil-works/pi-coding-agent";
import { parseAudio } from "@oai404iao/pi-codex-runtime/internal/providers/responses/audio";
import { getCodexBroker } from "@oai404iao/pi-codex-runtime/internal/broker";
import codexTools from "../src/index.js";
import { registerReadAudio } from "../src/read-audio.js";
import { createApplyPatchToolDefinition } from "../src/tools/apply-patch.js";
import { createWebSearchToolDefinition, standaloneWebSearch } from "../src/tools/web-search.js";
import { eventContext, responsesModel, withCodexSettings } from "../../../tests/codex/support/provider-lifecycle-test-support.js";

function fixture() {
	const hooks = new EventEmitter();
	const tools = new Map<string, any>();
	let active: string[] = [];
	const pi = {
		events: { emit() {}, on: () => () => {} },
		on: hooks.on.bind(hooks),
		registerTool(tool: { name: string }) { tools.set(tool.name, tool); },
		registerCommand() {},
		registerMessageRenderer() {},
		getActiveTools: () => active,
		setActiveTools(names: string[]) { active = names; },
		getAllTools: () => [...tools.values()].map(tool => ({ ...tool, sourceInfo: { source: "extension", path: "/fixture/tools.ts" } })),
	} as unknown as ExtensionAPI;
	return { pi, tools, hooks };
}

test("read_audio ignores unresolved catalog URLs and follows model switches without requesting credentials", () =>
	withCodexSettings({ endpoint_config: [{ provider: responsesModel.provider, baseUrl: responsesModel.baseUrl, transport: [] }] }, async cwd => {
		const { pi, tools, hooks } = fixture();
		registerReadAudio(pi);
		getCodexBroker(pi).engine = {
			customTools: true, hostedWebSearch: true, supports: () => true,
			async prepareAudio(_ctx, _use, clips) {
				await parseAudio(clips[0]);
				return { kind: "omp.audio", v: 1, clips };
			},
		};
		const astra = { ...responsesModel, id: "gpt-6.3-astra" };
		const workspace = join(cwd, "workspace");
		mkdirSync(workspace);
		const ctx = { ...eventContext(astra), cwd: workspace, model: astra, isProjectTrusted: () => false,
			modelRegistry: { getApiKeyAndHeaders: () => assert.fail("unexpected credential lookup") } };
		const emit = async (name: string) => {
			for (const hook of hooks.listeners(name)) await hook({}, ctx);
		};
		await emit("session_start");
		assert.deepEqual(pi.getActiveTools(), ["read_audio"]);
		const tool = tools.get("read_audio");
		assert.equal(tool.exposure, "model-only");
		const attachments = join(cwd, "Herdr", "attachments");
		mkdirSync(attachments, { recursive: true });
		const path = join(attachments, "voice.wav");
		const execute = () => tool.execute("audio", { path }, undefined, undefined, ctx);
		assert.match((await execute()).content[0].text, /ENOENT/);
		const wav = Buffer.from("524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000", "hex");
		writeFileSync(path, wav);
		assert.equal((await execute()).details.clips[0].data, wav.toString("base64"));
		ctx.model = responsesModel;
		await emit("model_select");
		assert.deepEqual(pi.getActiveTools(), []);
		ctx.model = astra;
		await emit("model_select");
		assert.deepEqual(pi.getActiveTools(), ["read_audio"]);
		await emit("session_shutdown");
	}));

test("custom patch requires actual matching engine capability, not coreEnabled", () =>
	withCodexSettings({}, async cwd => {
		const f = fixture();
		codexTools(f.pi);
		const ctx = { ...eventContext(), cwd };
		const tool = f.tools.get("apply_patch");
		const args = { input: "*** Begin Patch\n*** Add File: custom.txt\n+ok\n*** End Patch\n" };
		const broker = getCodexBroker(f.pi);
		broker.coreEnabled = true;
		const noEngine = await tool.execute("id", args, undefined, undefined, ctx);
		assert.equal(noEngine.isError, true);
		assert.match(noEngine.content[0].text, /compatible Responses engine/);
		broker.engine = { customTools: true, hostedWebSearch: true, supports: () => false };
		const unsupported = await tool.execute("id", args, undefined, undefined, ctx);
		assert.equal(unsupported.isError, true);
		assert.match(unsupported.content[0].text, /compatible Responses engine/);
		broker.engine = { customTools: true, hostedWebSearch: true, supports: () => true };
		const result = await tool.execute("id", args, undefined, undefined, ctx);
		assert.equal(result.structuredContent.files[0].path, "custom.txt");
		assert.equal(broker.ownedTools.get("apply_patch")?.protocol?.inputProperty, "input");
		assert.equal(broker.ownedTools.get("apply_patch")?.protocol?.customTool.type, "custom");
	}));

test("explicit function patch executes independently without a Responses engine", () =>
	withCodexSettings({}, async cwd => {
		writeFileSync(join(cwd, "extensions/pi-codex/models.json"), JSON.stringify({
			version: 1,
			models: [{ id: "fixture/plain", enabled: true, tools: { applyPatch: "function" } }],
		}));
		const f = fixture();
		codexTools(f.pi);
		const ctx = { ...eventContext({ ...responsesModel, provider: "fixture", id: "plain", api: "openai-completions" } as never), cwd };
		const result = await f.tools.get("apply_patch").execute("id", {
			input: "*** Begin Patch\n*** Add File: independent.txt\n+ok\n*** End Patch\n",
		}, undefined, undefined, ctx);
		assert.equal(result.structuredContent.files[0].path, "independent.txt");
		assert.equal(getCodexBroker(f.pi).engine, undefined);
	}));

test("global web gate blocks explicit standalone and tool execution before authentication", () =>
	withCodexSettings({ webSearch: false }, async cwd => {
		let authenticated = false;
		const ctx = {
			...eventContext({ ...responsesModel, id: "gpt-5.6-sol" }), cwd, thinkingLevel: undefined,
			modelRegistry: { async getApiKeyAndHeaders() { authenticated = true; throw new Error("must not authenticate"); } },
		};
		await assert.rejects(standaloneWebSearch({ search_query: [{ q: "fixture" }] }, ctx), /disabled by global settings/);
		const failure = await createWebSearchToolDefinition().execute("id", {}, undefined, undefined, ctx);
		assert.equal(failure.isError, true);
		assert.match(failure.content[0]?.text ?? "", /disabled by global settings/);
		assert.equal(authenticated, false);
	}));

test("patch loadout hides read/edit/write declarations while preserving active/callable tools and source history", () => {
	const tool = createApplyPatchToolDefinition({ deferRendering: true });
	const prepare = tool.prepareLoadout as NonNullable<ToolDefinition["prepareLoadout"]>;
	for (const names of [
		["read", "edit", "write", "apply_patch", "custom_edit"],
		["write", "read", "apply_patch"],
		["read", "apply_patch", "custom_edit"],
		["read", "bash", "apply_patch"],
	]) {
		const declared = Object.freeze(names.map(name => Object.freeze({ name })));
		const loadout = { declared, callable: declared, registered: declared } as unknown as ToolLoadout;
		assert.deepEqual(prepare(loadout), { hiddenDeclarations: names.filter(name => ["read", "edit", "write"].includes(name)) });
		assert.deepEqual(loadout.declared.map(tool => tool.name), names);
		assert.equal(loadout.callable, declared);
		assert.equal(loadout.registered, declared);
	}
	assert.equal(prepare({ declared: [{ name: "read" }, { name: "edit" }, { name: "write" }] } as unknown as ToolLoadout), undefined);
});
