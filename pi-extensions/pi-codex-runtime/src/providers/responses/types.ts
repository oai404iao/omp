import type { AssistantMessage } from "@earendil-works/pi-ai";
import { type Context, type Usage } from "@earendil-works/pi-ai";
import type { GrammarInputBuffer } from "./sampling.js";

type MessageRole = Context["messages"][number]["role"];

type PiMessage = Context["messages"][number];
export type AudioMime = "audio/wav" | "audio/mpeg" | "audio/mp4" | "audio/webm" | "audio/ogg";
export type AudioContent = { type: "audio"; data: string; mimeType: AudioMime };
export type InputPart = import("@earendil-works/pi-ai").TextContent | import("@earendil-works/pi-ai").ImageContent | AudioContent;
export type Message = Exclude<PiMessage, { role: "user" | "toolResult" }>
	| (Omit<Extract<PiMessage, { role: "user" }>, "content"> & { ompAudio?: AudioEnvelope; content: string | InputPart[] })
	| (Omit<Extract<PiMessage, { role: "toolResult" }>, "content"> & { content: InputPart[] });
export type AudioContext = Omit<Context, "messages"> & { messages: Message[] };
export type AudioWire = { type: "input_audio"; audio_url: string };
type WirePart = AudioWire | { type: "input_text"; text: string } | { type: "input_image"; detail: "auto"; image_url: string };
export type ResponsesInput = Array<import("openai/resources/responses/responses.js").ResponseInput[number]
	| { role: "user"; content: WirePart[] }
	| { type: "function_call_output" | "custom_tool_call_output"; call_id: string; output: WirePart[] | string }>;

export interface ImageGenerationCallItem {
	type: "image_generation_call";
	id: string;
	status: string;
	result: string | null;
	revised_prompt?: string;
}

export interface ImageGenerationCallBlock {
	type: "image_generation_call";
	item: ImageGenerationCallItem;
}

export interface ReplayableWebSearchCallItem {
	type: "web_search_call";
	id: string;
	status: "completed";
	action: Record<string, unknown>;
	results?: Array<Record<string, unknown>>;
}

export interface CitationSource {
	url: string;
	title?: string;
}

export interface WebSearchCitationSource extends CitationSource {
	refId: string;
}

export type ReplayableResponseMessageContent =
	| { type: "output_text"; text: string; annotations: Array<Record<string, unknown>> }
	| { type: "refusal"; refusal: string };

export interface ReplayableResponseMessageItem {
	type: "message";
	id: string;
	role: "assistant";
	status: "completed";
	content: ReplayableResponseMessageContent[];
	phase?: TextSignaturePhase;
}

export type InternalAssistantContent = Extract<Message, { role: "assistant" }>["content"][number] | ImageGenerationCallBlock;

export interface OpenAIResponsesStreamOptions {
	grammarToolInputProperties?: ReadonlyMap<string, string>;
	serviceTier?: string;
	resolveServiceTier?: (
		responseServiceTier: string | null | undefined,
		requestServiceTier: string | undefined,
	) => string | undefined;
	applyServiceTierPricing?: (usage: Usage, serviceTier: string | undefined) => void;
	webSearchCitationSources?: ReadonlyArray<WebSearchCitationSource>;
	historicalCitationSources?: ReadonlyArray<CitationSource>;
}

export type TextSignaturePhase = "commentary" | "final_answer";

export interface ConvertResponsesMessagesOptions {
	audioInput?: boolean;
	includeSystemPrompt?: boolean;
	grammarToolInputProperties?: ReadonlyMap<string, string>;
	configurationUpdateEffort?: string;
}

export interface ConvertResponsesToolsOptions {
	strict?: boolean | null;
	supportsOpenAIGrammarTools?: boolean;
}

export type ThinkingBlock = Extract<AssistantMessage["content"][number], { type: "thinking" }>;

export type TextBlock = Extract<AssistantMessage["content"][number], { type: "text" }>;

export type ToolCallBlock = Extract<AssistantMessage["content"][number], { type: "toolCall" }> & { partialJson?: string; partialInput?: string };

export type ReasoningState = {
	kind: "reasoning";
	blockIndex: number;
	block: ThinkingBlock;
	summaryParts: Map<number, { text: string }>;
};

export type MessagePartState = { type: "output_text" | "refusal"; text: string; annotations?: unknown[] };

export type MessageState = {
	kind: "message";
	blockIndex: number;
	block: TextBlock;
	parts: Map<number, MessagePartState>;
};

export type FunctionCallState = {
	kind: "function_call";
	blockIndex: number;
	block: ToolCallBlock;
};

export type CustomToolCallState = {
	kind: "custom_tool_call";
	blockIndex: number;
	block: ToolCallBlock;
	itemId: string;
	sourceItemId?: string;
	callId: string;
	input: string;
	inputJson?: GrammarInputBuffer;
};

export type OutputState = ReasoningState | MessageState | FunctionCallState | CustomToolCallState;

export type AudioEnvelope = { kind: "omp.audio"; v: 1; clips: AudioContent[] };
