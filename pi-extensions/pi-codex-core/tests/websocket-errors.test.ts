import assert from "node:assert/strict";
import test from "node:test";
import { requestOpenAINativeCompaction } from "@oai404iao/pi-codex-core/internal/adapter/compaction/request";
import { readJsonRequest, startWebSocketServer, successEvents } from "./support/websocket-test-support.js";
import { loadSettings } from "@oai404iao/pi-codex-runtime/internal/settings";
import { createProviderHarness, writeSettings, runOpenAIProvider } from "./provider-shim-websocket-fixtures.js";

for (const scenario of ["upgrade rejected", "early size close", "size close after text"] as const) test(`OpenAI Responses compaction auto transport: ${scenario}`, async () => {
	writeSettings("auto");
	let sseRequests = 0;
	const compactionItem = { type: "compaction", encrypted_content: "fallback-state" };
	const sticky = scenario === "upgrade rejected";
	const lateClose = scenario === "size close after text";
	const server = await startWebSocketServer([
		() => sticky ? { handshakeStatus: 426 } : [
			...(lateClose ? [{ $rawText: "not json" }] : []),
			{ $close: 1009 },
		],
		() => successEvents("resp_ws", "continued over websocket"),
	], (request, response) => {
		if (request.method !== "POST" || request.url !== "/v1/responses") {
			response.writeHead(404).end();
			return;
		}
		void (async () => {
			const body = await readJsonRequest(request, response);
			sseRequests++;
			const isCompaction = body.input?.at(-1)?.type === "compaction_trigger";
			const events = isCompaction
				? [
						{ type: "response.created", response: { id: "resp_compact" } },
						{ type: "response.output_item.done", output_index: 0, item: compactionItem },
						{
							type: "response.completed",
							response: {
								id: "resp_compact",
								status: "completed",
								output: [compactionItem],
								usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
							},
						},
					]
				: successEvents("resp_sse", "continued over sse");
			for (const event of events) response.write(`data: ${JSON.stringify(event)}\n\n`);
			response.end();
		})();
	});
	const model = {
		provider: "openai",
		api: "openai-responses",
		id: "gpt-5.5",
		baseUrl: server.url,
		headers: {},
		input: ["text"],
		reasoning: false,
		contextWindow: 400_000,
		maxTokens: 16_384,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	} as any;
	try {
		const compacted = requestOpenAINativeCompaction(model, {
			systemPrompt: "",
			messages: [{ role: "user", content: "compact me", timestamp: 1 }],
			tools: [],
		}, {
			mode: "responses",
			apiKey: "pi-resolved-api-key",
			sessionId: "pi-session",
			settings: loadSettings(),
			maxRetries: 1,
			maxRetryDelayMs: 5_500,
		});
		if (lateClose) {
			await assert.rejects(compacted, /after response text arrived \(close code 1009\)/);
		} else {
			assert.deepEqual((await compacted).at(-1), compactionItem);
		}
		const result = await runOpenAIProvider(
			createProviderHarness().openai,
			server.url,
			[{ role: "user", content: "after compact" }],
		);

		assert.equal(result.content[0]?.text, sticky ? "continued over sse" : "continued over websocket");
		assert.equal(server.connections, sticky ? 1 : 2);
		assert.equal(server.requests.length, sticky ? 0 : 2);
		assert.equal(sseRequests, sticky ? 2 : lateClose ? 0 : 1);
	} finally {
		await server.close();
	}
});

test("openai websocket preserves HTTP status and usage-limit details from error envelopes", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => [{
			type: "error",
			status_code: 429,
			error: {
				type: "usage_limit_reached",
				plan_type: "PRO",
				message: "quota exceeded",
			},
		}],
	]);
	try {
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);

		assert.equal(result.stopReason, "error");
		assert.equal(result.errorMessage, "HTTP 429: You have hit your OpenAI usage limit (pro plan).");
		assert.equal(server.requests.length, 1);
	} finally {
		await server.close();
	}
});

test("openai websocket retries generic HTTP 429 envelopes before streaming starts", async () => {
	writeSettings("websocket");
	const server = await startWebSocketServer([
		() => [{
			type: "error",
			status: 429,
			error: {
				type: "rate_limit_exceeded",
				code: "rate_limit_exceeded",
				message: "Please slow down.",
			},
		}],
		() => successEvents("resp_2", "retried"),
	]);
	try {
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }], {
			maxRetries: 1,
			maxRetryDelayMs: 1_000,
		});
		assert.equal(result.stopReason, "stop");
		assert.equal(result.content[0]?.text, "retried");
		assert.equal(server.connections, 2);
	} finally {
		await server.close();
	}
});

test("openai auto falls back to SSE when the WebSocket handshake fails", async () => {
	writeSettings("auto");
	let sseRequestBody: any;
	const sseEvents = successEvents("resp_sse", "fell back");
	const server = await startWebSocketServer([
		() => ({ handshakeStatus: 426 }),
	], (request, response) => {
		if (request.method !== "POST" || request.url !== "/v1/responses") {
			response.writeHead(404).end();
			return;
		}
		const chunks: Buffer[] = [];
		request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
		request.on("end", () => {
			sseRequestBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
			response.writeHead(200, { "content-type": "text/event-stream" });
			for (const item of sseEvents) {
				response.write(`data: ${JSON.stringify(item)}\n\n`);
			}
			response.end();
		});
	});
	try {
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);
		assert.equal(result.stopReason, "stop");
		assert.equal(result.content[0]?.text, "fell back");
		assert.equal(sseRequestBody.model, "gpt-5.5");
	} finally {
		await server.close();
	}
});

test("openai auto does not fall back after the WebSocket stream has started", async () => {
	writeSettings("auto");
	const server = await startWebSocketServer([
		() => [{
			type: "response.created",
			response: { id: "resp_partial" },
		}, {
			type: "response.failed",
			response: { error: { code: "invalid_prompt", message: "synthetic failure" } },
		}],
	]);
	try {
		const provider = createProviderHarness().openai;
		const result = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);
		assert.equal(result.stopReason, "error");
		assert.equal(result.errorMessage, "synthetic failure");
		assert.equal(server.requests.length, 1);
	} finally {
		await server.close();
	}
});

test("openai auto keeps context-limit model errors on WebSocket", async () => {
	writeSettings("auto");
	let sseRequests = 0;
	const server = await startWebSocketServer([
		() => [{
			type: "response.failed",
			response: {
				error: {
					code: "context_length_exceeded",
					message: "maximum context length exceeded",
				},
			},
		}],
		() => successEvents("resp_ws", "continued over websocket"),
	], (request, response) => {
		if (request.method !== "POST" || request.url !== "/v1/responses") {
			response.writeHead(404).end();
			return;
		}
		sseRequests++;
		response.writeHead(500).end();
	});
	try {
		const provider = createProviderHarness().openai;
		const failed = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "too much context" }]);
		const next = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "shorter context" }]);

		assert.equal(failed.stopReason, "error");
		assert.equal(failed.errorMessage, "maximum context length exceeded");
		assert.equal(next.content[0]?.text, "continued over websocket");
		assert.equal(server.connections, 2);
		assert.equal(sseRequests, 0);
	} finally {
		await server.close();
	}
});

test("openai auto keeps output-limit completions on WebSocket", async () => {
	writeSettings("auto");
	let sseRequests = 0;
	const server = await startWebSocketServer([
		() => [{
			type: "response.incomplete",
			response: {
				id: "resp_incomplete",
				status: "incomplete",
				incomplete_details: { reason: "max_output_tokens" },
				output: [],
				usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
			},
		}],
		() => successEvents("resp_ws", "continued over websocket"),
	], (request, response) => {
		if (request.method !== "POST" || request.url !== "/v1/responses") {
			response.writeHead(404).end();
			return;
		}
		sseRequests++;
		response.writeHead(500).end();
	});
	try {
		const provider = createProviderHarness().openai;
		const incomplete = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "long answer" }]);
		const next = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "continue" }]);

		assert.equal(incomplete.stopReason, "length");
		assert.equal(next.content[0]?.text, "continued over websocket");
		assert.equal(server.connections, 1);
		assert.equal(sseRequests, 0);
	} finally {
		await server.close();
	}
});

for (const terminal of [
	{ status: "cancelled" },
	{ status: "incomplete", incomplete_details: { reason: "content_filter" } },
	{ status: "incomplete" },
]) {
	test(`openai auto rejects ${JSON.stringify(terminal)} without caching or HTTP fallback`, async () => {
		writeSettings("auto");
		let sseRequests = 0;
		const server = await startWebSocketServer([
			() => [{
				type: "response.completed",
				response: { id: "resp_invalid", output: [], ...terminal },
			}],
			() => successEvents("resp_next", "next"),
		], (_request, response) => {
			sseRequests++;
			response.writeHead(500).end();
		});
		try {
			const provider = createProviderHarness().openai;
			const failed = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);
			assert.equal(failed.stopReason, "error");
			assert.ok(failed.errorMessage);
			assert.equal(server.requests.length, 1);
			const next = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }]);
			assert.equal(next.stopReason, "stop");
			assert.equal(server.connections, 2);
			assert.equal(server.requests[1]?.previous_response_id, undefined);
			assert.equal(sseRequests, 0);
		} finally {
			await server.close();
		}
	});
}

test("openai auto keeps retryable pre-start model errors on WebSocket", async () => {
	writeSettings("auto");
	let sseRequests = 0;
	const server = await startWebSocketServer([
		() => [{
			type: "error",
			status: 503,
			error: {
				type: "server_error",
				code: "service_unavailable",
				message: "transient model failure",
			},
		}],
		() => successEvents("resp_ws", "retried over websocket"),
	], (request, response) => {
		if (request.method !== "POST" || request.url !== "/v1/responses") {
			response.writeHead(404).end();
			return;
		}
		sseRequests++;
		response.writeHead(500).end();
	});
	try {
		const provider = createProviderHarness().openai;
		const failed = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }], {
			maxRetries: 0,
		});
		const retried = await runOpenAIProvider(provider, server.url, [{ role: "user", content: "hello" }], {
			maxRetries: 0,
		});

		assert.equal(failed.stopReason, "error");
		assert.equal(failed.errorMessage, "HTTP 503: Codex error: transient model failure");
		assert.equal(retried.content[0]?.text, "retried over websocket");
		assert.equal(server.connections, 2);
		assert.equal(sseRequests, 0);
	} finally {
		await server.close();
	}
});
