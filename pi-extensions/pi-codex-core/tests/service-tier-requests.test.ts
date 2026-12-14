import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installServiceTierLifecycle, setSessionServiceTier } from "@oai404iao/pi-codex-runtime/internal/service-tier-state";
import type { ServiceTier } from "@oai404iao/pi-codex-runtime/internal/service-tier";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { requestOpenAINativeCompaction } from "@oai404iao/pi-codex-core/internal/adapter/compaction/request";
import { createStartupPrewarmLifecycle } from "@oai404iao/pi-codex-core/internal/extension/startup-prewarm";
import { closeProviderWebSocketSessions } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/websocket-session";
import { deferred, eventContext, responsesModel, withCodexSettings } from "../../../tests/codex/support/provider-lifecycle-test-support.js";
import { createProviderHarness } from "./support/openai-codex-test-support.js";
import { startWebSocketServer, successEvents } from "./support/websocket-test-support.js";

function tierSession(parent?: SessionManager) {
	const manager = SessionManager.inMemory();
	const handlers: Record<string, Function[]> = {};
	const pi = {
		appendEntry: (type: string, data: unknown) => manager.appendCustomEntry(type, data),
		on: (event: string, handler: Function) => { (handlers[event] ??= []).push(handler); },
	} as unknown as ExtensionAPI;
	installServiceTierLifecycle(pi, parent);
	for (const handler of handlers.session_start ?? []) handler({}, { sessionManager: manager });
	return {
		manager, id: manager.getSessionId(),
		set: (tier: ServiceTier | null) => setSessionServiceTier(pi, manager, tier),
		close: () => { for (const handler of handlers.session_shutdown ?? []) handler({}); },
	};
}

const compactItem = { type: "compaction", encrypted_content: "fixture" };
function response() {
	return new Response(`data: ${JSON.stringify({
		type: "response.completed",
		response: { id: "fixture", status: "completed", output: [compactItem] },
	})}\n\n`);
}

test("stream and native compaction use live inherited service tiers without changing requests already sent", async () => {
	await withCodexSettings({ service_tier: null, webSocketEnabled: false }, async () => {
		const root = tierSession();
		const child = tierSession(root.manager);
		const independent = tierSession();
		const previousFetch = globalThis.fetch;
		const bodies: Record<string, unknown>[] = [];
		const pending = deferred<Response>();
		const sent = deferred<void>();
		globalThis.fetch = async (_url, init) => {
			bodies.push(JSON.parse(String(init?.body)));
			if (bodies.length === 1) { sent.resolve(); return pending.promise; }
			return response();
		};
		try {
			const provider = createProviderHarness().providers.openai;
			const context = { systemPrompt: "", messages: [], tools: [] };
			const run = async (sessionId: string, serviceTier?: ServiceTier | null) => {
				const stream = provider.streamSimple(responsesModel, context, { apiKey: "fixture", sessionId, serviceTier });
				const result = await stream.result();
				assert.equal(result.stopReason, "stop", result.errorMessage);
			};
			root.set("ultrafast");
			const first = run(child.id);
			await sent.promise;
			root.set(null);
			pending.resolve(response());
			await first;
			assert.equal(bodies[0].service_tier, "ultrafast");
			await run(child.id);
			assert.equal(bodies.at(-1)?.service_tier, undefined);
			root.set("ultrafast");
			await run(child.id);
			assert.equal(bodies.at(-1)?.service_tier, "ultrafast");
			await run(independent.id);
			assert.equal(bodies.at(-1)?.service_tier, undefined);
			await run(child.id, "flex");
			assert.equal(bodies.at(-1)?.service_tier, "flex");
			await run(child.id, null);
			assert.equal(bodies.at(-1)?.service_tier, undefined);

			const settings = loadModelSettings(responsesModel, undefined, undefined, child.id);
			for (const tier of [null, "flex", "priority"] as const) {
				root.set(tier);
				await requestOpenAINativeCompaction(responsesModel, context, {
					mode: "responses", apiKey: "fixture", sessionId: child.id, settings,
				});
				assert.equal(bodies.at(-1)?.service_tier, tier ?? undefined);
			}
		} finally {
			globalThis.fetch = previousFetch;
			child.close(); independent.close(); root.close();
		}
	});
});

test("WebSocket startup prewarm and turns use the current session service tier", async () => {
	await withCodexSettings({ service_tier: null, models: [{ id: "openai/gpt-5.5", responses: { transport: "websocket" } }] }, async () => {
		const root = tierSession();
		root.set("ultrafast");
		const server = await startWebSocketServer([
			() => successEvents("prewarm-ultrafast"),
			() => successEvents("turn-flex"),
		]);
		const pi = {
			getActiveTools: () => [], getAllTools: () => [], getThinkingLevel: () => "off",
		} as unknown as ExtensionAPI;
		const lifecycle = createStartupPrewarmLifecycle(pi);
		const ctx = eventContext({ ...responsesModel, baseUrl: server.url }, root.id);
		try {
			lifecycle.start(ctx);
			await lifecycle.get(root.id, ctx.model!);
			assert.equal(server.requests.length, 1);
			assert.equal(server.requests[0].service_tier, "ultrafast");

			root.set("flex");
			const result = await createProviderHarness().providers.openai.streamSimple(
				ctx.model, { systemPrompt: "", messages: [], tools: [] }, { apiKey: "test-key", sessionId: root.id },
			).result();
			assert.equal(result.stopReason, "stop", result.errorMessage);
			assert.equal(server.requests.length, 2);
			assert.equal(server.requests[1].service_tier, "flex");
			assert.equal(server.requests[1].previous_response_id, undefined);
		} finally {
			lifecycle.reset();
			closeProviderWebSocketSessions();
			await server.close();
			root.close();
		}
	});
});
