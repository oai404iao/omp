import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type {  Api, Model } from "@earendil-works/pi-ai";
import { applyNativeCompactionContext, NATIVE_COMPACTION_DETAILS_VERSION, registerNativeCompaction } from "@oai404iao/pi-codex-core/internal/native-compaction";
import { model, usage, messageEntry, compactionEntry, item } from "./native-compaction-fixtures.js";

test("responses compaction is requested through Pi's session compaction hook", async () => {
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	const previousFetch = globalThis.fetch;
	const agentDir = mkdtempSync(join(tmpdir(), "pi-native-compaction-"));
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		const configDir = join(agentDir, "extensions", "pi-codex");
		mkdirSync(configDir, { recursive: true });
		writeFileSync(join(configDir, "config.json"), JSON.stringify({
			webSocketEnabled: false,
		}));

		let requestBody: any;
		let requestHeaders: Headers | undefined;
		globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
			requestBody = JSON.parse(String(init?.body));
			requestHeaders = new Headers(init?.headers as HeadersInit);
			const event = {
				type: "response.completed",
				response: {
					id: "resp_compact",
					status: "completed",
					output: [item],
					usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
				},
			};
			return new Response(`data: ${JSON.stringify(event)}\n\n`, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		}) as typeof fetch;

		const handlers: Record<string, Function[]> = {};
		const pi = {
			on(event: string, handler: Function) { (handlers[event] ??= []).push(handler); },
			getActiveTools() { return []; },
			getAllTools() { return []; },
			getThinkingLevel() { return "off"; },
		};
		registerNativeCompaction(pi as any);
		assert.equal(handlers.agent_end, undefined);
		assert.equal(handlers.input, undefined);

		const requestModel = { ...model, baseUrl: "https://example.test/v1" } as Model<Api>;
		const prompt = { role: "user", content: "compact me", timestamp: 1 };
		const branch = [messageEntry("user1", null, prompt)];
		const result = await handlers.session_before_compact?.[0]?.({
			type: "session_before_compact",
			branchEntries: branch,
			preparation: {
				firstKeptEntryId: "user1",
				messagesToSummarize: [],
				turnPrefixMessages: [],
				isSplitTurn: false,
				tokensBefore: 100,
				fileOps: { read: new Set(), modified: new Set() },
				settings: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 },
			},
			signal: new AbortController().signal,
		}, {
			cwd: process.cwd(),
			model: requestModel,
			getSystemPrompt: () => "system",
			modelRegistry: {
				getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "key", headers: {} }),
			},
			sessionManager: {
				getLeafId: () => "user1",
				getSessionId: () => "session-1",
			},
			ui: { notify() {} },
		});

		assert.equal(result.compaction.firstKeptEntryId, null);
		assert.match(result.compaction.summary, /Responses compaction replaced/);
		assert.equal(result.compaction.details.version, NATIVE_COMPACTION_DETAILS_VERSION);
		assert.equal(result.compaction.details.mode, "responses");
		assert.deepEqual(result.compaction.details.output, [
			{ type: "message", role: "user", content: [{ type: "input_text", text: "compact me" }] },
			item,
		]);
		assert.equal(result.compaction.details.sourceEntryId, undefined);
		assert.deepEqual(requestBody.input.at(-1), { type: "compaction_trigger" });
		assert.ok(
			typeof requestBody.prompt_cache_key === "string"
			&& /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestBody.prompt_cache_key),
		);
		assert.equal(requestHeaders?.get("session-id"), requestBody.prompt_cache_key);
		assert.equal(requestHeaders?.get("session_id"), null);
		assert.equal(requestHeaders?.get("x-codex-window-id"), `${requestHeaders?.get("thread-id")}:0`);
		assert.equal(requestHeaders?.get("x-codex-beta-features"), "remote_compaction_v2");
	} finally {
		globalThis.fetch = previousFetch;
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		rmSync(agentDir, { recursive: true, force: true });
	}
});

test("session compaction resolves the active Pi turn id for provider transport", async () => {
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	const agentDir = mkdtempSync(join(tmpdir(), "pi-native-compaction-turn-"));
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		const configDir = join(agentDir, "extensions", "pi-codex");
		mkdirSync(configDir, { recursive: true });
		writeFileSync(join(configDir, "config.json"), JSON.stringify({
			webSocketEnabled: false,
		}));

		const previousFetch = globalThis.fetch;
		globalThis.fetch = (async () => {
			const event = {
				type: "response.completed",
				response: {
					id: "resp_compact",
					status: "completed",
					output: [item],
					usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
				},
			};
			return new Response(`data: ${JSON.stringify(event)}\n\n`, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		}) as typeof fetch;
		try {
			const handlers: Record<string, Function[]> = {};
			const pi = {
				on(event: string, handler: Function) { (handlers[event] ??= []).push(handler); },
				getActiveTools() { return []; },
				getAllTools() { return []; },
				getThinkingLevel() { return "off"; },
			};
			const turnLookups: Array<string | undefined> = [];
			registerNativeCompaction(pi as any, {
				getCurrentTurnId(sessionId) {
					turnLookups.push(sessionId);
					return "turn-active";
				},
			});

			await handlers.session_before_compact?.[0]?.({
				type: "session_before_compact",
				branchEntries: [messageEntry("user1", null, {
					role: "user",
					content: "compact me",
					timestamp: 1,
				})],
				preparation: {
					firstKeptEntryId: "user1",
					messagesToSummarize: [],
					turnPrefixMessages: [],
					isSplitTurn: false,
					tokensBefore: 100,
					fileOps: { read: new Set(), modified: new Set() },
					settings: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 },
				},
				signal: new AbortController().signal,
			}, {
				cwd: process.cwd(),
				model: { ...model, baseUrl: "https://example.test/v1" },
				getSystemPrompt: () => "system",
				modelRegistry: {
					getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "key", headers: {} }),
				},
				sessionManager: {
					getLeafId: () => "user1",
					getSessionId: () => "session-1",
				},
				ui: { notify() {} },
			});

			assert.deepEqual(turnLookups, ["session-1"]);
		} finally {
			globalThis.fetch = previousFetch;
		}
	} finally {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		rmSync(agentDir, { recursive: true, force: true });
	}
});

test("native opaque state is not replayed to unsupported providers", () => {
	const messages = [
		{ role: "compactionSummary", summary: "placeholder", tokensBefore: 100, timestamp: 5 },
	] as any;
	const other = { ...model, provider: "anthropic", id: "claude" } as Model<Api>;

	assert.equal(
		applyNativeCompactionContext(messages, [compactionEntry("responses", [item])] as any, other),
		messages,
	);
});
