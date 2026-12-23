import { convertToLlm, SessionManager } from "@earendil-works/pi-coding-agent";
import { createAudioMessage } from "../src/audio.js";
import { registerNativeCompaction } from "../src/native-compaction.js";
import { readJsonRequest, startWebSocketServer, successEvents } from "./support/websocket-test-support.js";
import { closeProviderWebSocketSessions } from "../src/providers/openai-codex/websocket-session.js";
import { item } from "./native-compaction-fixtures.js";
import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProviderHarness } from "./support/openai-codex-test-support.js";

const previous = process.env.PI_CODING_AGENT_DIR;
const dir = mkdtempSync(join(tmpdir(), "codex-audio-"));
process.env.PI_CODING_AGENT_DIR = dir;
const config = join(dir, "extensions/pi-codex");
mkdirSync(config, { recursive: true });
const model = { provider: "openai", api: "openai-responses", id: "gpt-6.3-astra", baseUrl: "https://api.openai.com/v1", input: ["text"], headers: {} };
const clip = { type: "audio" as const, mimeType: "audio/wav" as const, data: Buffer.from("524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000100", "hex").toString("base64") };
const wire = { type: "input_audio", audio_url: `data:audio/wav;base64,${clip.data}` };
const question = { type: "text", text: "when?" };
const wireQuestion = { type: "input_text", text: question.text };
const user = { role: "user", content: [clip, question, clip], timestamp: 1 };
const tool = { role: "toolResult", toolName: "read_audio", toolCallId: "a|ctc_1", isError: false, content: [{ type: "text", text: "Audio attachment (audio/wav)" }], details: { kind: "omp.audio", v: 1, clips: [clip] }, timestamp: 2 };
const requests: any[] = [];
function send(messages: unknown[], onPayload?: (body: any) => void, target = model) {
	return createProviderHarness().providers.openai.streamSimple(target, { messages }, {
		apiKey: "fixture", transport: "sse", onPayload,
		fetch: async (_url: string, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			return new Response(JSON.stringify({ error: { message: "Account suspended", code: "account_disabled" } }), { status: 400 });
		},
	}).result();
}

beforeEach(() => {
	requests.length = 0;
	writeFileSync(join(config, "config.json"), "{}");
	writeFileSync(join(config, "models.json"), JSON.stringify({ version: 1, models: [] }));
});

after(() => {
	rmSync(dir, { recursive: true, force: true });
	if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = previous;
});

test("historical read_audio preserves provider errors and onPayload changes", async () => {
	const followUp = { role: "user", content: "again", timestamp: 3 };
	const plain = await send([followUp]);
	const replay = await send([tool, followUp]);
	assert.match(plain.errorMessage, /Account suspended/);
	assert.equal(replay.errorMessage, plain.errorMessage);
	assert.deepEqual(requests[1].input.at(-2).output, [wire]);
	await send([user], body => { body.previous_response_id = "resp_hook"; });
	assert.equal(requests[2].previous_response_id, "resp_hook");
	assert.deepEqual(requests[2].input.at(-1).content, [wire, { type: "input_text", text: "when?" }, wire]);
});

test("models without audio keep the read_audio text", async () => {
	await send([tool], undefined, { ...model, id: "gpt-5.5" });
	assert.equal(requests[0].input.at(-1).output, tool.content[0].text);
});

test("only successful read_audio results replay direct audio or attachments", async () => {
	const image = { type: "image", mimeType: "image/png", data: "AQ==" };
	const direct = { ...tool, content: [question, clip] };
	await send([direct, { ...direct, toolName: "other" }, { ...direct, isError: true, content: [clip, question, image] }],
		undefined, { ...model, input: ["text", "image"] });
	assert.deepEqual(requests[0].input.slice(-3).map((entry: any) => entry.output), [
		[wireQuestion, wire], question.text, [wireQuestion, { type: "input_image", detail: "auto", image_url: "data:image/png;base64,AQ==" }],
	]);
});

test("attachment replay preserves unmarked text and ignores malformed envelopes", async () => {
	const attached = { ...user, content: [question], ompAudio: tool.details };
	await send([attached, { ...tool, content: [question] }]);
	assert.deepEqual(requests[0].input.at(-2).content, [wireQuestion, wire]);
	assert.deepEqual(requests[0].input.at(-1).output, [wireQuestion, wire]);
	for (const details of [{ ...tool.details, v: 2 }, ...[[], {}, [null], [{ ...clip, data: "" }]].map(clips => ({ ...tool.details, clips }))]) {
		await send([{ ...attached, ompAudio: details }, { ...tool, details, content: [question] }]);
		assert.deepEqual(requests.at(-1).input.at(-2).content, [wireQuestion]);
		assert.equal(requests.at(-1).input.at(-1).output, question.text);
	}
});

test("attachment replay keeps valid clips in order and matches placeholders before filtering", async () => {
	const mixed = { ...tool.details, clips: [clip, null, { ...clip, mimeType: "audio/flac" }, { ...clip, data: " " }] };
	const pair = { ...tool.details, clips: [clip, { ...clip, mimeType: "" }] };
	await send([
		{ ...user, content: [question, { type: "text", text: "Audio attachments: 4" }], ompAudio: mixed },
		{ ...user, content: [{ type: "text", text: "Audio attachments: 1" }], ompAudio: pair },
		{ ...tool, details: pair },
	]);
	const input = requests[0].input;
	assert.deepEqual(input.at(-3).content, [wireQuestion, wire,
		{ type: "input_audio", audio_url: `data:audio/flac;base64,${clip.data}` },
		{ type: "input_audio", audio_url: "data:audio/wav;base64, " },
	]);
	assert.deepEqual(input.at(-2).content, [{ type: "input_text", text: "Audio attachments: 1" }, wire]);
	assert.deepEqual(input.at(-1).output, [{ type: "input_text", text: tool.content[0].text }, wire]);
});

test("user attachments survive JSONL and native compaction replay", async t => {
	const target = { ...model, id: "gpt-5.5", input: ["text", "audio"] };
	writeFileSync(join(config, "models.json"), JSON.stringify({ version: 1, models: [
		{ id: "openai/gpt-5.5", compaction: "responses", responses: { transport: "sse" } },
	] }));
	const handlers: Record<string, Function> = {};
	registerNativeCompaction({ on(name: string, fn: Function) { handlers[name] = fn; }, getThinkingLevel: () => "off" } as any);
	const manager = SessionManager.create(dir, dir);
	const root = manager.appendMessage({ role: "user", content: "root", timestamp: 1 });
	let aborted = false;
	const ctx: any = { model: target, cwd: dir, sessionManager: manager, abort: () => { aborted = true; }, ui: { notify() {} },
		getSystemPrompt: () => "", modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "fixture" }) } };
	const { customType, content, display, details } = await createAudioMessage(ctx, [clip], question.text);
	manager.appendCustomMessageEntry(customType, content, display, details);
	ctx.sessionManager = SessionManager.open(manager.getSessionFile()!);
	const event = { messages: ctx.sessionManager.buildSessionContext().messages };
	const projection = handlers.context(event, ctx);
	assert.equal(event.messages.at(-1).role, "custom");
	await send(convertToLlm(projection.messages), undefined, target);
	assert.deepEqual(requests.at(-1).input.at(-1).content, [wireQuestion, wire]);
	const compact = () => handlers.session_before_compact({ branchEntries: ctx.sessionManager.getBranch(), preparation: { tokensBefore: 100 }, signal: new AbortController().signal }, ctx);
	const bodies: any[] = [];
	const fetch = t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
		bodies.push(JSON.parse(String(init.body)));
		return new Response(`data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: [item] } })}\n\n`);
	});
	const { compaction } = await compact();
	assert.deepEqual(bodies[0].input.at(-2).content, [wireQuestion, wire]);
	assert.deepEqual(compaction.details.output.at(-2).content, [wireQuestion, wire]);
	ctx.sessionManager.appendCompaction(compaction.summary, null, 100, compaction.details, true);
	const replay = handlers.context({ messages: ctx.sessionManager.buildSessionContext().messages }, ctx);
	await send(convertToLlm(replay.messages), undefined, target);
	assert.equal(JSON.stringify(requests.at(-1)).split(clip.data).length, 2);
	ctx.model = { ...target, input: ["text"] };
	const downgraded = handlers.context({ messages: ctx.sessionManager.buildSessionContext().messages }, ctx);
	await send(convertToLlm(downgraded.messages), undefined, ctx.model);
	assert.deepEqual(requests.at(-1).input.at(-2).content, [wireQuestion, { type: "input_text", text: "(audio omitted: model does not support audio)" }]);
	assert.deepEqual(requests.at(-1).input.at(-1), item);
	ctx.model = target;
	ctx.sessionManager.branch(root);
	assert.equal(handlers.context({ messages: ctx.sessionManager.buildSessionContext().messages }, ctx), undefined);
	ctx.sessionManager.appendMessage(tool);
	fetch.mock.mockImplementation(async (_url: string, init: RequestInit) => {
		bodies.push(JSON.parse(String(init.body)));
		return new Response("bad request", { status: 400 });
	});
	assert.equal(await compact(), undefined);
	assert.deepEqual(bodies.at(-1).input.at(-2).output, [wire]);
	assert.equal(aborted, false);
});

test("WS delta omits old audio, early 1009 falls back to the full SSE body", async t => {
	const bodies: any[] = [];
	const server = await startWebSocketServer([() => successEvents("resp_one", "first"), () => [{ $close: 1009 }]], (req, res) => {
		void readJsonRequest(req, res).then(body => {
			bodies.push(body);
			for (const event of successEvents("resp_two", "second")) res.write(`data: ${JSON.stringify(event)}\n\n`);
			res.end();
		});
	});
	t.after(async () => { closeProviderWebSocketSessions(); await server.close(); });
	writeFileSync(join(config, "models.json"), JSON.stringify({ version: 1, models: [{ id: "openai/gpt-6.3-astra", responses: { transport: "auto" } }] }));
	const provider = createProviderHarness().providers.openai;
	const run = (messages: unknown[]) => provider.streamSimple({ ...model, baseUrl: server.url, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }, { messages }, { apiKey: "fixture", sessionId: "audio-ws" }).result();
	const first = await run([user]);
	const last = await run([user, first, { role: "user", content: "again", timestamp: 3 }]);
	assert.equal(last.content[0]?.text, "second");
	assert.equal(server.requests[1].previous_response_id, "resp_one");
	assert.ok(!JSON.stringify(server.requests[1]).includes(clip.data));
	assert.equal(bodies[0].previous_response_id, undefined);
	assert.deepEqual(bodies[0].input[0].content[0], wire);
});
