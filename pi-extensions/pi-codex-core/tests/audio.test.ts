import { isRetryableAssistantError } from "@earendil-works/pi-ai/compat";
import { convertToLlm, SessionManager } from "@earendil-works/pi-coding-agent";
import { createAudioMessage, prepareAudio, registerNativeCompaction } from "../src/native-compaction.js";
import { readJsonRequest, startWebSocketServer, successEvents } from "./support/websocket-test-support.js";
import { closeProviderWebSocketSessions } from "../src/providers/openai-codex/websocket-session.js";
import { item } from "./native-compaction-fixtures.js";
import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProviderHarness } from "./support/openai-codex-test-support.js";
import { parseAudio } from "@oai404iao/pi-codex-runtime/internal/providers/responses/audio";

const previous = process.env.PI_CODING_AGENT_DIR;
const dir = mkdtempSync(join(tmpdir(), "codex-audio-"));
process.env.PI_CODING_AGENT_DIR = dir;
const config = join(dir, "extensions/pi-codex");
mkdirSync(config, { recursive: true });
const model = { provider: "openai", api: "openai-responses", id: "gpt-6.3-astra", baseUrl: "https://api.openai.com/v1", input: ["text"], headers: {} };
const clip = { type: "audio" as const, mimeType: "audio/wav" as const, data: Buffer.from("524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000100", "hex").toString("base64") };
const wire = { type: "input_audio", audio_url: `data:audio/wav;base64,${clip.data}` };
const question = { type: "text", text: "when?" };
const user = { role: "user", content: [clip, question, clip], timestamp: 1 };
const tool = { role: "toolResult", toolName: "read_audio", toolCallId: "a|ctc_1", isError: false, content: [question, clip], timestamp: 2 };
const requests: any[] = [];
function send(messages: unknown[], onPayload?: (body: any) => void, target = model) {
	return createProviderHarness().providers.openai.streamSimple(target, { messages }, {
		apiKey: "fixture", transport: "sse", onPayload,
		fetch: async (_url: string, init: RequestInit) => {
			requests.push(JSON.parse(String(init.body)));
			return new Response(JSON.stringify({ error: { message: clip.data, code: "invalid_audio", param: "input[0].content[0]" } }), { status: 400 });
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

test("authenticated SSE preserves order, rejects tampering and redacts server echoes", async () => {
	const result = await send([user]);
	assert.match(result.errorMessage, /HTTP 400: invalid_audio at input\[0\]/);
	assert.ok(!JSON.stringify(result).includes(clip.data));
	assert.deepEqual(requests[0].input.at(-1).content, [wire, { type: "input_text", text: "when?" }, wire]);
	await send([user], body => { body.input.at(-1).content.pop(); });
	await send([user], body => { body.model = "different"; });
	await send([user], body => { body.input.at(-1).content[0].audio_url = "https://example.invalid/audio"; });
	await send([user], body => { body.input.at(-1).role = "developer"; });
	await send([], body => { body.input.push({ role: "user", content: [wire] }); });
	await send([{ ...user, content: [{ ...clip, data: clip.data + "!" }] }]);
	assert.equal(requests.length, 1);
	assert.equal((await parseAudio(clip)).seconds, 1 / 8000);
	await assert.rejects(parseAudio({ ...clip, mimeType: "audio/ogg" }), /Invalid/);
});

test("repeated historical clips count separately against the full decoded limit", async () => {
	const bytes = Buffer.alloc(1024 ** 2 + 44);
	Buffer.from(clip.data, "base64").copy(bytes);
	bytes.writeUInt32LE(bytes.length - 8, 4);
	bytes.writeUInt32LE(bytes.length - 44, 40);
	const recording = { ...clip, data: bytes.toString("base64") };
	const result = await send([{ ...user, content: Array(64).fill(recording) }, user]);
	assert.match(result.errorMessage, /audio_too_large/);
	assert.equal(requests.length, 0);
	bytes.writeUInt32LE(400, 24);
	bytes.writeUInt32LE(800, 28);
	await assert.rejects(parseAudio({ ...clip, data: bytes.toString("base64") }), /audio_too_large/);
});

test("user and tool audio share model support across gateways", async () => {
	writeFileSync(join(config, "models.json"), JSON.stringify({ version: 1, models: [
		{ id: "openai/child", extends: "openai/gpt-6.3-astra" },
	] }));
	await send([tool], undefined, { ...model, id: "child" });
	await send([user], undefined, { ...model, id: "child" });
	assert.equal(requests.length, 0);
	await send([user, tool], undefined, { ...model, id: "child", input: ["text", "audio"] });
	assert.deepEqual(requests.pop().input.at(-2).content[0], wire);
	await send([tool], undefined, { ...model, baseUrl: "https://example.invalid/v1" });
	await send([tool], body => { body.input.at(-1).call_id = "other"; });
	assert.equal(requests.length, 1);
	assert.deepEqual(requests.at(-1).input.at(-1), { type: "custom_tool_call_output", call_id: "a", output: [{ type: "input_text", text: "when?" }, wire] });
});

test("Pi JSONL, context abort, native compaction and branch projection use active snapshots only", async t => {
	writeFileSync(join(config, "models.json"), JSON.stringify({ version: 1, models: [
		{ id: "openai/gpt-6.3-astra", compaction: "responses" },
	] }));
	const handlers: Record<string, Function> = {};
	registerNativeCompaction({ on(name: string, fn: Function) { handlers[name] = fn; }, getThinkingLevel: () => "off" } as any);
	const manager = SessionManager.create(dir, dir);
	const root = manager.appendMessage({ role: "user", content: "root", timestamp: 1 });
	let aborted = false;
	const ctx: any = { model, cwd: dir, sessionManager: manager, abort: () => { aborted = true; }, ui: { notify() {} },
		getSystemPrompt: () => "", modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "fixture" }) } };
	const { customType, content, display, details } = await createAudioMessage(ctx, [clip]);
	await assert.rejects(prepareAudio(ctx, "user", [clip, { ...clip, data: "bad" }]), /Invalid/);
	manager.appendCustomMessageEntry(customType, content, display, details);
	ctx.sessionManager = SessionManager.open(manager.getSessionFile()!);
	const event = { messages: ctx.sessionManager.buildSessionContext().messages };
	const projection = handlers.context(event, ctx);
	assert.equal(event.messages.at(-1).role, "custom");
	await send(convertToLlm(projection.messages));
	assert.deepEqual(requests.at(-1).input.at(-1).content, [wire]);
	assert.deepEqual(handlers.context(event, { ...ctx, model: { ...model, id: "gpt-5.5" } }), { messages: [] });
	assert.equal(aborted, true);
	const compact = () => handlers.session_before_compact({ branchEntries: ctx.sessionManager.getBranch(), preparation: { tokensBefore: 100 }, signal: new AbortController().signal }, ctx);
	const bodies: any[] = [];
	t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
		bodies.push(JSON.parse(String(init.body)));
		return new Response(`data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: [item] } })}\n\n`);
	});
	const { compaction } = await compact();
	assert.deepEqual(bodies[0].input.at(-2).content, [wire]);
	assert.deepEqual(compaction.details.output.at(-2).content, [wire]);
	ctx.sessionManager.appendCompaction(compaction.summary, null, 100, compaction.details, true);
	const replay = handlers.context({ messages: ctx.sessionManager.buildSessionContext().messages }, ctx);
	await send(convertToLlm(replay.messages));
	assert.equal(JSON.stringify(requests.at(-1)).split(clip.data).length, 2);
	ctx.sessionManager.branch(root);
	assert.equal(handlers.context({ messages: ctx.sessionManager.buildSessionContext().messages }, ctx), undefined);
	ctx.sessionManager.appendCustomMessageEntry("omp.audio.v1", [{ type: "text", text: "recording" }], true, { ...details, v: 2 });
	assert.deepEqual(await compact(), { cancel: true });
	assert.equal(bodies.length, 1);
});

test("WS delta omits old audio, early 1009 falls back to the validated full SSE body", async t => {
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

test("unprofiled providers cannot add audio in a final payload hook", async () => {
	const result = await send([], body => { body.input.push({ role: "user", content: [wire] }); }, { ...model, id: "unprofiled" });
	assert.equal(requests.length, 0);
	assert.match(result.errorMessage, /Audio request changed/);
	assert.ok(!JSON.stringify(result).includes(clip.data));
});

test("third-party read_audio results pass through without claiming their details", async () => {
	const foreign = { ...tool, toolCallId: "foreign", content: [question], details: { kind: "other" } };
	await send([foreign]);
	assert.equal(requests[0]?.input.at(-1).output, question.text);
});

test("fallback rejects non-object payload replacements before fetch", async () => {
	const target = { ...model, id: "unprofiled" };
	const input = [{ role: "user", content: [wire] }];
	await send([], () => input, target);
	await send([], () => JSON.stringify({ input }), target);
	assert.equal(requests.length, 0);
});

test("a versioned read_audio snapshot missing kind cannot degrade to text", async () => {
	const result = await send([{ ...tool, content: [question], details: { v: 1, clips: [clip] } }]);
	assert.equal(requests.length, 0);
	assert.match(result.errorMessage, /Invalid audio/);
});

test("audio error locations cannot masquerade as HTTP status, but early read errors remain retryable", async () => {
	const bad = await send([...Array(429).fill({ role: "user", content: "text" }), { ...user, content: [{ ...clip, data: "bad" }] }]);
	assert.equal(isRetryableAssistantError(bad), false);
	const event = { type: "error", error: { code: "stream_read_error", type: "upstream_error", message: clip.data } };
	const transient = await createProviderHarness().providers.openai.streamSimple(model, { messages: [user] }, {
		apiKey: "fixture", transport: "sse", fetch: async () => new Response(`data: ${JSON.stringify(event)}\n\n`),
	}).result();
	assert.equal(isRetryableAssistantError(transient), true);
	assert.ok(!JSON.stringify(transient).includes(clip.data));
});
