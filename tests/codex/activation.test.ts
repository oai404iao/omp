import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import core from "@oai404iao/pi-codex-core";
import tools from "@oai404iao/pi-codex-tools";
import { hasConfiguredModelsLoaded } from "@oai404iao/pi-codex-runtime/internal/activation";
import { DEFAULT_SETTINGS } from "@oai404iao/pi-codex-runtime/internal/settings";
import { createEventBus } from "@earendil-works/pi-coding-agent";

function fakePi() {
	const handlers: Record<string, Function[]> = {};
	const tools: any[] = [];
	const providers: Array<{ name: string; value: any }> = [];
	let activeTools = ["read", "bash"];
	return {
		events: createEventBus(),
		activeTools,
		handlers,
		providers,
		tools,
		registerCommand() {},
		registerProvider(providerOrName: string | { id: string }, value?: any) {
			if (typeof providerOrName === "string") providers.push({ name: providerOrName, value });
			else providers.push({ name: providerOrName.id, value: providerOrName });
		},
		registerMessageRenderer() {},
		registerTool(tool: any) {
			const index = tools.findIndex(existing => existing.name === tool.name);
			if (index < 0) tools.push(tool);
			else tools[index] = tool;
		},
		getAllTools() { return tools.map(tool => ({ ...tool,
			sourceInfo: { path: "/fixture/extension.ts", source: "fixture", scope: "temporary", origin: "top-level" } })); },
		on(event: string, handler: Function) { (handlers[event] ??= []).push(handler); },
		getActiveTools() { return activeTools; },
		setActiveTools(next: string[]) { activeTools = next; this.activeTools = next; },
	};
}

async function emit(pi: ReturnType<typeof fakePi>, event: string, ctx: any, eventPayload: Record<string, unknown> = {}): Promise<void> {
	const context = { sessionManager: { getSessionId: () => "activation-test" }, ...ctx };
	for (const handler of pi.handlers[event] ?? []) await handler(eventPayload, context);
}

function writeConfig(agentDir: string, config: Record<string, unknown>): void {
	const configDir = join(agentDir, "extensions", "pi-codex");
	mkdirSync(configDir, { recursive: true });
	writeFileSync(join(configDir, "config.json"), JSON.stringify(config));
}

function writeModels(agentDir: string, models: unknown[]): void {
	const configDir = join(agentDir, "extensions", "pi-codex");
	mkdirSync(configDir, { recursive: true });
	writeFileSync(join(configDir, "models.json"), JSON.stringify({ version: 1, models }));
}

async function withAgentDir(fn: (agentDir: string) => Promise<void>): Promise<void> {
	const previous = process.env.PI_CODING_AGENT_DIR;
	const agentDir = mkdtempSync(join(tmpdir(), "pi-codex-activation-"));
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		await fn(agentDir);
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(agentDir, { recursive: true, force: true });
	}
}

test("hasConfiguredModelsLoaded detects exact catalog profiles", () => {
	assert.equal(hasConfiguredModelsLoaded({
		model: { provider: "anthropic", id: "claude" },
		modelRegistry: { getAll: () => [] },
	}, DEFAULT_SETTINGS), false);
	assert.equal(hasConfiguredModelsLoaded({
		model: { provider: "openai-codex", id: "gpt-5.5" },
		modelRegistry: { getAll: () => [] },
	}, DEFAULT_SETTINGS), true);
	assert.equal(hasConfiguredModelsLoaded({
		modelRegistry: { getAll: () => [{ provider: "openai", id: "gpt-5.6-sol" }] },
	}, DEFAULT_SETTINGS), true);
	assert.equal(hasConfiguredModelsLoaded({
		modelRegistry: {
			find: (provider: string, id: string) =>
				provider === "openai" && id === "gpt-5.2" ? { provider, id } : undefined,
		},
	}, DEFAULT_SETTINGS), true);
});

test("extension registers tool renderers before session_start for resumed transcripts", async () => withAgentDir(async () => {
	const pi = fakePi();
	core(pi as any);
	tools(pi as any);
	assert.deepEqual(pi.tools.map((tool) => tool.name).sort(), ["apply_patch", "image_generation", "web_search"].sort());
	const applyPatch = pi.tools.find((tool) => tool.name === "apply_patch");
	assert.equal(typeof applyPatch?.renderCall, "function");
	assert.equal(typeof applyPatch?.renderResult, "function");
	const resumedCall = applyPatch.renderCall({
		input: "*** Begin Patch\n*** Add File: resumed.txt\n+restored\n*** End Patch",
	}, {
		fg(_color: string, text: string) { return text; },
		bg(_color: string, text: string) { return text; },
		bold(text: string) { return text; },
	}, {
		state: {},
		lastComponent: undefined,
		cwd: process.cwd(),
		executionStarted: true,
		argsComplete: true,
		expanded: false,
		isError: false,
		durationMs: undefined,
		outputPad: 1,
		invalidate() {},
	}).render(120).join("\n");
	assert.match(resumedCall, /apply_patch applying/);
	assert.doesNotMatch(resumedCall, /\*\*\* Begin Patch/);

	await emit(pi, "session_start", {
		cwd: process.cwd(),
		model: { provider: "anthropic", id: "claude", input: ["text"] },
		modelRegistry: { getAll: () => [{ provider: "anthropic", id: "claude" }] },
	});
	assert.equal(pi.tools.length, 3);
	assert.deepEqual(pi.activeTools, ["read", "bash"]);

	await emit(pi, "model_select", {
		cwd: process.cwd(),
		model: { provider: "openai-codex", api: "openai-codex-responses", id: "gpt-5.5", input: ["text", "image"] },
		modelRegistry: { getAll: () => [{ provider: "openai-codex", id: "gpt-5.5" }] },
	});
	assert.equal(pi.tools.length, 3);
	assert.ok(pi.activeTools.includes("read"));
	assert.ok(pi.activeTools.includes("bash"));
	assert.equal(pi.activeTools.includes("apply_patch"), true);
	assert.equal(pi.activeTools.includes("web_search"), true);
	assert.equal(pi.activeTools.includes("image_generation"), true);
}));

test("provider shim remains registered when native hosted tools are disabled", async () => withAgentDir(async (agentDir) => {
	writeConfig(agentDir, { webSearch: false, imageGeneration: false });
	const pi = fakePi();
	core(pi as any);
	tools(pi as any);
	assert.deepEqual(pi.providers.map((provider) => provider.name), ["openai-codex", "openai"]);
}));

test("user model profiles register a provider-preserving Responses shim", async () => withAgentDir(async (agentDir) => {
	writeModels(agentDir, [{
		id: "custom/my-codex-model",
		extends: "openai/gpt-5.5",
		responses: {
			transport: "sse",
		},
	}]);
	const pi = fakePi();
	core(pi as any);
	tools(pi as any);
	assert.equal(pi.providers.some((provider) => provider.name === "custom"), false);
	await emit(pi, "model_select", {
		cwd: process.cwd(),
		model: {
			provider: "custom",
			api: "openai-responses",
			id: "my-codex-model",
			input: ["text"],
		},
		modelRegistry: {
			getAll: () => [{
				provider: "custom",
				api: "openai-responses",
				id: "my-codex-model",
				input: ["text"],
			}],
		},
	});
	const custom = pi.providers.find((provider) => provider.name === "custom");
	assert.ok(custom);
	assert.equal(custom.value.api, "openai-responses");
	assert.equal(typeof custom.value.streamSimple, "function");
	assert.equal("baseUrl" in custom.value, false);
	assert.equal("apiKey" in custom.value, false);
	assert.equal("models" in custom.value, false);
}));

test("active non-OpenAI models remove package tools even when OpenAI models exist in registry", async () => withAgentDir(async () => {
	const pi = fakePi();
	pi.setActiveTools(["read", "apply_patch", "image_generation", "web_search"]);
	core(pi as any);
	tools(pi as any);

	await emit(pi, "model_select", {
		cwd: process.cwd(),
		model: { provider: "claude-bridge", id: "claude-opus-4-7", input: ["text", "image"] },
		modelRegistry: { getAll: () => [{ provider: "openai-codex", id: "gpt-5.5", input: ["text", "image"] }] },
	});

	assert.deepEqual(pi.activeTools, ["read"]);
}));

test("apply_patch follows model profiles without changing selected edit/write tools", async () => withAgentDir(async () => {
	const pi = fakePi();
	pi.setActiveTools(["read", "edit", "write"]);
	core(pi as any);
	tools(pi as any);

	await emit(pi, "model_select", {
		cwd: process.cwd(),
		model: { provider: "openai", api: "openai-responses", id: "gpt-5.5", input: ["text"] },
		modelRegistry: { getAll: () => [{ provider: "openai", id: "gpt-5.5", input: ["text"] }] },
	});
	assert.deepEqual(pi.activeTools, ["read", "edit", "write", "apply_patch", "web_search"]);

	await emit(pi, "model_select", {
		cwd: process.cwd(),
		model: { provider: "openai", id: "gpt-4.1", input: ["text"] },
		modelRegistry: { getAll: () => [{ provider: "openai", id: "gpt-4.1", input: ["text"] }] },
	});
	assert.deepEqual(pi.activeTools, ["read", "edit", "write"]);

	await emit(pi, "model_select", {
		cwd: process.cwd(),
		model: { provider: "anthropic", id: "claude", input: ["text"] },
		modelRegistry: { getAll: () => [{ provider: "anthropic", id: "claude", input: ["text"] }] },
	});
	assert.deepEqual(pi.activeTools, ["read", "edit", "write"]);
}));

test("before_provider_request applies the global mode to hosted web_search", async () => withAgentDir(async (agentDir) => {
	writeConfig(agentDir, { webSearch: { mode: "cached" } });
	const pi = fakePi();
	core(pi as any);
	tools(pi as any);
	const handler = pi.handlers.before_provider_request?.[0];
	assert.ok(handler);

	const payload = { tools: [{ type: "function", name: "web_search", parameters: {} }] };
	const rewritten = handler({ payload }, {
		cwd: process.cwd(),
		model: { provider: "openai-codex", id: "gpt-5.5", input: ["text"] },
		modelRegistry: { getAll: () => [] },
	});
	assert.deepEqual(rewritten.tools, [{
		type: "web_search",
		external_web_access: false,
		search_content_types: ["text", "image"],
	}]);

	const rewrittenOpenAi = handler({ payload }, {
		cwd: process.cwd(),
		model: { provider: "openai", id: "gpt-5.5", input: ["text"] },
		modelRegistry: { getAll: () => [] },
	});
	assert.deepEqual(rewrittenOpenAi.tools, [{
		type: "web_search",
		external_web_access: false,
		search_content_types: ["text", "image"],
	}]);

	const notGpt5 = handler({ payload }, {
		cwd: process.cwd(),
		model: { provider: "openai", id: "gpt-4.1", input: ["text"] },
		modelRegistry: { getAll: () => [] },
	});
	assert.equal(notGpt5, undefined);
}));

test("an exact model profile enables apply_patch and web_search for an exact custom model id", async () => withAgentDir(async (agentDir) => {
	writeModels(agentDir, [{ id: "openai/deepseek-v4-flash", responses: { providerShim: true },
		tools: { applyPatch: "function", webSearch: { implementation: "hosted" } } }]);
	const pi = fakePi();
	pi.setActiveTools(["read", "edit", "write"]);
	core(pi as any);
	tools(pi as any);

	const ctx = {
		cwd: process.cwd(),
		model: { provider: "openai", api: "openai-responses", id: "deepseek-v4-flash", input: ["text"] },
		modelRegistry: { getAll: () => [{ provider: "openai", id: "deepseek-v4-flash", input: ["text"] }] },
	};
	await emit(pi, "model_select", ctx);
	assert.deepEqual(pi.activeTools, ["read", "edit", "write", "apply_patch", "web_search"]);

	const handler = pi.handlers.before_provider_request?.[0];
	assert.ok(handler);
	const rewritten = handler({
		payload: { tools: [{ type: "function", name: "web_search", parameters: {} }] },
	}, ctx);
	assert.deepEqual(rewritten.tools, [{
		type: "web_search",
		external_web_access: true,
	}]);
}));

test("model profiles can activate apply_patch for a non-OpenAI custom provider", async () => withAgentDir(async (agentDir) => {
	writeModels(agentDir, [{ id: "custom/deepseek-v4-flash", tools: { applyPatch: "function" } }]);
	const pi = fakePi();
	pi.setActiveTools(["read", "edit", "write"]);
	core(pi as any);
	tools(pi as any);

	await emit(pi, "model_select", {
		cwd: process.cwd(),
		model: { provider: "custom", id: "deepseek-v4-flash", input: ["text"] },
		modelRegistry: { getAll: () => [{ provider: "custom", id: "deepseek-v4-flash", input: ["text"] }] },
	});
	assert.deepEqual(pi.activeTools, ["read", "edit", "write", "apply_patch"]);
}));

test("before_provider_request preserves function placeholders when hosted tools are disabled by profile", async () => withAgentDir(async (agentDir) => {
	writeModels(agentDir, [{ id: "openai-codex/gpt-5.5", tools: { webSearch: false } }]);
	const pi = fakePi();
	core(pi as any);
	tools(pi as any);
	const handler = pi.handlers.before_provider_request?.[0];
	assert.ok(handler);

	const payload = { tools: [{ type: "function", name: "web_search", parameters: {} }] };
	const rewritten = handler({ payload }, {
		cwd: process.cwd(),
		model: { provider: "openai-codex", id: "gpt-5.5", input: ["text"] },
		modelRegistry: { getAll: () => [] },
	});
	assert.equal(rewritten, undefined);
}));
