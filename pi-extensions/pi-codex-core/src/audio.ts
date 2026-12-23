import type { ExtensionContext, SessionContext } from "@earendil-works/pi-coding-agent";
import type { AudioContent, AudioEnvelope } from "@oai404iao/pi-codex-runtime/internal/providers/responses/types";

export async function prepareAudio(_ctx: ExtensionContext, _use: "user" | "tool", clips: AudioContent[], signal?: AbortSignal): Promise<AudioEnvelope> {
	signal?.throwIfAborted();
	return { kind: "omp.audio", v: 1, clips };
}

export async function createAudioMessage(ctx: ExtensionContext, clips: AudioContent[], question?: string, signal?: AbortSignal) {
	const details = await prepareAudio(ctx, "user", clips, signal);
	const content = question ? [{ type: "text" as const, text: question }] : [];
	content.push({ type: "text", text: `Audio attachments: ${clips.length}` });
	return { customType: "omp.audio.v1", display: true, content, details };
}

// Pi drops custom message details in convertToLlm. Keep the attachment on the projected user message.
export function projectAudio(messages: SessionContext["messages"]) {
	let projected: typeof messages | undefined;
	for (const [index, message] of messages.entries()) {
		if (message.role !== "custom" || message.customType !== "omp.audio.v1") continue;
		projected ??= messages.slice();
		const user = { role: "user" as const, timestamp: message.timestamp, content: message.content, ompAudio: message.details };
		projected[index] = user;
	}
	return projected ?? messages;
}
