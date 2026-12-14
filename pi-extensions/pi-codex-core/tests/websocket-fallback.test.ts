import assert from "node:assert/strict";
import test from "node:test";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/compat";
import { readJsonRequest, startWebSocketServer, successEvents } from "./support/websocket-test-support.js";
import { createProviderHarness, writeSettings, runOpenAIProvider } from "./provider-shim-websocket-fixtures.js";

test("openai auto honors an explicit per-request SSE override", async () => {
	writeSettings("auto");
	let sseRequests = 0;
	const server = await startWebSocketServer([], (request, response) => {
		if (request.method !== "POST" || request.url !== "/v1/responses") {
			response.writeHead(404).end();
			return;
		}
		request.resume();
		request.on("end", () => {
			sseRequests++;
			response.writeHead(200, { "content-type": "text/event-stream" });
			for (const item of successEvents("resp_sse", "explicit sse")) {
				response.write(`data: ${JSON.stringify(item)}\n\n`);
			}
			response.end();
		});
	});
	try {
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(
			provider,
			server.url,
			[{ role: "user", content: "hello" }],
			{ transport: "sse" },
		);

		assert.equal(result.content[0]?.text, "explicit sse");
		assert.equal(server.connections, 0);
		assert.equal(sseRequests, 1);
	} finally {
		await server.close();
	}
});

test("openai auto switches immediately on HTTP 426 and remembers the fallback", async () => {
	writeSettings("auto");
	let sseRequests = 0;
	const server = await startWebSocketServer([
		() => ({ handshakeStatus: 426 }),
	], (request, response) => {
		if (request.method !== "POST" || request.url !== "/v1/responses") {
			response.writeHead(404).end();
			return;
		}
		request.resume();
		request.on("end", () => {
			sseRequests++;
			response.writeHead(200, { "content-type": "text/event-stream" });
			for (const item of successEvents(`resp_sse_${sseRequests}`, `sse ${sseRequests}`)) {
				response.write(`data: ${JSON.stringify(item)}\n\n`);
			}
			response.end();
		});
	});
	try {
		const provider = createProviderHarness().openai;
		await runOpenAIProvider(provider, server.url, [{ role: "user", content: "first" }]);
		await runOpenAIProvider(provider, server.url, [{ role: "user", content: "second" }]);
		assert.equal(server.connections, 1);
		assert.equal(sseRequests, 2);
	} finally {
		await server.close();
	}
});

test("openai auto falls back on an early 1009 only for the current request, replaying full context", async () => {
	writeSettings("auto");
	const httpRequests: Record<string, any>[] = [];
	const httpAuth: Array<string | undefined> = [];
	const server = await startWebSocketServer([
		() => successEvents("resp_ws_1", "first response"),
		() => [{ $close: 1009 }],
		() => successEvents("resp_ws_3", "third response"),
	], (request, response) => {
		httpAuth.push(request.headers.authorization);
		void (async () => {
			httpRequests.push(await readJsonRequest(request, response));
			for (const event of successEvents("resp_sse_2", "fallback response")) {
				response.write(`data: ${JSON.stringify(event)}\n\n`);
			}
			response.end();
		})();
	});
	try {
		const provider = createProviderHarness().openai;
		const first = { role: "user", content: "first prompt", timestamp: 1 };
		const second = { role: "user", content: "second prompt", timestamp: 2 };
		const firstResult = await runOpenAIProvider(provider, server.url, [first]);
		const result = await runOpenAIProvider(provider, server.url, [first, firstResult, second], { maxRetries: 1 });
		assert.equal(result.content[0]?.text, "fallback response");
		assert.ok(result.diagnostics?.some((diagnostic: { details?: { phase?: string } }) =>
			diagnostic.details?.phase === "websocket_message_too_large"));
		assert.equal(server.connections, 1, "do not open another WebSocket for the oversized request");
		assert.equal(server.requests.length, 2);
		assert.equal(server.requests[1]?.previous_response_id, "resp_ws_1");
		assert.equal(server.requests[1]?.input.length, 1);
		assert.equal(httpRequests.length, 1);
		assert.equal(httpRequests[0]?.previous_response_id, undefined);
		assert.deepEqual(httpRequests[0]?.input.map((item: { role: string }) => item.role), ["user", "assistant", "user"]);
		assert.equal(httpRequests[0]?.input[0]?.content[0]?.text, first.content);
		assert.equal(httpRequests[0]?.input[2]?.content[0]?.text, second.content);
		assert.deepEqual(httpAuth, ["Bearer pi-resolved-api-key"]);
		assert.equal(server.handshakes[0]?.headers.authorization, httpAuth[0]);

		const next = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "third prompt" }]);
		assert.equal(next.content[0]?.text, "third response");
		assert.equal(server.connections, 2);
		assert.equal(server.requests[2]?.previous_response_id, undefined);
		assert.equal(httpRequests.length, 1);
	} finally {
		await server.close();
	}
});

for (const { name, transport, denySse, text } of [
	{ name: "forced websocket", transport: "websocket" },
	{ name: "forced websocket-cached", transport: "websocket-cached" },
	{ name: "auto with SSE denied", denySse: true },
	{ name: "auto after metadata", text: { type: "codex.response.metadata", headers: { "openai-model": "gpt-5.5" } } },
	{ name: "auto after malformed text", text: { $rawText: "not json" } },
	{ name: "auto after response.created", text: { type: "response.created", response: { id: "resp_partial" } } },
]) test(`openai ${name} does not retry or fall back on 1009`, async () => {
	let posts = 0;
	const server = await startWebSocketServer([
		() => [...(text ? [text] : []), { $close: 1009 }],
		() => successEvents("resp_unexpected", "unexpected retry"),
	], (_request, response) => {
		posts++;
		response.writeHead(400).end();
	});
	try {
		writeSettings("auto", {
			...(denySse ? { endpoint_config: [{ provider: "openai", baseUrl: server.url, transport: ["websocket"] }] } : {}),
		});
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }], {
			transport, maxRetries: 1, maxRetryDelayMs: 5_500,
		});
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage, text
			? /after response text arrived \(close code 1009\)/
			: /request exceeds the peer's message size limit \(close code 1009\)/);
		assert.equal(isRetryableAssistantError(result), false);
		assert.equal(server.connections, 1);
		assert.equal(server.requests.length, 1);
		assert.equal(posts, 0);
	} finally {
		await server.close();
	}
});

test("openai auto keeps ordinary early WebSocket closes retryable without falling back", async () => {
	writeSettings("auto");
	let posts = 0;
	const server = await startWebSocketServer([
		() => [{ $close: 1001 }],
	], (_request, response) => {
		posts++;
		response.writeHead(400).end();
	});
	try {
		const result = await runOpenAIProvider(createProviderHarness().openai, server.url, [
			{ role: "user", content: "hello" },
		], { maxRetries: 0 });
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage, /WebSocket closed 1001/);
		assert.equal(isRetryableAssistantError(result), true);
		assert.equal(server.requests.length, 1);
		assert.equal(posts, 0);
	} finally {
		await server.close();
	}
});

test("openai websocket-cached uses exact server output items and ignores internal metadata", async () => {
	writeSettings("websocket-cached");
	const serverItem = {
		type: "message",
		id: "msg_server",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text: "assistant output", annotations: [] }],
	};
	const server = await startWebSocketServer([
		() => [
			{ type: "response.created", response: { id: "resp_1" } },
			{ type: "response.output_item.added", output_index: 0, item: { ...serverItem, status: "in_progress", content: [] } },
			{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "assistant output" },
			{ type: "response.output_item.done", output_index: 0, item: serverItem },
			{
				type: "response.completed",
				response: {
					id: "resp_1",
					status: "completed",
					output: [serverItem],
					usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 } },
				},
			},
		],
		() => successEvents("resp_2", "continued"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const first = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);
		const replayItem = JSON.parse(first.content[0]?.textSignature).item;
		replayItem.internal_chat_message_metadata_passthrough = { turn_id: "pi-turn" };
		first.content[0].textSignature = JSON.stringify({ v: 2, item: replayItem });
		const second = await runOpenAIProvider(provider, server.url, [
			{ role: "user", content: "hello" },
			first,
			{ role: "user", content: "again" },
		]);

		assert.equal(second.stopReason, "stop");
		assert.equal(server.requests[1]?.previous_response_id, "resp_1");
		assert.equal(server.requests[1]?.input.length, 1);
		assert.equal(server.requests[1]?.input[0]?.content[0]?.text, "again");
	} finally {
		await server.close();
	}
});

test("openai websocket strips unprefixed response item ids without mutating request context", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => successEvents("resp_1", "ok"),
	]);
	const assistant = {
		role: "assistant",
		content: [{
			type: "text",
			text: "legacy",
			textSignature: JSON.stringify({
				v: 2,
				item: {
					type: "message",
					id: "legacy-id",
					role: "assistant",
					status: "completed",
					content: [{ type: "output_text", text: "legacy", annotations: [] }],
				},
			}),
		}],
		api: "openai-responses",
		provider: "openai",
		model: "gpt-5.5",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
	try {
		const provider = createProviderHarness().openai;
		await runOpenAIProvider(provider, server.url, [
			{ role: "user", content: "hello" },
			assistant,
			{ role: "user", content: "again" },
		]);
		assert.equal(server.requests[0]?.input[1]?.id, undefined);
		assert.equal(JSON.parse(assistant.content[0].textSignature).item.id, "legacy-id");
	} finally {
		await server.close();
	}
});

test("openai websocket ignores malformed text frames and completes", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => [{ $rawText: "not json" }, ...successEvents("resp_1", "ok")],
	]);
	try {
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);
		assert.equal(result.stopReason, "stop");
		assert.equal(result.content[0]?.text, "ok");
	} finally {
		await server.close();
	}
});

test("openai websocket rejects binary response frames", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => [{ $binary: "{\"type\":\"response.completed\"}" }],
	]);
	try {
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage, /Unexpected binary OpenAI Responses WebSocket event/);
	} finally {
		await server.close();
	}
});
