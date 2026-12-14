import type {  Api, Model } from "@earendil-works/pi-ai";
import { NATIVE_COMPACTION_DETAILS_KIND } from "@oai404iao/pi-codex-core/internal/native-compaction";

export const model = {
	provider: "openai",
	api: "openai-responses",
	id: "gpt-5.5",
	input: ["text"],
	reasoning: true,
	contextWindow: 400_000,
	maxTokens: 16_384,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
} as Model<Api>;

export function usage() {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

export function assistant(content: any[], timestamp: number) {
	return {
		role: "assistant",
		api: model.api,
		provider: model.provider,
		model: model.id,
		content,
		usage: usage(),
		stopReason: "stop",
		timestamp,
	} as any;
}

export function messageEntry(id: string, parentId: string | null, message: any) {
	return {
		type: "message",
		id,
		parentId,
		timestamp: new Date(message.timestamp ?? 0).toISOString(),
		message,
	} as any;
}

export function compactionEntry(
	mode: "responses" | "responses-compact" | "responses-context-management",
	output: unknown[],
	detailOverrides: Record<string, unknown> = {},
) {
	return {
		type: "compaction",
		id: "compact1",
		parentId: "old1",
		timestamp: new Date(5).toISOString(),
		summary: "placeholder",
		firstKeptEntryId: "old1",
		tokensBefore: 100,
		details: {
			kind: NATIVE_COMPACTION_DETAILS_KIND,
			version: mode === "responses-context-management" ? 1 : 3,
			mode,
			provider: model.provider,
			model: model.id,
			api: model.api,
			output,
			...detailOverrides,
		},
	} as any;
}

export const item = { type: "compaction", encrypted_content: "opaque-encrypted-state" };
export const marker = {
	type: "thinking",
	thinking: "",
	thinkingSignature: JSON.stringify(item),
	redacted: true,
};
