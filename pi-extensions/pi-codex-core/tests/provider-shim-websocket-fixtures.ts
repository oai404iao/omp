import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "node:test";
import { resetCodexWireState } from "@oai404iao/pi-codex-runtime/internal/codex-wire-identity";
import { closeProviderWebSocketSessions } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/websocket-session";
import { createProviderHarness as sharedProviderHarness } from "./support/openai-codex-test-support.js";

export const createProviderHarness = () => sharedProviderHarness().providers;
export const createProviderHarnessWithEvents = () => sharedProviderHarness({ snapshotTools: true });

export const UUID_V7_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;


const originalPiCodingAgentDir = process.env.PI_CODING_AGENT_DIR;
const settingsRoots: string[] = [];

afterEach(() => {
	resetCodexWireState();
	closeProviderWebSocketSessions();
	if (originalPiCodingAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = originalPiCodingAgentDir;
	for (const root of settingsRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

export function writeSettings(transport: string, value: Record<string, unknown> = {}): void {
	const root = mkdtempSync(join(tmpdir(), "pi-codex-ws-settings-"));
	settingsRoots.push(root);
	const agentDir = join(root, "agent");
	const configDir = join(agentDir, "extensions", "pi-codex");
	mkdirSync(configDir, { recursive: true });
	writeFileSync(join(configDir, "config.json"), JSON.stringify(value));
	writeFileSync(join(configDir, "models.json"), JSON.stringify({ version: 1, models: [
		{ id: "openai/gpt-5.5", responses: { transport } },
		{ id: "openai/gpt-5.6-sol", responses: { transport } },
	] }));
	process.env.PI_CODING_AGENT_DIR = agentDir;
}

export async function emitHandlers(
	harness: ReturnType<typeof createProviderHarnessWithEvents>,
	name: string,
	event: Record<string, unknown>,
	ctx: Record<string, any>,
): Promise<void> {
	for (const handler of harness.handlers[name] ?? []) await handler(event, ctx);
}

export async function assertEventually(
	predicate: () => boolean,
	timeoutMs = 1_000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() >= deadline) assert.fail(`Condition was not met within ${timeoutMs}ms`);
		await new Promise((resolve) => setTimeout(resolve, 1));
	}
}

export function providerEventContext(
	model: Record<string, any>,
	options: {
		sessionId?: string;
		systemPrompt?: string;
		thinkingLevel?: string;
		apiKey?: string;
		headers?: Record<string, string>;
	} = {},
): Record<string, any> {
	return {
		cwd: process.cwd(),
		model,
		signal: undefined,
		thinkingLevel: options.thinkingLevel,
		getSystemPrompt: () => options.systemPrompt ?? "",
		sessionManager: {
			getSessionId: () => options.sessionId ?? "pi-session",
			getBranch: () => [],
		},
		modelRegistry: {
			async getApiKeyAndHeaders() {
				return {
					ok: true,
					apiKey: options.apiKey ?? "pi-resolved-api-key",
					headers: options.headers,
				};
			},
		},
	};
}

export async function runOpenAIProvider(
	provider: any,
	baseUrl: string,
	messages: any[],
	options: Record<string, unknown> = {},
): Promise<any> {
	const stream = provider.streamSimple(
		{
			provider: "openai",
			api: "openai-responses",
			id: "gpt-5.5",
			baseUrl,
			headers: {},
			input: ["text"],
			reasoning: false,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		},
		{ systemPrompt: "", messages, tools: [] },
		{ apiKey: "pi-resolved-api-key", sessionId: "pi-session", ...options },
	);
	return stream.result();
}
