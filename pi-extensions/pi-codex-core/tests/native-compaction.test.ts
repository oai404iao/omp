import assert from "node:assert/strict";
import test from "node:test";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { withCodexSettings } from "../../../tests/codex/support/provider-lifecycle-test-support.js";
import { applyNativeCompactionContext, normalizeNativeCompactionToolPairs, registerNativeCompaction } from "@oai404iao/pi-codex-core/internal/native-compaction";
import { model, assistant, messageEntry, compactionEntry, item, marker } from "./native-compaction-fixtures.js";

for (const projection of ["codemode", "tool_search"]) for (const version of [undefined, 3, 4]) {
	test(`${projection} falls back only without an opaque checkpoint (version=${version})`, async () => {
		await withCodexSettings({}, async cwd => {
			const handlers: Record<string, Function> = {};
			registerNativeCompaction({
				on: (name: string, handler: Function) => { handlers[name] = handler; },
				getActiveTools: () => ["read", projection], getAllTools: () => [], getThinkingLevel: () => "off",
			} as any);
			const branchEntries = version === undefined ? [] : [compactionEntry("responses", [item], {
				version, ...(version === 4 ? { checkpointId: "fixture-checkpoint" } : {}),
			})];
			const before = structuredClone(branchEntries);
			let authCalls = 0;
			const warnings: string[] = [];
			const result = await handlers.session_before_compact({
				branchEntries, preparation: { tokensBefore: 100 }, signal: new AbortController().signal,
			}, {
				cwd, model,
				modelRegistry: { getApiKeyAndHeaders: () => { authCalls++; throw new Error("unexpected native auth"); } },
				ui: { notify: (message: string) => warnings.push(message) },
			});
			assert.equal(authCalls, 0);
			assert.deepEqual(branchEntries, before);
			assert.deepEqual(result, version === undefined ? undefined : { cancel: true });
			if (version === undefined) assert.deepEqual(warnings, []);
			else assert.match(warnings[0], /checkpoint is preserved/);
		});
	});
}

test("native compaction requests replay persisted sections and scope forced prompts to the active run", async () => {
	await withCodexSettings({ webSocketEnabled: false }, async (cwd) => {
		const previousFetch = globalThis.fetch;
		const bodies: any[] = [];
		globalThis.fetch = async (url, init) => {
			assert.equal(String(url), "https://resolved.invalid/v2/responses");
			bodies.push(JSON.parse(String(init?.body)));
			const event = { type: "response.completed", response: { id: "compact", status: "completed", output: [item] } };
			return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { "content-type": "text/event-stream" } });
		};
		try {
			const handlers: Record<string, Function> = {};
			registerNativeCompaction({
				on: (name: string, handler: Function) => { handlers[name] = handler; },
				getActiveTools: () => [], getAllTools: () => [], getThinkingLevel: () => "off",
			} as any);
			const system = { role: "system", content: "PERSISTED_CONTENT", sections: { audit: "PERSISTED_SECTION" }, timestamp: 1 };
			const event = {
				branchEntries: [messageEntry("system", null, system), messageEntry("user", "system", { role: "user", content: "compact", timestamp: 2 })],
				preparation: { firstKeptEntryId: "user", tokensBefore: 100 }, signal: new AbortController().signal,
			};
			const ctx = {
				cwd, model: { ...model, baseUrl: "https://fixture.invalid/v1" }, getSystemPrompt: () => "STALE_BASE",
				modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "fixture", headers: {}, baseUrl: "https://resolved.invalid/v2" }) },
				sessionManager: { getLeafId: () => "user", getSessionId: () => "compaction-transcript" },
				ui: { notify: (message: string) => assert.fail(message) },
			};
			await handlers.session_before_compact(event, ctx);
			const options: Record<string, unknown> = {};
			handlers.before_agent_start({ systemPromptOptions: options });
			options.forceSystemPrompt = "FORCED_BY_LATER_HANDLER";
			await handlers.session_before_compact(event, ctx);
			handlers.agent_settled();
			await handlers.session_before_compact(event, ctx);
			assert.deepEqual(bodies.map((body) => body.input.find((item: any) => item.role === "developer")?.content[0]?.text), [
				getCurrentSystemPrompt([system]), "FORCED_BY_LATER_HANDLER", getCurrentSystemPrompt([system]),
			]);
			assert(bodies.every((body) => !JSON.stringify(body.input.filter((item: any) => item.role !== "developer")).includes("PERSISTED_CONTENT")));
		} finally {
			globalThis.fetch = previousFetch;
		}
	});
});

test("native replay preserves the compaction system checkpoint and request-local deltas exactly once", () => {
	const tool = { name: "read", description: "Read", parameters: { type: "object" } };
	const system = { role: "system", content: "base prompt", sections: { rules: "old rules" }, toolsAdded: [tool], timestamp: 1 };
	const update = { role: "system", content: "request-local note", sections: { rules: "new rules" }, toolsRemoved: [{ name: "read" }],
		toolsAdded: [{ ...tool, name: "lookup" }], timestamp: 7 };
	const compact = { ...compactionEntry("responses", [item]), systemMessage: system };
	const future = { role: "user", content: "future", timestamp: 6 };
	const messages = [system, { role: "compactionSummary", summary: "placeholder", tokensBefore: 100, timestamp: 5 }, future, update] as any;
	const before = structuredClone(messages);
	const result = applyNativeCompactionContext(messages, [compact, messageEntry("future", compact.id, future)], model);
	assert.deepEqual(result.map((message) => message.role), ["system", "assistant", "user"]);
	assert.equal(getCurrentSystemPrompt(result), getCurrentSystemPrompt(messages));
	assert.deepEqual(getCurrentTools(result).map((entry) => entry.name), ["lookup"]);
	assert.equal(getCurrentSystemPrompt(result).split("request-local note").length, 2);
	assert.deepEqual(messages, before);
	assert.deepEqual(applyNativeCompactionContext(result, [compact, messageEntry("future", compact.id, future)], model), result);
});

test("legacy v1 context-management details still replay the installed checkpoint", () => {
	const source = assistant([
		{ type: "text", text: "before compaction" },
		marker,
		{ type: "toolCall", id: "call_1|fc_1", name: "read", arguments: { path: "a.ts" } },
	], 3);
	const messages = [
		{ role: "compactionSummary", summary: "placeholder", tokensBefore: 100, timestamp: 5 },
		source,
		{
			role: "toolResult",
			toolCallId: "call_1|fc_1",
			toolName: "read",
			content: [{ type: "text", text: "result" }],
			isError: false,
			timestamp: 4,
		},
	] as any;
	const entries = [compactionEntry("responses-context-management", [item], {
		sourceEntryId: "source1",
		sourceBlockIndex: 1,
	})] as any;

	const result = applyNativeCompactionContext(messages, entries, model);

	assert.equal(result.length, 3);
	assert.equal((result[0] as any).content[0].thinkingSignature, JSON.stringify(item));
	assert.deepEqual((result[1] as any).content, [
		{ type: "toolCall", id: "call_1|fc_1", name: "read", arguments: { path: "a.ts" } },
	]);
	assert.equal((result[2] as any).role, "toolResult");
});

test("responses details replace old local messages and retain future turns", () => {
	const retainedUser = {
		type: "message",
		role: "user",
		content: [{ type: "input_text", text: "retained user" }],
	};
	const messages = [
		{ role: "compactionSummary", summary: "placeholder", tokensBefore: 100, timestamp: 5 },
		{ role: "user", content: "kept locally but replaced remotely", timestamp: 4 },
		{ role: "user", content: "future prompt", timestamp: 6 },
	] as any;
	const entries = [
		compactionEntry("responses", [retainedUser, item]),
		messageEntry("future1", "compact1", messages[2]),
	] as any;

	const result = applyNativeCompactionContext(messages, entries, model);

	assert.equal(result.length, 2);
	assert.deepEqual(
		(result[0] as any).content.map((block: any) => JSON.parse(block.thinkingSignature)),
		[retainedUser, item],
	);
	assert.equal((result[1] as any).content, "future prompt");
});

test("legacy /responses/compact output is sanitized before replay", () => {
	const retainedUser = {
		type: "message",
		role: "user",
		content: [{ type: "input_text", text: "retained user" }],
	};
	const compactedOutput = [
		retainedUser,
		{ type: "function_call", id: "fc_old", call_id: "call_old", name: "read", arguments: "{}" },
		{ type: "function_call_output", call_id: "call_old", output: "old result" },
		item,
	];
	const messages = [
		{ role: "compactionSummary", summary: "placeholder", tokensBefore: 100, timestamp: 5 },
	] as any;

	const result = applyNativeCompactionContext(
		messages,
		[compactionEntry("responses-compact", compactedOutput)] as any,
		model,
	);

	assert.deepEqual(
		(result[0] as any).content.map((block: any) => JSON.parse(block.thinkingSignature)),
		[retainedUser, item],
	);
});

test("post-compaction entries are retained by entry order even with older timestamps", () => {
	const queued = { role: "user", content: "queued while compacting", timestamp: 4 } as any;
	const messages = [
		{ role: "compactionSummary", summary: "placeholder", tokensBefore: 100, timestamp: 5 },
		{ role: "user", content: "pre-compaction retained UI message", timestamp: 4 },
		queued,
	] as any;
	const entries = [
		compactionEntry("responses", [item]),
		messageEntry("queued1", "compact1", queued),
	] as any;

	const result = applyNativeCompactionContext(messages, entries, model);

	assert.equal(result.length, 2);
	assert.equal((result[1] as any).content, "queued while compacting");
});

test("a newer Pi compaction prevents stale native state from being replayed", () => {
	const messages = [
		{ role: "compactionSummary", summary: "new Pi summary", tokensBefore: 50, timestamp: 8 },
		{ role: "user", content: "recent", timestamp: 9 },
	] as any;
	const entries = [
		{
			...compactionEntry("responses", [item]),
			id: "native1",
		},
		{
			type: "compaction",
			id: "pi2",
			parentId: "native1",
			timestamp: new Date(8).toISOString(),
			summary: "new Pi summary",
			firstKeptEntryId: "recent1",
			tokensBefore: 50,
		},
	] as any;

	assert.equal(applyNativeCompactionContext(messages, entries, model), messages);
});

test("tool-call normalization removes orphan outputs and fills missing outputs atomically", () => {
	const calls = assistant([
		{ type: "toolCall", id: "call_a|fc_a", name: "read", arguments: { path: "a.ts" } },
		{ type: "toolCall", id: "call_b|fc_b", name: "read", arguments: { path: "b.ts" } },
	], 1);
	const resultA = {
		role: "toolResult",
		toolCallId: "call_a|fc_a",
		toolName: "read",
		content: [{ type: "text", text: "a" }],
		isError: false,
		timestamp: 2,
	};
	const orphan = {
		role: "toolResult",
		toolCallId: "call_z|fc_z",
		toolName: "read",
		content: [{ type: "text", text: "z" }],
		isError: false,
		timestamp: 2,
	};

	const result = normalizeNativeCompactionToolPairs([orphan, calls, resultA] as any) as any[];

	assert.deepEqual(result.map((message) => message.role), ["assistant", "toolResult", "toolResult"]);
	assert.equal(result[1].toolCallId, "call_a|fc_a");
	assert.equal(result[1].content[0].text, "a");
	assert.equal(result[2].toolCallId, "call_b|fc_b");
	assert.equal(result[2].content[0].text, "aborted");
	assert.equal(result[2].isError, true);
});
