import assert from "node:assert/strict";
import test from "node:test";
import core from "@oai404iao/pi-codex-core";
import tools from "@oai404iao/pi-codex-tools";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { ensureCodexServices } from "@oai404iao/pi-codex-runtime";
import { loadSettings, updateConfig } from "@oai404iao/pi-codex-runtime/internal/settings";
import { compositionModel, createCompositionHost, withCompositionDirectory, writeCompositionConfig } from "./support/composition-host.js";

test("one /codex session installs disabled capabilities and applies model and transport changes without losing tier overrides", t =>
	withCompositionDirectory(async directory => {
		writeCompositionConfig(directory, { enabled: false, webSearch: false, applyPatch: false });
		const host = createCompositionHost(directory);
		const { ctx, commands } = host;
		ctx.model = compositionModel("live", "custom");
		tools(host.api());
		core(host.api());
		await host.emit("session_start");
		const settings = () => loadModelSettings(ctx.model, directory, undefined, ctx.sessionManager.getSessionId());
		const run = async (name: string, ...choices: string[]) => {
			const errors: string[] = [];
			ctx.ui = {
				setStatus() {}, setWidget() {}, select: async () => choices.shift(), confirm: async () => true,
				notify: (text: string, level: string) => level === "error" && errors.push(text),
			};
			await commands.get(name).handler("", ctx);
			assert.deepEqual(errors, []);
			assert.deepEqual(choices, []);
		};
		const global = (...choices: string[]) => run("codex", "Global Settings", ...choices, "Save & Apply");
		const model = (...choices: string[]) => run("codex", "Models & Overrides", "custom/live", ...choices, "Save & Apply");
		assert.equal(host.tools.size, 0);
		await global("enabled", "true", "applyPatch", "true", "webSearch", "cached", "service_tier", "flex");
		assert.equal(settings().service_tier, "flex");
		await model("extends", "openai/gpt-5.6-sol");
		assert(host.providers.has("custom"));
		assert(host.active().includes("apply_patch"));
		assert(host.active().includes("web_search"));
		assert.equal(host.tools.get("web_search").exposure, "direct");
		assert.equal(settings().openaiTransport, "auto");
		await run("service_tier", "priority");
		await global("webSocketEnabled", "false", "applyPatch", "false", "webSearch", "off", "service_tier", "auto");
		assert.equal(settings().openaiTransport, "sse");
		assert.equal(settings().openaiWebSocketPrewarm, false);
		assert.equal(loadSettings().service_tier, "auto");
		assert.equal(settings().service_tier, "priority");
		assert(!host.active().includes("apply_patch"));
		assert(!host.active().includes("web_search"));
		await model("enabled", "false");
		assert.equal(settings().providerShimActive, false);
		await model("enabled", "true");
		assert.equal(settings().providerShimActive, true);
		const requests: unknown[] = [];
		t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)).service_tier);
			return new Response('data: {"type":"response.completed","response":{"id":"fixture","status":"completed","output":[]}}\n\n');
		});
		const stream = host.providers.get("custom").streamSimple(ctx.model, { messages: [], tools: [] }, {
			apiKey: "fixture", sessionId: ctx.sessionManager.getSessionId(),
		});
		const result = await stream.result();
		assert.equal(result.stopReason, "stop", result.errorMessage);
		assert.deepEqual(requests, ["priority"]);
		await host.emit("session_shutdown");
		host.dispose();
	}));

test("manual selection survives Pi auto-activating newly registered tools", () =>
	withCompositionDirectory(async directory => {
		writeCompositionConfig(directory, { enabled: false, autoEnable: false });
		const host = createCompositionHost(directory);
		const api = host.api();
		const register = api.registerTool;
		api.registerTool = tool => {
			register(tool);
			api.setActiveTools([...new Set([...host.active(), tool.name])]);
		};
		tools(api);
		core(host.api());
		await host.emit("session_start");
		const initial = host.active();
		for (const enabled of [true, false, true]) {
			updateConfig({ enabled });
			ensureCodexServices(api).notifyConfigChange(host.ctx);
			assert.deepEqual(host.active(), initial);
		}
		assert.equal(host.tools.size, 3);
		await host.emit("session_shutdown");
		host.dispose();
	}));

test("delayed package installation leaves existing foreign definitions and selections intact", () =>
	withCompositionDirectory(async directory => {
		writeCompositionConfig(directory, { enabled: false });
		const host = createCompositionHost(directory);
		const api = host.api();
		tools(api);
		const names = ["web_search", "image_generation", "apply_patch"];
		for (const name of names) host.tools.set(name, { name, description: "foreign", parameters: {} });
		api.setActiveTools(names);
		await host.emit("session_start");
		for (const enabled of [true, false]) {
			updateConfig({ enabled });
			ensureCodexServices(api).notifyConfigChange(host.ctx);
			assert.deepEqual(host.active(), names);
			for (const name of names) assert.equal(host.tools.get(name).description, "foreign");
		}
		await host.emit("session_shutdown");
		host.dispose();
	}));
