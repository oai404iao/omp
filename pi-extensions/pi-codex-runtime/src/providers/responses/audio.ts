import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { supportsAudioInput, type AudioTarget, type AudioUse } from "../../capabilities.js";
import type { AudioContent, AudioMime } from "./types.js";

const maxUrl = 50 * 1024 ** 2;
const maxDecoded = 64 * 1024 ** 2;
export const audioFormats = { wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", webm: "audio/webm", ogg: "audio/ogg" } as const;
const demuxers = { "audio/mpeg": "mp3", "audio/mp4": "mov", "audio/webm": "matroska", "audio/ogg": "ogg" };
export class AudioError extends Error {}
function tooLarge(): never { throw new AudioError("audio_too_large: shorten the recording or start a new session."); }
function invalid(): never { throw new AudioError("Invalid or undecodable audio. Branch before the attachment or start a new session."); }
export function checkAudioSize(size: number, mime: AudioMime) {
	if (`data:${mime};base64,`.length + 4 * Math.ceil(size / 3) > maxUrl) tooLarge();
}

function wav(bytes: Buffer, streamedSize?: number) {
	const tag = (at: number) => bytes.toString("latin1", at, at + 4);
	if (tag(0) !== "RIFF" || tag(8) !== "WAVE" || (streamedSize === undefined && bytes.readUInt32LE(4) !== bytes.length - 8)) invalid();
	let frame = 0, rate = 0, decoded = 0;
	for (let i = 12; i + 8 <= bytes.length;) {
		const size = bytes.readUInt32LE(i + 4);
		const start = i + 8;
		if (tag(i) === "data" && streamedSize !== undefined) {
			decoded = streamedSize - start;
			break;
		}
		if (start + size > bytes.length) invalid();
		if (tag(i) === "fmt ") {
			if (frame || size < 16 || ![1, 0xfffe].includes(bytes.readUInt16LE(start))) invalid();
			if (bytes.readUInt16LE(start) === 0xfffe && (size < 40 || bytes.toString("hex", start + 24, start + 40) !== "0100000000001000800000aa00389b71")) invalid();
			const channels = bytes.readUInt16LE(start + 2), bits = bytes.readUInt16LE(start + 14);
			rate = bytes.readUInt32LE(start + 4);
			frame = channels * bits / 8;
			if (!channels || channels > 8 || ![8, 16, 24, 32].includes(bits) || !rate || rate > 384000
				|| frame !== bytes.readUInt16LE(start + 12) || rate * frame !== bytes.readUInt32LE(start + 8)) invalid();
		} else if (tag(i) === "data") {
			if (!frame || decoded) invalid();
			decoded = size;
		}
		i = start + size + (size % 2);
	}
	if (!decoded || !frame || decoded % frame) invalid();
	return { decoded, seconds: decoded / frame / rate };
}

// MOV may put its sample tables after the media data. Give FFmpeg a seekable,
// anonymous stdin without allowing it to open paths or creating a disk cache.
const seekableStdin = `
import os, shutil, sys
with os.fdopen(os.memfd_create("audio"), "w+b", buffering=0) as stream:
    shutil.copyfileobj(sys.stdin.buffer, stream)
    stream.seek(0)
    os.dup2(stream.fileno(), 0)
os.execv(sys.argv[1], sys.argv[1:])
`;

async function decode(bytes: Buffer, mime: keyof typeof demuxers, signal?: AbortSignal) {
	const tag = bytes.toString("latin1", 0, 12);
	const matches = mime === "audio/mpeg" ? tag.startsWith("ID3") || (bytes.readUInt16BE(0) & 0xffe0) === 0xffe0
		: mime === "audio/mp4" ? tag.slice(4, 8) === "ftyp"
		: mime === "audio/webm" ? bytes.readUInt32BE(0) === 0x1a45dfa3 && bytes.subarray(0, 256).includes("webm") : tag.startsWith("OggS");
	if (!matches) invalid();
	return new Promise<ReturnType<typeof wav>>((resolve, reject) => {
		const seek = mime === "audio/mp4";
		const child = spawn("/usr/bin/prlimit", ["--as=1073741824", "--cpu=15", "--core=0", "--",
			...(seek ? ["/usr/bin/python3", "-I", "-S", "-B", "-c", seekableStdin] : []),
			"/usr/bin/ffmpeg", "-nostdin", "-v", "error", "-xerror",
			"-max_alloc", "67108864", "-threads", "1", "-filter_threads", "1", "-protocol_whitelist", seek ? "fd" : "pipe", "-f", demuxers[mime],
			"-i", seek ? "fd:" : "pipe:0",
			// Map every stream so the single-stream PCM WAV muxer rejects video or extra tracks.
			"-map", "0", "-map_metadata", "-1", "-c", "copy", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1"],
			{ stdio: ["pipe", "pipe", "pipe"], env: {}, timeout: 20000, killSignal: "SIGKILL", signal });
		let total = 0;
		let decoderError = false;
		child.stderr.on("data", () => { decoderError = true; });
		let header = Buffer.alloc(0);
		child.stdin.on("error", () => child.kill("SIGKILL"));
		child.on("error", () => reject(new AudioError("Local audio decoder unavailable or cancelled.")));
		child.stdout.on("data", (chunk: Buffer) => {
			total += chunk.length;
			if (header.length < 1024) header = Buffer.concat([header, chunk.subarray(0, 1024 - header.length)]);
			if (total > maxDecoded + 1024) child.kill("SIGKILL");
		});
		child.on("close", code => {
			try {
				if (total > maxDecoded + 1024) tooLarge();
				if (code === 127 || code === 126) throw new AudioError("Local audio decoder unavailable.");
				if (code !== 0 || decoderError) invalid();
				resolve(wav(header, total));
			} catch (error) { reject(error); }
		});
		child.stdin.end(bytes);
	});
}

function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function isMime(value: unknown): value is AudioMime { return Object.values(audioFormats).some(mime => mime === value); }
export async function parseAudio(value: unknown, signal?: AbortSignal) {
	signal?.throwIfAborted();
	if (!record(value) || value.type !== "audio" || !isMime(value.mimeType) || typeof value.data !== "string") invalid();
	const { mimeType, data } = value;
	if (data.length + `data:${mimeType};base64,`.length > maxUrl) tooLarge();
	const bytes = Buffer.from(data, "base64");
	if (bytes.length < 12 || bytes.toString("base64") !== data) invalid();
	const stats = mimeType === "audio/wav" ? wav(bytes) : await decode(bytes, mimeType, signal);
	if (stats.seconds > 1200 || stats.decoded > maxDecoded) tooLarge();
	return { clip: { type: "audio", mimeType, data } satisfies AudioContent, ...stats, digest: createHash("sha256").update(bytes).digest("hex") };
}

interface Attachment { use: AudioUse; location: string; identity: string; url: string }
function attachments(body: unknown): Attachment[] {
	const found: Attachment[] = [];
	if (!record(body)) throw new AudioError("Expected a Responses request object.");
	if (body.type === "input_audio" || body.audio_url !== undefined || body.input_audio !== undefined) invalid();
	if (!Array.isArray(body.input)) {
		if (record(body.input)) invalid();
		return found;
	}
	function visit(value: unknown, path: (string | number)[]) {
		if (Array.isArray(value)) return value.forEach((v, i) => visit(v, [...path, i]));
		if (!record(value)) return;
		if (value.type === "input_audio" || value.type === "audio" || typeof value.audio_url === "string" || (value.input_audio !== undefined && value.type !== undefined)) {
			const [index, field, part] = path;
			if (path.length !== 3 || typeof index !== "number" || typeof part !== "number" || value.type !== "input_audio"
				|| typeof value.audio_url !== "string" || Object.keys(value).length !== 2) invalid();
			const item = input[index];
			const user = item.role === "user" && field === "content" && (item.type === undefined || item.type === "message");
			if (!user && (field !== "output" || item.role !== undefined || !["function_call_output", "custom_tool_call_output"].includes(item.type)
				|| typeof item.call_id !== "string" || !item.call_id)) invalid();
			found.push({ use: user ? "user" : "tool", location: `input[${index}].${field}[${part}]`,
				identity: JSON.stringify([item.type, item.call_id]), url: value.audio_url });
			return;
		}
		for (const [key, child] of Object.entries(value)) visit(child, [...path, key]);
	}
	const input = body.input;
	visit(input, []);
	return found;
}

export async function audioManifest(body: unknown, target: AudioTarget, signal?: AbortSignal) {
	const clips = [];
	const parsed = new Map<string, Awaited<ReturnType<typeof parseAudio>>>();
	let total = 0;
	const recordings = attachments(body);
	if (recordings.length && !supportsAudioInput(target)) throw new AudioError("Select a model with audio input or branch before the attachment.");
	for (const attachment of recordings) {
		const { url, location } = attachment;
		if (url.length > maxUrl) tooLarge();
		const prefix = /^data:(audio\/[a-z0-9]{1,12});base64,/.exec(url);
		if (!prefix) invalid();
		try {
			const audio = parsed.get(url) ?? await parseAudio({ type: "audio", mimeType: prefix[1], data: url.slice(prefix[0].length) }, signal);
			parsed.set(url, audio);
			clips.push({ ...attachment, digest: audio.digest, mimeType: audio.clip.mimeType });
			total += audio.decoded;
			if (total > maxDecoded) tooLarge();
		} catch (error) {
			if (error instanceof AudioError) throw new AudioError(`${safeLocation(location)}: ${error.message}`);
			throw error;
		}
	}
	return { clips, model: target.model.id, total };
}

type Manifest = Awaited<ReturnType<typeof audioManifest>>;

// The final converter adds prefixes, effort updates and normalized tool IDs.
export function bindAudioManifest(body: unknown, validated: Manifest): Manifest {
	const wire = attachments(body);
	if (wire.length !== validated.clips.length) invalid();
	return { ...validated, clips: validated.clips.map((clip, i) => {
		if (wire[i].use !== clip.use || wire[i].url !== clip.url) invalid();
		return { ...clip, ...wire[i] };
	}) };
}

export function checkAudioRequest(body: unknown, expected: Manifest) {
	const actual = attachments(body);
	if (expected.total > maxDecoded || actual.length !== expected.clips.length || actual.some(({ url, location, identity }, i) =>
		url !== expected.clips[i].url || location !== expected.clips[i].location || identity !== expected.clips[i].identity)
		|| (actual.length && (!record(body) || body.model !== expected.model || body.previous_response_id !== undefined))) {
		throw new AudioError("Audio request changed before transport.");
	}
}

// Pi also treats a standalone three-digit input index as an HTTP retry code.
export function safeLocation(path: string) {
	return path.replace(/\[(\d{3})\]/g, "[0$1]");
}

function audioErrorInfo(error: unknown) {
	let info = record(error) ? error : {};
	if (typeof info.responseBody === "string") {
		try { info = JSON.parse(info.responseBody)?.error ?? {}; } catch { info = {}; }
	}
	return info;
}

export function terminalAudioError(error: unknown): boolean {
	const { code } = audioErrorInfo(error);
	return typeof code === "string" && /^(audio_too_large|invalid_audio|unsupported_)/.test(code);
}

export function safeAudioError(error: unknown): AudioError {
	if (error instanceof AudioError) return error;
	const info = audioErrorInfo(error);
	if (info.code === "stream_read_error" && info.errorType === "upstream_error") {
		return Object.assign(new AudioError("Audio stream interrupted."), { code: info.code, errorType: info.errorType });
	}
	const status = record(error) && typeof error.status === "number"
		? `HTTP${terminalAudioError(info) && error.status >= 429 ? "" : " "}${error.status}: ` : "";
	const code = typeof info.code === "string" && /^(audio_too_large|invalid_audio|unsupported_(feature|endpoint|parameter|audio)|invalid_request_error|rate_limit_exceeded)$/.test(info.code) ? info.code : "audio_request_failed";
	const field = typeof info.param === "string" && /^input\[\d+\]\.(content|output)\[\d+\](\.audio_url)?$/.test(info.param) ? ` at ${safeLocation(info.param)}` : "";
	return new AudioError(`${status}${code}${field}${code === "audio_too_large" ? ": shorten the recording or start a new session." : ""}`);
}
