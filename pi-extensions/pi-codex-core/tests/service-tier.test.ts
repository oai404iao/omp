import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { installServiceTierLifecycle, sessionServiceTier } from "@oai404iao/pi-codex-runtime/internal/service-tier-state";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { registerServiceTier } from "@oai404iao/pi-codex-core/internal/service-tier";
import { SERVICE_TIERS } from "@oai404iao/pi-codex-runtime/internal/service-tier";
import { configPath, loadSettings, updateConfig } from "@oai404iao/pi-codex-runtime/internal/settings";

function withAgentDir<T>(fn: (agentDir: string) => Promise<T> | T): Promise<T> | T {
	const previous = process.env.PI_CODING_AGENT_DIR;
	const root = mkdtempSync(join(tmpdir(), "pi-codex-service-tier-"));
	const agentDir = join(root, "agent");
	mkdirSync(agentDir, { recursive: true });
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const cleanup = () => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(root, { recursive: true, force: true });
	};
	try {
		const result = fn(agentDir);
		if (result instanceof Promise) return result.finally(cleanup);
		cleanup();
		return result;
	} catch (error) {
		cleanup();
		throw error;
	}
}

for (const defaultValue of [undefined, null, "priority"] as const) test(`/service_tier keeps config default ${defaultValue} unchanged`, async () => withAgentDir(async () => {
	if (defaultValue !== undefined) updateConfig({ service_tier: defaultValue });
	const original = existsSync(configPath()) ? readFileSync(configPath(), "utf8") : undefined;
	const sessionManager = SessionManager.inMemory();
	const commands: Record<string, any> = {};
	const handlers: Record<string, Function[]> = {};
	const notifications: Array<{ message: string; level: string }> = [];
	const statuses: Array<string | undefined> = [];
	const pi = {
		appendEntry: (type: string, data: unknown) => sessionManager.appendCustomEntry(type, data),
		registerCommand(name: string, command: any) {
			commands[name] = command;
		},
		on(event: string, handler: Function) {
			(handlers[event] ??= []).push(handler);
		},
	};
	installServiceTierLifecycle(pi as any);
	registerServiceTier(pi as any);
	let choice: string | undefined;
	let current: string = defaultValue ?? "unset";
	const ctx = {
		sessionManager,
		cwd: process.cwd(),
		model: { provider: "openai", id: "gpt-5.6-sol" },
		ui: {
			async select(title: string, options: string[]) {
				assert.match(title, new RegExp(`config default: ${defaultValue ?? "unset"}`));
				assert.equal(options[0], `${current} (current)`);
				assert.deepEqual(options.slice(1), [...SERVICE_TIERS, "unset"].filter(tier => tier !== current));
				return choice;
			},
			notify(message: string, level: string) {
				notifications.push({ message, level });
			},
			setStatus(_key: string, value: string | undefined) {
				statuses.push(value);
			},
		},
	};
	for (const handler of handlers.session_start ?? []) await handler({}, ctx);

	const command = commands.service_tier;
	const sessionId = sessionManager.getSessionId();
	assert.equal(commands.fast, undefined);
	assert.equal(command.getArgumentCompletions, undefined);
	for (const tier of SERVICE_TIERS) {
		choice = tier;
		await command.handler("", ctx);
		current = tier;
		assert.equal(sessionServiceTier(sessionId, null), tier);
		assert.equal(statuses.at(-1), tier);
		assert.equal(loadModelSettings(ctx.model, ctx.cwd, undefined, sessionId).service_tier, tier);
	}

	choice = "unset";
	await command.handler("", ctx);
	current = "unset";
	assert.equal(sessionServiceTier(sessionId, "priority"), null);
	assert.equal(statuses.at(-1), undefined);

	const count = sessionManager.getEntries().length;
	assert.match(notifications.at(-1)?.message ?? "", /Codex service tier: unset/);
	const reports = notifications.length;
	choice = undefined;
	await command.handler("", ctx);
	await command.handler("priority", ctx);
	assert.equal(sessionManager.getEntries().length, count);
	assert.equal(notifications.length, reports);
	assert.equal(sessionServiceTier(sessionId, "priority"), null);
	assert.equal(loadSettings().service_tier, defaultValue ?? null);
	assert.equal(existsSync(configPath()) ? readFileSync(configPath(), "utf8") : undefined, original);
	assert.deepEqual(sessionManager.buildSessionContext().messages, []);
	for (const handler of handlers.session_shutdown ?? []) await handler({}, ctx);
	assert.equal(sessionServiceTier(sessionId, "flex"), "flex");
}));
