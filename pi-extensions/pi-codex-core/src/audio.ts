import type { Api, Context, Model } from "@earendil-works/pi-ai";
import type { ExtensionContext, SessionContext } from "@earendil-works/pi-coding-agent";
import { supportsAudioInput, type AudioTarget, type AudioUse } from "@oai404iao/pi-codex-runtime/internal/capabilities";
import { knownEndpointModel } from "@oai404iao/pi-codex-runtime/internal/endpoint-state";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { convertResponsesMessages } from "@oai404iao/pi-codex-runtime/internal/providers/responses/messages";
import { AudioError, audioManifest, safeLocation } from "@oai404iao/pi-codex-runtime/internal/providers/responses/audio";
import type { AudioContext, AudioEnvelope } from "@oai404iao/pi-codex-runtime/internal/providers/responses/types";

export function audioTarget(ctx: ExtensionContext) {
	const sessionId = ctx.sessionManager.getSessionId();
	const model = knownEndpointModel(ctx.model ?? {}, sessionId);
	return { model, settings: loadModelSettings(model, ctx.cwd, undefined, sessionId) };
}

function envelope(value: unknown, content: unknown, index: number): AudioEnvelope {
	const details = value as Partial<AudioEnvelope> | undefined;
	if (details?.kind !== "omp.audio" || details.v !== 1 || !Array.isArray(details.clips) || !details.clips.length
		|| !Array.isArray(content) || content.at(-1)?.type !== "text"
		|| !details.clips.every(c => c?.type === "audio" && typeof c.data === "string" && typeof c.mimeType === "string")) {
		throw new AudioError(`Invalid audio in ${safeLocation(`message[${index}]`)}. Branch before the attachment or start a new session.`);
	}
	return { kind: details.kind, v: details.v, clips: details.clips };
}

type Messages = SessionContext["messages"];
function source(message: Messages[number]): AudioUse | undefined {
	if (message.role === "custom" && message.customType?.startsWith("omp.audio.")) return "user";
	if (message.role === "user" && "ompAudio" in message) return "user";
	if (message.role !== "toolResult" || message.toolName !== "read_audio" || message.isError) return;
	const details = message.details;
	if (!details || typeof details !== "object" || Array.isArray(details)) return;
	if ("kind" in details) return details.kind === "omp.audio" ? "tool" : undefined;
	if ("v" in details && typeof details.v === "number" && Array.isArray(details.clips)
		&& details.clips.some(clip => clip?.type === "audio" && typeof clip.data === "string" && typeof clip.mimeType === "string")) return "tool";
}

export function hasAudio(messages: Messages) {
	return messages.some(message => source(message) || (message.role === "assistant" && message.content.some(block =>
		block.type === "thinking" && block.thinkingSignature?.includes('"input_audio"')))
		|| ((message.role === "user" || message.role === "toolResult") && Array.isArray(message.content)
			&& message.content.some(block => String(block.type) === "audio")));
}

export function projectAudio(messages: Messages, ctx: ExtensionContext): Messages {
	if (!messages.some(source)) return messages;
	if (!supportsAudioInput(audioTarget(ctx))) throw new AudioError("Select a model with audio input, branch before the attachment or start a new session.");
	return messages.map((message, index) => {
		if (!source(message)) return message;
		if (message.role === "custom") {
			if (message.customType !== "omp.audio.v1") throw new AudioError(`Unsupported audio version in ${safeLocation(`message[${index}]`)}. Branch before this attachment.`);
			const ompAudio = envelope(message.details, message.content, index);
			return { role: "user" as const, timestamp: message.timestamp, content: message.content, ompAudio };
		}
		if (message.role === "toolResult") envelope(message.details, message.content, index);
		return message;
	});
}

export function validateAudioContext(context: Context, target: Omit<AudioTarget, "model"> & { model: Model<Api> }, signal?: AbortSignal) {
	const { model } = target;
	const input = hasAudio(context.messages)
		? convertResponsesMessages(model, consumeAudio(context), new Set([model.provider]), { includeSystemPrompt: false }) : [];
	return audioManifest({ input }, target, signal);
}

export function consumeAudio(context: Context): AudioContext {
	return { ...context, messages: context.messages.map((message, index) => {
		if (message.role === "user" && "ompAudio" in message) {
			const { ompAudio, ...user } = message;
			const { clips } = envelope(ompAudio, user.content, index);
			if (Array.isArray(user.content)) return { ...user, content: [...user.content.slice(0, -1), ...clips] };
		}
		if (message.role === "toolResult" && source(message) && !message.content.some(c => String(c.type) === "audio")) {
			const { details, ...tool } = message;
			const { clips } = envelope(details, tool.content, index);
			return { ...tool, content: [...tool.content.slice(0, -1), ...clips] };
		}
		return message;
	}) };
}
