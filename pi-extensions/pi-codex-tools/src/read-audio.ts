import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { addPackageTool, ensureCodexServices } from "@oai404iao/pi-codex-runtime";
import { supportsAudioInput } from "@oai404iao/pi-codex-runtime/internal/capabilities";
import { knownEndpointModel } from "@oai404iao/pi-codex-runtime/internal/endpoint-state";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { audioFormats, AudioError, checkAudioSize } from "@oai404iao/pi-codex-runtime/internal/providers/responses/audio";
import { ownsRegisteredTool } from "@oai404iao/pi-codex-runtime/internal/tool-activation";

export async function readAudioFile(cwd: string, path: string, signal?: AbortSignal) {
	signal?.throwIfAborted();
	const extension = extname(path).slice(1).toLowerCase();
	if (!Object.hasOwn(audioFormats, extension)) throw new AudioError("Unsupported audio file format.");
	const mimeType = audioFormats[extension as keyof typeof audioFormats];
	const denied = new AudioError("Expected a readable regular audio file inside the trusted workspace.");
	if (process.platform !== "linux" || /^(?:\/\/|[a-z]+:)|\\/i.test(path)) throw denied;
	const root = await realpath(cwd);
	if (root === "/") throw denied;
	const file = await realpath(resolve(root, path));
	const rel = relative(root, file);
	if (rel.startsWith("../") || isAbsolute(rel) || rel === "..") throw denied;
	const prior = await stat(file);
	if (!prior.isFile() || !prior.size) throw denied;
	checkAudioSize(prior.size, mimeType);
	const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const opened = await handle.stat();
		if (!opened.isFile() || opened.dev !== prior.dev || opened.ino !== prior.ino || opened.size !== prior.size
			|| await realpath(`/proc/self/fd/${handle.fd}`) !== file) throw denied;
		const bytes = Buffer.alloc(opened.size + 1);
		let offset = 0;
		while (offset < bytes.length) {
			signal?.throwIfAborted();
			const { bytesRead } = await handle.read(bytes, offset, Math.min(65536, bytes.length - offset));
			if (!bytesRead) break;
			offset += bytesRead;
		}
		if (offset !== opened.size) throw denied;
		return { type: "audio" as const, mimeType, data: bytes.toString("base64", 0, offset) };
	} finally { await handle.close(); }
}

function audioTarget(ctx: ExtensionContext) {
	const sessionId = ctx.sessionManager.getSessionId();
	const model = knownEndpointModel(ctx.model ?? {}, sessionId);
	return { model, settings: loadModelSettings(model, ctx.cwd, undefined, sessionId) };
}

export function registerReadAudio(pi: ExtensionAPI) {
	const broker = ensureCodexServices(pi);
	if (!broker.claim("package:read-audio")) return;
	const activate = (ctx: ExtensionContext) => {
		if (process.platform !== "linux" || !ctx.model || !ctx.isProjectTrusted?.() || !broker.engine?.prepareAudio
			|| broker.tools.has("read_audio") || pi.getAllTools().some(tool => tool.name === "read_audio")) return;
		const target = audioTarget(ctx);
		if (!target.settings.readAudio || !supportsAudioInput(target)) return;
		const parameters = Type.Object({ path: Type.String() }, { additionalProperties: false });
		const description = "Read a local workspace audio recording for native model listening (wav, mp3, m4a, webm, ogg).";
		const selection = pi.getActiveTools();
		broker.ownedTools.set("read_audio", { parameters, description });
		addPackageTool(broker, "read_audio", () => pi.registerTool({
			name: "read_audio", label: "Read audio", parameters, description, exposure: "model-only", executionMode: "sequential", annotations: { readOnlyHint: true },
			async execute(_id, { path }, signal, _update, ctx) {
				try {
					const { model, settings } = audioTarget(ctx);
					if (!ctx.isProjectTrusted() || !settings.readAudio || !broker.engine?.prepareAudio || !broker.engine.supports(model)
						|| !ownsRegisteredTool(pi, broker, "read_audio") || !supportsAudioInput({ model, settings })) throw new AudioError("read_audio is not authorized.");
					const clip = await readAudioFile(ctx.cwd, path, signal);
					signal?.throwIfAborted();
					const details = await broker.engine.prepareAudio(ctx, "tool", [clip], signal);
					return { content: [{ type: "text", text: `Audio attachment (${clip.mimeType})` }], details };
				} catch (error) {
					signal?.throwIfAborted();
					return { content: [{ type: "text", text: error instanceof AudioError ? error.message : "Cannot read workspace audio." }], details: {}, isError: true };
				}
			},
		}));
		broker.sync(ctx, true, selection);
	};
	pi.on("session_start", (_event, ctx) => activate(ctx));
	pi.on("model_select", (_event, ctx) => activate(ctx));
	broker.onConfigChange("read-audio", activate);
}
