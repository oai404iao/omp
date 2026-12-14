import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import type {  Socket } from "node:net";
import { WebSocketMessageTooLargeError, streamWebSocketRequest } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/websocket-events";
import { timeoutFromOption } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/timeouts";
import { buildWebSocketHeaders } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/headers";
import { closeProviderWebSocketSessions } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/websocket-session";
import { resolveResponsesWebSocketUrl } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/urls";
import { startWebSocketServer, successEvents } from "./support/websocket-test-support.js";
import { createProviderHarness, UUID_V7_PATTERN, writeSettings, runOpenAIProvider } from "./provider-shim-websocket-fixtures.js";

test("OpenAI WebSocket URL and headers use the normal Responses endpoint and Pi auth", () => {
	assert.equal(
		resolveResponsesWebSocketUrl("https://api.openai.com/v1", "openai"),
		"wss://api.openai.com/v1/responses",
	);
	const headers = buildWebSocketHeaders(
		{ "x-model": "model", "x-remove": "inherited" },
		{ "x-pi-auth": "resolved", "x-remove": null },
		undefined,
		"pi-key",
		"pi-session",
	);
	assert.equal(headers.get("authorization"), "Bearer pi-key");
	assert.equal(headers.get("x-pi-auth"), "resolved");
	assert.equal(headers.get("x-remove"), null);
	assert.equal(headers.get("chatgpt-account-id"), null);
	assert.equal(headers.get("openai-beta"), "responses_websockets=2026-02-06");
	const sessionId = headers.get("session-id");
	const threadId = headers.get("thread-id");
	assert.ok(sessionId && UUID_V7_PATTERN.test(sessionId));
	assert.ok(threadId && UUID_V7_PATTERN.test(threadId));
	assert.equal(threadId, sessionId);
	assert.equal(headers.get("x-client-request-id"), threadId);
	assert.equal(headers.get("x-codex-window-id"), `${headers.get("thread-id")}:0`);
});

test("cacheRetention none uses full input on fresh sockets but preserves session identity", async () => {
	writeSettings("websocket-cached");
	const server = await startWebSocketServer([
		() => successEvents("resp_first", "first"),
		() => successEvents("resp_second", "second"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const first = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }], { cacheRetention: "none" });
		const second = await runOpenAIProvider(provider, server.url, [
			{ role: "user", content: "hello" }, first, { role: "user", content: "again" },
		], { cacheRetention: "none" });
		assert.equal(second.stopReason, "stop");
		assert.equal(server.connections, 2);
		assert.equal(server.requests[0]?.prompt_cache_key, undefined);
		assert.equal(server.requests[1]?.prompt_cache_key, undefined);
		assert.equal(server.requests[1]?.previous_response_id, undefined);
		assert.equal(server.requests[1]?.input.length, 3);
		assert.ok(server.handshakes[0]?.headers["session-id"]);
		assert.equal(server.handshakes[1]?.headers["session-id"], server.handshakes[0]?.headers["session-id"]);
		assert.equal(server.handshakes[1]?.headers["thread-id"], server.handshakes[0]?.headers["thread-id"]);
	} finally {
		await server.close();
	}
});

test("WebSocket caller connect timeout bounds a stalled loopback handshake", { timeout: 3000 }, async () => {
	writeSettings("websocket");
	const server = createServer();
	const sockets = new Set<Socket>();
	server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
	server.on("upgrade", () => {});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		const address = server.address() as { port: number };
		const result = await runOpenAIProvider(createProviderHarness().openai, `http://127.0.0.1:${address.port}/v1`, [
			{ role: "user", content: "hello" },
		], { websocketConnectTimeoutMs: 25, maxRetries: 0, env: { NO_PROXY: "*" } });
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage, /connection timed out after 25ms/);
	} finally {
		for (const socket of sockets) socket.destroy();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("WebSocket idle timeout honors timeoutMs after a successful upgrade", { timeout: 3000 }, async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => [{ type: "response.created", response: { id: "resp_stalled" } }],
	]);
	try {
		const result = await runOpenAIProvider(createProviderHarness().openai, server.url, [
			{ role: "user", content: "hello" },
		], { timeoutMs: 25, maxRetries: 0 });
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage, /idle timeout after 25ms/);
		assert.equal(server.requests.length, 1);
	} finally {
		await server.close();
	}
});

test("joining a shared stalled handshake has an independent deadline and abort", { timeout: 3000 }, async () => {
	writeSettings("websocket");
	const ownerAbort = new AbortController();
	const joinerAbort = new AbortController();
	const server = createServer();
	const sockets = new Set<Socket>();
	let upgraded!: () => void;
	const upgrading = new Promise<void>((resolve) => { upgraded = resolve; });
	let handshakes = 0;
	server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
	server.on("upgrade", () => { handshakes++; upgraded(); });
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const provider = createProviderHarness().openai;
	const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
	const options = { maxRetries: 0, env: { NO_PROXY: "*" }, websocketConnectTimeoutMs: 0 };
	const messages = [{ role: "user", content: "hello" }];
	const owner = runOpenAIProvider(provider, url, messages, { ...options, signal: ownerAbort.signal });
	try {
		await upgrading;
		const timedOut = await runOpenAIProvider(provider, url, messages, { ...options, websocketConnectTimeoutMs: 25 });
		assert.match(timedOut.errorMessage, /connection timed out after 25ms/);
		const joiner = runOpenAIProvider(provider, url, messages, { ...options, signal: joinerAbort.signal });
		await new Promise<void>((resolve) => setImmediate(resolve));
		joinerAbort.abort();
		assert.equal((await joiner).stopReason, "aborted");
		assert.equal(handshakes, 1);
		assert.equal(ownerAbort.signal.aborted, false);
		closeProviderWebSocketSessions("pi-session");
		assert.equal((await owner).stopReason, "error");
	} finally {
		ownerAbort.abort();
		await owner;
		for (const socket of sockets) socket.destroy();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

function mockWebSocket(send: (payload: string, callback?: (error?: Error) => void) => void) {
	const listeners = new Map<string, (event: unknown) => void>();
	const socket = {
		readyState: 1, send, close() {},
		addEventListener(name: string, listener: (event: unknown) => void) { listeners.set(name, listener); },
		removeEventListener(name: string) { listeners.delete(name); },
	};
	return { socket, listeners };
}

test("zero disables WS idle timer; invalid timeouts fail before I/O", async (t) => {
	assert.equal(timeoutFromOption(undefined, 15000, "timeout"), 15000);
	assert.equal(timeoutFromOption(0, 15000, "timeout"), 0);
	for (const invalid of [-1, Number.NaN, Infinity]) {
		assert.throws(() => timeoutFromOption(invalid, 15000, "timeout"), /Invalid timeout/);
	}
	const { socket, listeners } = mockWebSocket((_payload, callback) => callback?.());
	const timer = t.mock.method(globalThis, "setTimeout");
	const iterator = streamWebSocketRequest(socket, "{}", undefined, 0, 42)[Symbol.asyncIterator]();
	const next = iterator.next();
	listeners.get("message")?.({ data: JSON.stringify({ type: "response.completed", response: { status: "completed" } }) });
	assert.equal((await next).value.type, "response.completed");
	await iterator.return?.();
	assert.deepEqual(timer.mock.calls.map(call => call.arguments[1]), [42]);
	assert.equal(listeners.size, 0);
});

test("provider NO_PROXY overrides a supplied WS proxy without touching ambient settings", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([() => successEvents("resp_direct", "direct")]);
	try {
		const result = await runOpenAIProvider(createProviderHarness().openai, server.url, [
			{ role: "user", content: "hello" },
		], { env: { HTTP_PROXY: "http://127.0.0.1:1", NO_PROXY: "*" }, maxRetries: 0 });
		assert.equal(result.stopReason, "stop");
		assert.equal(server.connections, 1);
	} finally {
		await server.close();
	}
});

test("WebSocket write without a callback is bounded by the send deadline", async () => {
	const { socket, listeners } = mockWebSocket(() => {});
	await assert.rejects(
		streamWebSocketRequest(socket, "{}", undefined, 0, 5)[Symbol.asyncIterator]().next(),
		/OpenAI Responses WebSocket send timed out after 5ms/,
	);
	assert.equal(listeners.size, 0);
});

test("WebSocket peer 1009 still wins when the write callback fails first", async () => {
	const { socket, listeners } = mockWebSocket((_payload, callback) => callback?.(new Error("write EPIPE")));
	const result = streamWebSocketRequest(socket, "{}", undefined, 0)[Symbol.asyncIterator]().next();
	await new Promise<void>(resolve => setImmediate(resolve));
	listeners.get("close")?.({ code: 1009 });
	await assert.rejects(result, error => error instanceof WebSocketMessageTooLargeError && error.beforeResponseText);
	assert.equal(listeners.size, 0);
});

test("WebSocket peer 1009 still wins when a transport error follows a successful write", async () => {
	const { socket, listeners } = mockWebSocket((_payload, callback) => callback?.());
	const result = streamWebSocketRequest(socket, "{}", undefined)[Symbol.asyncIterator]().next();
	listeners.get("error")?.(new Error("connection reset"));
	await new Promise<void>(resolve => setImmediate(resolve));
	listeners.get("close")?.({ code: 1009 });
	await assert.rejects(result, error => error instanceof WebSocketMessageTooLargeError && error.beforeResponseText);
	assert.equal(listeners.size, 0);
});

test("WebSocket local receive-size errors are not treated as a rejected request", async () => {
	const { socket, listeners } = mockWebSocket((_payload, callback) => callback?.());
	const result = streamWebSocketRequest(socket, "{}", undefined)[Symbol.asyncIterator]().next();
	listeners.get("error")?.(Object.assign(new Error("Max payload size exceeded"), { code: "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH" }));
	listeners.get("close")?.({ code: 1009 });
	await assert.rejects(result, /^Error: Max payload size exceeded$/);
	assert.equal(listeners.size, 0);
});

test("WebSocket response text before the write callback rules out early 1009 fallback", async () => {
	const { socket, listeners } = mockWebSocket(() => {
		listeners.get("message")?.({ data: '{"type":"response.created","response":{"id":"started"}}' });
		listeners.get("close")?.({ code: 1009 });
	});
	const iterator = streamWebSocketRequest(socket, "{}", undefined, 0)[Symbol.asyncIterator]();
	assert.equal((await iterator.next()).value.type, "response.created");
	await assert.rejects(iterator.next(), error => error instanceof WebSocketMessageTooLargeError && !error.beforeResponseText);
	assert.equal(listeners.size, 0);
});

test("WebSocket write failure without a close remains a write error", async () => {
	const { socket, listeners } = mockWebSocket((_payload, callback) => callback?.(new Error("write EPIPE")));
	await assert.rejects(
		streamWebSocketRequest(socket, "{}", undefined, 0, 5)[Symbol.asyncIterator]().next(),
		/Failed to send OpenAI Responses WebSocket request: write EPIPE/,
	);
	assert.equal(listeners.size, 0);
});

test("WebSocket write failure followed by abort does not wait for a close", async () => {
	const { socket, listeners } = mockWebSocket((_payload, callback) => callback?.(new Error("write EPIPE")));
	const abort = new AbortController();
	const result = streamWebSocketRequest(socket, "{}", abort.signal, 0)[Symbol.asyncIterator]().next();
	abort.abort();
	await assert.rejects(result, /Request was aborted/);
	assert.equal(listeners.size, 0);
});
