import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseAudio } from "../src/providers/responses/audio.js";

const ffmpeg = "/usr/bin/ffmpeg";
const available = process.platform === "linux" && [ffmpeg, "/usr/bin/prlimit", "/usr/bin/python3"].every(path => existsSync(path));

test("decoder accepts tail-index M4A and rejects mixed or incomplete WebM", { skip: !available }, async t => {
	const dir = mkdtempSync(join(tmpdir(), "audio-decoder-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const synth = (name: string, ...args: string[]) => {
		const path = join(dir, name);
		execFileSync(ffmpeg, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=duration=12", ...args, path]);
		return readFileSync(path);
	};
	const m4a = synth("tone.m4a");
	assert.ok(m4a.indexOf("moov") > 65536);
	const data = m4a.toString("base64");
	const audio = await parseAudio({ type: "audio", mimeType: "audio/mp4", data });
	assert.equal(audio.clip.data, data);
	assert.ok(Math.abs(audio.seconds - 12) < 0.1);
	const webm = (bytes: Buffer) => parseAudio({ type: "audio", mimeType: "audio/webm", data: bytes.toString("base64") });
	const tone = synth("tone.webm");
	assert.ok((await webm(tone)).seconds > 11);
	await assert.rejects(webm(tone.subarray(0, tone.length / 2)), /Invalid/);
	const mixed = synth("mixed.webm", "-f", "lavfi", "-i", "color=size=16x16:duration=1", "-shortest", "-c:v", "libvpx");
	await assert.rejects(webm(mixed), /Invalid/);
});
