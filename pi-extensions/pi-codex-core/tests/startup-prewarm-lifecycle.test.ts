import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resetCodexWireState } from "@oai404iao/pi-codex-runtime/internal/codex-wire-identity";
import { createStartupPrewarmLifecycle } from "@oai404iao/pi-codex-core/internal/extension/startup-prewarm";
import { closeProviderWebSocketSessions, websocketHttpFallbackSessions } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/websocket-session";
import { deferred, eventContext, responsesModel, withCodexSettings } from "../../../tests/codex/support/provider-lifecycle-test-support.js";
import { startWebSocketServer, successEvents } from "./support/websocket-test-support.js";

const pi = {
	getActiveTools: () => [],
	getAllTools: () => [],
	getThinkingLevel: () => "medium",
} as unknown as ExtensionAPI;
type Auth = Awaited<ReturnType<ExtensionContext["modelRegistry"]["getApiKeyAndHeaders"]>>;

afterEach(() => {
	closeProviderWebSocketSessions();
	resetCodexWireState();
});

for (const name of ["codemode", "tool_search"]) {
	test(`${name} suppresses speculative prewarm before auth`, async () => {
		await withCodexSettings({ models: [{ id: "openai/gpt-5.5", responses: { transport: "websocket" } }] }, async () => {
			const lifecycle = createStartupPrewarmLifecycle({ ...pi, getActiveTools: () => [name, "read"] });
			const ctx = eventContext();
			let calls = 0;
			ctx.modelRegistry.getApiKeyAndHeaders = async () => { calls++; throw new Error("unexpected auth"); };
			try {
				lifecycle.start(ctx);
				assert.equal(lifecycle.get("lifecycle-test", responsesModel), undefined);
				assert.equal(calls, 0);
			} finally { lifecycle.reset(); }
		});
	});
}

test("activating codemode while auth is pending prevents a stale prewarm request", async () => {
	await withCodexSettings({ models: [{ id: "openai/gpt-5.5", responses: { transport: "websocket" } }] }, async () => {
		const server = await startWebSocketServer([]);
		let active = ["read"];
		const lifecycle = createStartupPrewarmLifecycle({ ...pi, getActiveTools: () => active });
		const auth = deferred<Auth>();
		const ctx = eventContext({ ...responsesModel, baseUrl: server.url });
		ctx.modelRegistry.getApiKeyAndHeaders = () => auth.promise;
		try {
			lifecycle.start(ctx);
			const pending = lifecycle.get("lifecycle-test", ctx.model!);
			assert(pending);
			active = ["read", "codemode"];
			auth.resolve({ ok: true, apiKey: "fixture" });
			await pending;
			assert.equal(server.connections, 0);
			assert.equal(server.requests.length, 0);
		} finally { lifecycle.reset(); await server.close(); }
	});
});

test("reset detaches pending auth and prevents an old generation from opening sockets", async () => {
	await withCodexSettings({ models: [{ id: "openai/gpt-5.5", responses: { transport: "websocket" } }] }, async () => {
		const server = await startWebSocketServer([]);
		const lifecycle = createStartupPrewarmLifecycle(pi);
		try {
			const auth = deferred<Auth>();
			const ctx = eventContext({ ...responsesModel, baseUrl: server.url });
			ctx.modelRegistry.getApiKeyAndHeaders = () => auth.promise;
			lifecycle.reset();
			lifecycle.start(ctx);
			const pending = lifecycle.get("lifecycle-test", ctx.model!);
			assert.ok(pending);
			assert.equal(lifecycle.get("another-session", ctx.model!), undefined);
			assert.equal(lifecycle.get("lifecycle-test", { ...responsesModel, baseUrl: "https://other.test" }), undefined);
			lifecycle.reset();
			assert.equal(lifecycle.get("lifecycle-test", ctx.model!), undefined);
			let timeout: ReturnType<typeof setTimeout> | undefined;
			try {
				await Promise.race([
					pending,
					new Promise<never>((_resolve, reject) => {
						timeout = setTimeout(() => reject(new Error("reset did not release prewarm waiters")), 1_000);
					}),
				]);
			} finally {
				clearTimeout(timeout);
			}
			auth.resolve({ ok: true, apiKey: "test-key" });
			await new Promise(resolve => setImmediate(resolve));
			assert.equal(server.connections, 0);
			assert.equal(server.requests.length, 0);
		} finally {
			lifecycle.reset();
			await server.close();
		}
	});
});

test("late auth rejection is consumed after the prewarm task has been cancelled", async () => {
	await withCodexSettings({ models: [{ id: "openai/gpt-5.5", responses: { transport: "websocket" } }] }, async () => {
		const lifecycle = createStartupPrewarmLifecycle(pi);
		const auth = deferred<Auth>();
		const ctx = eventContext();
		ctx.modelRegistry.getApiKeyAndHeaders = () => auth.promise;
		lifecycle.reset();
		lifecycle.start(ctx);
		const pending = lifecycle.get("lifecycle-test", responsesModel);
		assert.ok(pending);
		lifecycle.reset();
		auth.reject(new Error("late refresh failure"));
		await pending;
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(websocketHttpFallbackSessions.size, 0);
	});
});

test("speculative auth failures settle the task rather than leaking a rejection or setting fallback", async () => {
	await withCodexSettings({}, async () => {
		const lifecycle = createStartupPrewarmLifecycle(pi);
		const ctx = eventContext();
		ctx.modelRegistry.getApiKeyAndHeaders = async () => { throw new Error("auth unavailable"); };
		try {
			lifecycle.reset();
			lifecycle.start(ctx);
			const pending = lifecycle.get("lifecycle-test", responsesModel);
			assert.ok(pending);
			await assert.doesNotReject(pending);
			assert.equal(websocketHttpFallbackSessions.size, 0);
		} finally {
			lifecycle.reset();
		}
	});
});

for (const codexRequestExtensions of [true, false]) test(`ready prewarm remains one-shot with isolated ownership (wire=${codexRequestExtensions})`, async () => {
	await withCodexSettings({ codexRequestExtensions, models: [{ id: "openai/gpt-5.5", responses: { transport: "websocket" } }] }, async () => {
		const server = await startWebSocketServer([() => successEvents("resp_prewarm")]);
		const first = createStartupPrewarmLifecycle(pi);
		const second = createStartupPrewarmLifecycle(pi);
		const ctx = eventContext({ ...responsesModel, baseUrl: "https://unused.invalid/v1" });
		ctx.modelRegistry.getApiKeyAndHeaders = async () => ({ ok: true, apiKey: "fixture", baseUrl: server.url });
		try {
			first.reset();
			first.start(ctx);
			const pending = first.get("lifecycle-test", ctx.model!);
			assert.ok(pending);
			await pending;
			assert.equal(second.get("lifecycle-test", ctx.model!), undefined);
			second.reset();
			assert.equal(first.get("lifecycle-test", ctx.model!), pending);
			assert.equal(first.get("lifecycle-test", { ...ctx.model!, baseUrl: server.url }), pending);
			first.start(ctx);
			await first.get("lifecycle-test", ctx.model!);
			assert.equal(server.requests.length, 1);
			assert.equal(server.requests[0].generate, false);
			assert.deepEqual(server.requests[0].input, []);
			if (!codexRequestExtensions) {
				assert.equal(server.requests[0].client_metadata, undefined);
				assert.equal(server.handshakes[0].headers["x-codex-turn-metadata"], undefined);
				assert.equal(server.handshakes[0].headers.originator, undefined);
			}
			assert.equal(ctx.model!.baseUrl, "https://unused.invalid/v1");
		} finally {
			first.reset();
			second.reset();
			closeProviderWebSocketSessions();
			await server.close();
		}
	});
});

for (const [name, settings] of [
	["SSE sessions", { models: [{ id: "openai/gpt-5.5", responses: { transport: "sse" } }] }],
	["globally disabled WebSocket sessions", { webSocketEnabled: false }],
] as const) {
	test(`${name} do not request auth or start speculative network work`, async () => {
		await withCodexSettings(settings, async () => {
			const lifecycle = createStartupPrewarmLifecycle(pi);
			const ctx = eventContext();
			let authCalls = 0;
			ctx.modelRegistry.getApiKeyAndHeaders = async () => { authCalls++; throw new Error("unexpected auth lookup"); };
			lifecycle.reset();
			try {
				lifecycle.start(ctx);
				await lifecycle.get("lifecycle-test", responsesModel);
				assert.equal(authCalls, 0, "SSE must not prewarm");
			} finally {
				lifecycle.reset();
			}
		});
	});
}
