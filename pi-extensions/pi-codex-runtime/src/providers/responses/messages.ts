import { type Api, type Model } from "@earendil-works/pi-ai";
import { type ResponseInput } from "openai/resources/responses/responses.js";
import { transformMessages } from "./history.js";
import { isImageGenerationCallBlock, sanitizeImageGenerationCallItem } from "./items.js";
import { decodeWebSearchActivityTextSignature, isWebSearchActivityTextSignature, parseTextSignature } from "./signatures.js";
import { sanitizeSurrogates, shortHash } from "./text.js";
import { wireToolIdentity } from "./tool-identity.js";
import type { AudioEnvelope, AudioContext, ConvertResponsesMessagesOptions, InputPart, InternalAssistantContent, Message, ResponsesInput } from "./types.js";
import { grammarToolInput } from "./sampling.js";

const omittedAudio = () => ({ type: "input_text", text: "(audio omitted: model does not support audio)" } as const);

function withAudioAttachments(content: InputPart[], envelope: AudioEnvelope | undefined, role: "user" | "toolResult") {
	if (envelope?.kind !== "omp.audio" || envelope.v !== 1) return;
	const { clips } = envelope;
	if (!Array.isArray(clips)) return;
	const validClips = clips.filter(clip => clip?.type === "audio"
		&& typeof clip.data === "string" && clip.data.length > 0
		&& typeof clip.mimeType === "string" && clip.mimeType.length > 0);
	if (!validClips.length) return;
	const tail = content.at(-1);
	const placeholder = role === "user" ? `Audio attachments: ${clips.length}`
		: clips.length === 1 ? `Audio attachment (${clips[0].mimeType})` : undefined;
	return [...(tail?.type === "text" && tail.text === placeholder ? content.slice(0, -1) : content), ...validClips];
}

function encodeInputPart(item: InputPart, audioInput: boolean) {
	switch (item.type) {
		case "text": return { type: "input_text", text: sanitizeSurrogates(item.text) } as const;
		case "audio":
			if (!audioInput) return omittedAudio();
			return { type: "input_audio", audio_url: `data:${item.mimeType};base64,${item.data}` } as const;
		default: return { type: "input_image", detail: "auto", image_url: `data:${item.mimeType};base64,${item.data}` } as const;
	}
}

export function convertResponsesMessages<TApi extends Api>(
	model: Model<TApi>,
	context: AudioContext,
	allowedToolCallProviders: ReadonlySet<string>,
	options?: ConvertResponsesMessagesOptions,
): ResponsesInput {
	const messages: ResponsesInput = [];
	const audioInput = options?.audioInput ?? false;
	const encode = (item: InputPart) => encodeInputPart(item, audioInput);
	const customCalls = new Map<string, boolean>();
	const normalizeIdPart = (part: string) => {
		const sanitized = part.replace(/[^a-zA-Z0-9_-]/g, "_");
		const normalized = sanitized.length > 64 ? sanitized.slice(0, 64) : sanitized;
		return normalized.replace(/_+$/, "");
	};
	const buildForeignResponsesItemId = (itemId: string, prefix: "fc_" | "ctc_") => {
		const normalized = `${prefix}${shortHash(itemId)}`;
		return normalized.length > 64 ? normalized.slice(0, 64) : normalized;
	};
	const normalizeToolCallId = (id: string, _targetModel: Model<TApi>, source: Extract<Message, { role: "assistant" }>) => {
		if (!allowedToolCallProviders.has(model.provider)) return normalizeIdPart(id);
		if (!id.includes("|")) return normalizeIdPart(id);
		const [callId, itemId] = id.split("|");
		const normalizedCallId = normalizeIdPart(callId);
		const isForeignToolCall = source.provider !== model.provider || source.api !== model.api;
		const itemPrefix = itemId?.startsWith("ctc_") ? "ctc_" : "fc_";
		let normalizedItemId = isForeignToolCall ? buildForeignResponsesItemId(itemId ?? "", itemPrefix) : normalizeIdPart(itemId ?? "");
		if (!normalizedItemId.startsWith(itemPrefix)) normalizedItemId = normalizeIdPart(`${itemPrefix}${normalizedItemId}`);
		return `${normalizedCallId}|${normalizedItemId}`;
	};

	const transformedMessages = transformMessages(context.messages, model as Model<Api>, normalizeToolCallId as never);
	const includeSystemPrompt = options?.includeSystemPrompt ?? true;
	if (includeSystemPrompt && context.systemPrompt) {
		messages.push({ role: model.reasoning ? "developer" : "system", content: sanitizeSurrogates(context.systemPrompt) });
	}

	let msgIndex = 0;
	let establishedEffort: string | undefined;
	const appendEffort = (effort: string): void => {
		if (effort === establishedEffort) return;
		messages.push({ type: "configuration_update", reasoning: { effort } } as ResponseInput[number]);
		establishedEffort = effort;
	};
	for (const msg of transformedMessages) {
		if (msg.role === "user") {
			if (typeof msg.content === "string") {
				messages.push({ role: "user", content: [{ type: "input_text", text: sanitizeSurrogates(msg.content) }] });
			} else {
				const attached = audioInput && withAudioAttachments(msg.content, msg.ompAudio, msg.role);
				const content = (attached || msg.content).map(encode);
				if (content.length > 0) messages.push({ role: "user", content });
			}
		} else if (msg.role === "assistant") {
			const output: ResponseInput = [];
			const isSameModel = msg.model === model.id && msg.provider === model.provider && msg.api === model.api;
			const recordedEffort = msg.providerThinkingLevel;
			if (options?.configurationUpdateEffort !== undefined && isSameModel && recordedEffort !== undefined) appendEffort(recordedEffort);
			const isDifferentModel = msg.model !== model.id && msg.provider === model.provider && msg.api === model.api;
			let assistantBlockIndex = 0;
			for (const block of msg.content as InternalAssistantContent[]) {
				if (isImageGenerationCallBlock(block)) {
					const imageGenerationCall = sanitizeImageGenerationCallItem(block.item);
					if (imageGenerationCall) output.push(imageGenerationCall as ResponseInput[number]);
				} else if (block.type === "thinking") {
					if (!block.thinkingSignature) continue;
					const item = JSON.parse(block.thinkingSignature);
					if (!audioInput && item?.role === "user" && Array.isArray(item.content)) {
						item.content = item.content.map((part: { type?: string }) => part?.type === "input_audio" ? omittedAudio() : part);
					}
					output.push(item);
				} else if (block.type === "text") {
					if (isWebSearchActivityTextSignature(block.textSignature)) {
						const webSearchItem = isSameModel
							? decodeWebSearchActivityTextSignature(block.textSignature)
							: undefined;
						if (webSearchItem) output.push(webSearchItem as unknown as ResponseInput[number]);
						continue;
					}
					const parsedSignature = parseTextSignature(block.textSignature);
					if (isSameModel && parsedSignature?.item) {
						output.push(parsedSignature.item as ResponseInput[number]);
						assistantBlockIndex++;
						continue;
					}
					let msgId = parsedSignature?.id ?? `msg_${msgIndex}_${assistantBlockIndex}`;
					if (msgId.length > 64) msgId = `msg_${shortHash(msgId)}`;
					output.push({
						type: "message",
						role: "assistant",
						content: [{ type: "output_text", text: sanitizeSurrogates(block.text), annotations: [] }],
						status: "completed",
						id: msgId,
						...(parsedSignature?.phase ? { phase: parsedSignature.phase } : {}),
					});
					assistantBlockIndex++;
				} else if (block.type === "toolCall") {
					const [callId, itemIdRaw] = block.id.split("|");
					const property = options?.grammarToolInputProperties?.get(block.name);
					const declared = options?.grammarToolInputProperties !== undefined && context.tools?.some((tool) => tool.name === block.name);
					const custom = property !== undefined || (!declared && itemIdRaw?.startsWith("ctc_") === true && typeof block.arguments.input === "string");
					customCalls.set(callId, custom);
					let itemId: string | undefined = itemIdRaw;
					if (isDifferentModel && (itemId?.startsWith("fc_") || itemId?.startsWith("ctc_"))) itemId = undefined;
					if (!custom && itemId?.startsWith("ctc_")) itemId = undefined;
					if (custom && itemId?.startsWith("fc_")) itemId = undefined;
					const wireIdentity = wireToolIdentity(block.name, block.thoughtSignature);
					if (custom) {
						output.push({
							type: "custom_tool_call",
							...(itemId ? { id: itemId } : {}),
							call_id: callId,
							name: wireIdentity.name,
							...(wireIdentity.namespace ? { namespace: wireIdentity.namespace } : {}),
							input: sanitizeSurrogates(grammarToolInput(block.name, block.arguments, property ?? "input")),
						} as ResponseInput[number]);
					} else {
						output.push({
							type: "function_call",
							...(itemId ? { id: itemId } : {}),
							call_id: callId,
							name: wireIdentity.name,
							...(wireIdentity.namespace ? { namespace: wireIdentity.namespace } : {}),
							arguments: JSON.stringify(block.arguments),
						} as ResponseInput[number]);
					}
				}
			}
			if (output.length > 0) messages.push(...output);
		} else if (msg.role === "toolResult") {
			const text: string[] = [];
			let hasImages = false;
			let hasAudio = false;
			for (const part of msg.content) {
				if (part.type === "text") text.push(part.text);
				if (part.type === "image") hasImages = true;
				if (part.type === "audio") hasAudio = true;
			}
			const textResult = text.join("\n");
			const hasText = textResult.length > 0;
			const [callId, itemId] = msg.toolCallId.split("|");
			const supportsToolResultImages = hasImages && model.input.includes("image");
			let originalCallUsesContentItems = false;
			for (let index = msgIndex - 1; index >= 0; index--) {
				const previous = context.messages[index];
				if (previous?.role !== "assistant") continue;
				const originalCall = previous.content.find((block) =>
					block.type === "toolCall" && block.id.split("|")[0] === callId);
				if (originalCall?.type === "toolCall") {
					originalCallUsesContentItems = wireToolIdentity(
						originalCall.name,
						originalCall.thoughtSignature,
					).namespace === "web";
					break;
				}
			}
			const usesContentItems = supportsToolResultImages || (originalCallUsesContentItems && !msg.isError);
			const audioContent = msg.toolName === "read_audio" && !msg.isError && (hasAudio ? msg.content
				: audioInput && withAudioAttachments(msg.content, msg.details as AudioEnvelope | undefined, msg.role));
			const output = audioContent ? audioContent.map(encode) : usesContentItems
				? [
						...(hasText ? [{ type: "input_text" as const, text: sanitizeSurrogates(textResult) }] : []),
						...(supportsToolResultImages
							? msg.content
									.filter((block) => block.type === "image")
									.map((block) => ({
										type: "input_image" as const,
										detail: "auto" as const,
										image_url: `data:${block.mimeType};base64,${block.data}`,
									}))
							: []),
						...(!hasText && !supportsToolResultImages
							? [{ type: "input_text" as const, text: "(see attached image)" }]
							: []),
					]
				: sanitizeSurrogates(hasText ? textResult : "(see attached image)");
			messages.push({
				type: (customCalls.get(callId) ?? (options?.grammarToolInputProperties?.has(msg.toolName) || itemId?.startsWith("ctc_"))) ? "custom_tool_call_output" : "function_call_output",
				call_id: callId,
				output,
			});
		}
		msgIndex++;
	}
	if (options?.configurationUpdateEffort !== undefined) appendEffort(options.configurationUpdateEffort);

	return messages;
}
