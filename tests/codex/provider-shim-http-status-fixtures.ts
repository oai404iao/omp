import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { codexJwt, createProviderHarness } from "./support/openai-codex-test-support.js";

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;
const originalPiCodingAgentDir = process.env.PI_CODING_AGENT_DIR;
const settingsRoots: string[] = [];

function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		return `{${Object.entries(value as Record<string, unknown>)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
			.join(",")}}`;
	}
	return JSON.stringify(value);
}

export function sha256(value: unknown): string {
	return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

interface FetchFactory {
	(): Response;
}

afterEach(() => {
	globalThis.fetch = originalFetch;
	globalThis.setTimeout = originalSetTimeout;
	if (originalPiCodingAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = originalPiCodingAgentDir;
	for (const root of settingsRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
	writeSettings({ webSocketEnabled: false });
});

export function installImmediateRetryTimers(): void {
	globalThis.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
		if (delay === 20_000) return 0 as unknown as ReturnType<typeof setTimeout>;
		queueMicrotask(() => {
			if (typeof callback === "function") {
				callback(...args);
			}
		});
		return 0 as unknown as ReturnType<typeof setTimeout>;
	}) as unknown as typeof setTimeout;
}

function createCodexProvider(): any {
	return createProviderHarness().providers["openai-codex"];
}

export function mockFetch(factories: FetchFactory[]): () => number {
	let calls = 0;
	globalThis.fetch = (async () => {
		const factory = factories[Math.min(calls, factories.length - 1)];
		calls++;
		return factory();
	}) as typeof fetch;
	return () => calls;
}

export async function runCodexProvider(
	streamOptions: Record<string, unknown> = {},
	modelOverrides: Record<string, unknown> = {},
	tools: any[] = [],
	contextOverrides: Record<string, unknown> = {},
): Promise<any> {
	const provider = modelOverrides.provider === "openai" ? createProviderHarness().providers.openai : createCodexProvider();
	const stream = provider.streamSimple(
		{
			provider: "openai-codex",
			api: "openai-codex-responses",
			id: "gpt-5.5",
			baseUrl: "https://example.test/backend-api",
			headers: {},
			input: ["text"],
			reasoning: false,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			...modelOverrides,
		},
		{
			systemPrompt: "",
			messages: [{ role: "user", content: "hello" }],
			tools,
			...contextOverrides,
		},
		{ apiKey: codexJwt(), transport: "sse", ...streamOptions },
	);
	return stream.result();
}

export function writeSettings(value: Record<string, unknown>): void {
	const root = mkdtempSync(join(tmpdir(), "pi-codex-settings-"));
	settingsRoots.push(root);
	const agentDir = join(root, "agent");
	const configDir = join(agentDir, "extensions", "pi-codex");
	mkdirSync(configDir, { recursive: true });
	writeFileSync(join(configDir, "config.json"), JSON.stringify(value));
	process.env.PI_CODING_AGENT_DIR = agentDir;
}

export function writeModels(value: unknown): void {
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	assert.ok(agentDir);
	const configDir = join(agentDir, "extensions", "pi-codex");
	mkdirSync(configDir, { recursive: true });
	writeFileSync(join(configDir, "models.json"), JSON.stringify(value));
}

export function errorResponse(status: number, body: unknown, statusText = "Error"): Response {
	return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, statusText });
}

export function successSseResponse(output: unknown[] = []): Response {
	const event = {
		type: "response.completed",
		response: {
			id: "resp_ok",
			status: "completed",
			output,
			usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 } },
		},
	};
	return new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
}

export function streamReadErrorSseResponse(sequenceNumber = 0): Response {
	const event = {
		type: "error",
		sequence_number: sequenceNumber,
		error: {
			type: "upstream_error",
			message: "stream_read_error",
			code: "stream_read_error",
		},
	};
	return new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
}

export function customApplyPatchSseResponse(): Response {
	const patch = "*** Begin Patch\n*** Add File: a.txt\n+x\n*** End Patch\n";
	const events = [
		{ type: "response.created", response: { id: "resp_custom" } },
		{ type: "response.output_item.added", output_index: 0, item: { type: "custom_tool_call", id: "ctc_1", call_id: "call_1", name: "apply_patch", input: "" } },
		{ type: "response.custom_tool_call_input.delta", item_id: "ctc_1", call_id: "call_1", delta: "*** Begin Patch\n" },
		{ type: "response.custom_tool_call_input.delta", item_id: "ctc_1", call_id: "call_1", delta: "*** Add File: a.txt\n+x\n*** End Patch\n" },
		{ type: "response.output_item.done", output_index: 0, item: { type: "custom_tool_call", id: "ctc_1", call_id: "call_1", name: "apply_patch", input: patch } },
		{ type: "response.completed", response: { id: "resp_custom", status: "completed", output: [], usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 } } } },
	];
	return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

export function webSearchLifecycleSseResponse(options?: { includeDoneItem?: boolean; includeResultDetails?: boolean }): Response {
	const includeDoneItem = options?.includeDoneItem ?? true;
	const includeResultDetails = options?.includeResultDetails ?? true;
	const completedItem = {
		type: "web_search_call",
		id: "ws_123",
		status: "completed",
		action: {
			type: "search",
			query: "latest docs",
			...(includeResultDetails ? { sources: [{ title: "Docs", url: "https://example.com/docs" }] } : {}),
		},
		...(includeResultDetails ? { results: [{
			type: "text_result",
			snippet: "citeturn0search0 Latest documentation",
			title: "Docs",
			url: "https://example.com/docs",
		}] } : {}),
	};
	const events = [
		{ type: "response.created", response: { id: "resp_web" } },
		{ type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_123", summary: [] } },
		{ type: "response.reasoning_summary_part.added", output_index: 0, summary_index: 0, part: { type: "summary_text", text: "" } },
		{ type: "response.reasoning_summary_text.delta", output_index: 0, summary_index: 0, delta: "Need current information" },
		{ type: "response.output_item.done", output_index: 0, item: { type: "reasoning", id: "rs_123", summary: [{ type: "summary_text", text: "Need current information" }] } },
		{ type: "response.output_item.added", output_index: 1, item: { type: "web_search_call", id: "ws_123", status: "in_progress" } },
		{ type: "response.web_search_call.in_progress", item_id: "ws_123", output_index: 1, sequence_number: 5 },
		{ type: "response.web_search_call.searching", item_id: "ws_123", output_index: 1, sequence_number: 6 },
		{ type: "response.web_search_call.completed", item_id: "ws_123", output_index: 1, sequence_number: 7 },
		...(includeDoneItem ? [{ type: "response.output_item.done", output_index: 1, item: completedItem }] : []),
		{ type: "response.output_item.added", output_index: 2, item: { type: "message", id: "msg_123", role: "assistant", status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", output_index: 2, content_index: 0, delta: "Final answer" },
		{ type: "response.output_item.done", output_index: 2, item: { type: "message", id: "msg_123", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Final answer", annotations: includeResultDetails ? [] : [
			{ type: "url_citation", title: "Docs", url: "https://example.com/docs", start_index: 0, end_index: 12 },
		] }] } },
		{
			type: "response.completed",
			response: {
				id: "resp_web",
				status: "completed",
				output: includeDoneItem ? [completedItem] : [],
				usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 } },
			},
		},
	];
	return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}
