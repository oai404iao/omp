import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { Type } from "typebox";
import { createReadTool, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { addPackageTool, ensureCodexServices } from "@oai404iao/pi-codex-runtime";
import { supportsAudioInput } from "@oai404iao/pi-codex-runtime/internal/capabilities";
import { knownEndpointModel } from "@oai404iao/pi-codex-runtime/internal/endpoint-state";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { ownsRegisteredTool } from "@oai404iao/pi-codex-runtime/internal/tool-activation";

const audioFormats = { wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", webm: "audio/webm", ogg: "audio/ogg" } as const;

export async function readAudioFile(cwd: string, path: string, signal?: AbortSignal) {
	signal?.throwIfAborted();
	if (!path) throw new Error("Empty path: provide a local audio file.");
	let file: string | undefined;
	const read = createReadTool(cwd, { operations: {
		access: absolute => access(absolute, constants.R_OK),
		async readFile(absolute) {
			file = absolute;
			// Pi only needs to resolve and check the path. Keep audio out of its text renderer.
			return Buffer.alloc(0);
		},
	} });
	await read.execute("read_audio", { path }, signal);
	if (!file) throw new Error("Could not resolve audio file path.");
	const prior = await stat(file);
	if (prior.isDirectory()) throw new Error("Expected an audio file, got a directory.");
	if (!prior.isFile()) throw new Error("Expected a regular audio file.");
	const extension = extname(file).slice(1).toLowerCase();
	if (!Object.hasOwn(audioFormats, extension)) throw new Error("Unsupported audio file format.");
	const mimeType = audioFormats[extension as keyof typeof audioFormats];
	const data = await readFile(file, { encoding: "base64", signal });
	if (!data) throw new Error("Empty audio file.");
	return { type: "audio" as const, mimeType, data };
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
		if (!ctx.model || !broker.engine?.prepareAudio
			|| broker.tools.has("read_audio") || pi.getAllTools().some(tool => tool.name === "read_audio")) return;
		const target = audioTarget(ctx);
		if (!target.settings.readAudio || !supportsAudioInput(target)) return;
		const parameters = Type.Object({ path: Type.String() }, { additionalProperties: false });
		const description = "Read a local audio file using the same paths as read (WAV, MP3, M4A, WebM or Ogg).";
		const selection = pi.getActiveTools();
		broker.ownedTools.set("read_audio", { parameters, description });
		addPackageTool(broker, "read_audio", () => pi.registerTool({
			name: "read_audio", label: "Read audio", parameters, description, exposure: "model-only", executionMode: "sequential", annotations: { readOnlyHint: true },
			async execute(_id, { path }, signal, _update, ctx) {
				const { model, settings } = audioTarget(ctx);
				if (!settings.readAudio || !broker.engine?.prepareAudio || !broker.engine.supports(model)
					|| !ownsRegisteredTool(pi, broker, "read_audio") || !supportsAudioInput({ model, settings })) throw new Error("read_audio is not authorized.");
				const clip = await readAudioFile(ctx.cwd, path, signal);
				const details = await broker.engine.prepareAudio(ctx, "tool", [clip], signal);
				return { content: [{ type: "text", text: `Audio attachment (${clip.mimeType})` }], details };
			},
		}));
		broker.sync(ctx, true, selection);
	};
	pi.on("session_start", (_event, ctx) => activate(ctx));
	pi.on("model_select", (_event, ctx) => activate(ctx));
	broker.onConfigChange("read-audio", activate);
}
