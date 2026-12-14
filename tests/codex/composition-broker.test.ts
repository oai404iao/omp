import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import test from "node:test";
import type {  AssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import core from "@oai404iao/pi-codex-core";
import tools from "@oai404iao/pi-codex-tools";
import { buildRequestBody } from "@oai404iao/pi-codex-core/internal/providers/openai-codex/request-body";
import { resolveCodexRequestProfile } from "@oai404iao/pi-codex-runtime/internal/codex-request-profile";
import web from "@oai404iao/pi-codex-web-search";
import image from "@oai404iao/pi-codex-imagegen";
import { getOpenAICodexLatestImagePath } from "@oai404iao/pi-codex-tools/internal/tools/image-generation/storage";
import { CODEX_BROKER_CHANNEL, CODEX_RUNTIME_VERSION, getCodexBroker } from "@oai404iao/pi-codex-runtime";
import { createCodexSubagentInlineExtension } from "@oai404iao/pi-codex-runtime/subagent-inline";
import { compositionModel, createCompositionHost, withCompositionDirectory, writeCompositionConfig } from "./support/composition-host.js";
import { deferred } from "./support/provider-lifecycle-test-support.js";

for (const [label, override] of Object.entries({
	"different major": { runtimeVersion: "0.0.0" },
	"different prerelease": { runtimeVersion: `${CODEX_RUNTIME_VERSION}-fixture.1` },
	"old strict ABI": { version: 4 },
	"missing tool registry": { tools: undefined },
	"partial tool registry": { tools: { get() {}, set() {} } },
	"invalid installed engine": { engine: {} },
	"missing peer compatibility": { acceptsRuntime: undefined },
	"peer refuses this runtime": { acceptsRuntime: () => false },
	"peer cannot complete handshake": { acceptsRuntime() { throw new Error("handshake failed"); } },
})) {
	test(`incompatible broker (${label}) fails discovery and cached access before installation`, () =>
		withCompositionDirectory(async directory => {
			const owner = createCompositionHost(directory);
			const candidate = { ...getCodexBroker(owner.api()), ...override };
			try {
				for (const cached of [false, true]) {
					const host = createCompositionHost(directory);
					const api = host.api();
					if (cached) Object.defineProperty(api, Symbol.for("@oai404iao/pi-codex/broker/v1"), { value: candidate });
					else host.bus.on(CODEX_BROKER_CHANNEL, request => request.accept(candidate));
					try {
						assert.throws(() => image(api), /Incompatible or duplicate Codex/);
						const parent = SessionManager.inMemory(directory);
						const inline = createCodexSubagentInlineExtension({ parentSessionManager: parent });
						const factory = typeof inline === "function" ? inline : inline.factory;
						assert.throws(() => factory(api), /Incompatible or duplicate Codex/);
						assert.equal(parent.getEntries().length, 0);
						assert.equal(host.handlers.size, 0);
						assert.equal(host.tools.size, 0);
						assert.equal(host.providers.size, 0);
					} finally { host.dispose(); }
				}
			} finally { owner.dispose(); }
		}));
}

const imageEvent = {
	type: "response.output_item.done",
	item: { type: "image_generation_call", id: "late-image", result: "AQ==", output_format: "png" },
};

for (const capability of [undefined, web, image]) {
	test(`core rewrites only installed capability placeholders (${capability?.name ?? "none"})`, () =>
		withCompositionDirectory(async directory => {
			const host = createCompositionHost(directory);
			try {
				core(host.api());
				capability?.(host.api());
				host.ctx.model = compositionModel("gpt-5.5", "openai-codex");
				const handler = host.handlers.get("before_provider_request")![0]!;
				const tools = ["web_search", "image_generation"].map(name => ({
					type: "function", name, parameters: { type: "object" },
				}));
				const payload = { tools };
				const result = await handler({ payload }, host.ctx);
				if (!capability) assert.equal(result, undefined);
				const actual = result?.tools ?? tools;
				for (let index = 0; index < tools.length; index++) {
					if (host.tools.has(tools[index]!.name)) {
						assert.notEqual(actual[index].type, "function");
					} else {
						assert.equal(actual[index], tools[index], "uninstalled names belong to other extensions");
					}
				}
				assert.ok(payload.tools.every(tool => tool.type === "function"));
				const context = {
					messages: [],
					tools: tools.map(tool => ({ ...tool, description: "fixture" })),
				};
				let captured: any;
				const stream = host.providers.get("openai-codex").streamSimple(host.ctx.model, context, {
					apiKey: "fixture-only",
					headers: { "chatgpt-account-id": "fixture-account" },
					onPayload(body: unknown) {
						captured = body;
						throw new Error("fixture stopped before I/O");
					},
				});
				assert.match((await stream.result()).errorMessage, /fixture stopped before I\/O/);
				for (let index = 0; index < tools.length; index++) {
					assert.equal(captured.tools[index].type === "function", !host.tools.has(tools[index]!.name));
				}
				const lite = buildRequestBody(host.ctx.model, context, resolveCodexRequestProfile({ responsesMode: "lite" }), {
					ownsNativeTool: name => host.tools.has(name),
				});
				const namespaces = (lite.input[0] as any).tools;
				const functions = namespaces.find((ns: any) => ns.name === "functions")?.tools ?? [];
				assert.deepEqual(functions.map((tool: any) => tool.name), tools.filter(tool => !host.tools.has(tool.name)).map(tool => tool.name));
			} finally {
				await host.emit("session_shutdown");
				host.dispose();
			}
		}));
}

for (const replaceSession of [false, true]) {
	test(replaceSession ? "a late Responses image cannot notify a replacement session" : "a Responses image notifies its own session",
		{ timeout: 10_000 }, t => withCompositionDirectory(async directory => {
			writeCompositionConfig(directory, { webSocketEnabled: false });
			const host = createCompositionHost(directory);
			const requestStarted = deferred<void>();
			const releaseResponse = deferred<void>();
			let pending: Promise<AssistantMessage> | undefined;
			try {
				const api = host.api();
				image(api); core(host.api());
				await host.emit("session_start");
				const result: Promise<AssistantMessage> = host.providers.get("openai").streamSimple(host.ctx.model, {
					messages: [{ role: "user", content: "fixture", timestamp: 0 }], tools: [],
				}, {
					apiKey: "fixture-only", transport: "sse", maxRetries: 0, signal: t.signal,
					sessionId: host.ctx.sessionManager.getSessionId(),
					fetch: async (url: string) => {
						assert.equal(url, `${host.ctx.model.baseUrl}/responses`);
						requestStarted.resolve();
						await releaseResponse.promise;
						const events = [
							{ type: "response.created", response: { id: "resp_image" } },
							{ ...imageEvent, output_index: 0 },
							{ type: "response.completed", response: { id: "resp_image", status: "completed", output: [imageEvent.item] } },
						];
						return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
							headers: { "content-type": "text/event-stream" },
						});
					},
				}).result();
				pending = result;
				await Promise.race([requestStarted.promise, result.then(output => {
					assert.fail(`expected the SSE request to start: ${output.errorMessage ?? output.stopReason}`);
				})]);
				if (replaceSession) {
					host.ctx.sessionManager = SessionManager.inMemory(directory);
					await host.emit("session_start", { reason: "fork" });
				}
				releaseResponse.resolve();
				const output = await result;
				assert.equal(output.stopReason, "stop", output.errorMessage ?? "fixture response did not finish");
				const path = getOpenAICodexLatestImagePath(directory);
				assert.ok(path);
				assert.deepEqual(readFileSync(path), Buffer.from(imageEvent.item.result, "base64"));
				getCodexBroker(api).presentation.flush();
				if (replaceSession) {
					assert.deepEqual(host.messages, [], "old image display leaked into the replacement session");
				} else {
					assert.equal(host.messages.length, 1);
					assert.equal(host.messages[0].customType, "codex-image-generation-display");
					assert.equal(host.messages[0].details.savedImages[0].callId, imageEvent.item.id);
				}
			} finally {
				releaseResponse.resolve();
				try {
					await pending;
					await host.emit("session_shutdown");
				} finally { host.dispose(); }
			}
		}));
}

test("composed capture keeps old sinks invalid after session replacement and honors abort", () =>
	withCompositionDirectory(async directory => {
		const host = createCompositionHost(directory);
		const api = host.api();
		image(api); core(host.api());
		const broker = getCodexBroker(api);
		try {
			await host.emit("session_start");
			const controller = new AbortController();
			const effects = broker.presentation.streamEffects();
			await host.emit("session_start", { reason: "fork" });
			const observe = effects.createEventObserver!({
				cwd: directory, signal: controller.signal, output: {} as any, stream: {} as any,
			});
			await observe(imageEvent);
			broker.presentation.flush();
			assert.equal(host.messages.length, 0);
			const path = getOpenAICodexLatestImagePath(directory);
			assert.equal(existsSync(path), true); // Clear invalidates UI, not disk writes.
			const files = readdirSync(dirname(path));
			controller.abort();
			await observe({ ...imageEvent, item: { ...imageEvent.item, id: "aborted-image" } });
			assert.deepEqual(readdirSync(dirname(path)), files);
			await host.emit("session_shutdown");
		} finally { host.dispose(); }
	}));

for (const install of [core, web]) {
	test(`${install.name} without imagegen observes old image items without saving files`, () =>
		withCompositionDirectory(async directory => {
			const host = createCompositionHost(directory);
			const api = host.api();
			install(api);
			try {
				const broker = getCodexBroker(api);
				await broker.presentation.streamEffects().createEventObserver!({
					cwd: directory, output: {} as any, stream: {} as any,
				})(imageEvent);
				assert.equal(existsSync(getOpenAICodexLatestImagePath(directory)), false);
				assert.equal(host.messages.length, 0);
				await host.emit("session_shutdown");
			} finally { host.dispose(); }
		}));
}
