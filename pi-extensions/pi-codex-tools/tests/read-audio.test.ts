import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readAudioFile } from "../src/read-audio.js";

test("workspace reader checks the opened file, limits input and honors cancellation", { skip: process.platform !== "linux" }, async t => {
	const dir = mkdtempSync(join(tmpdir(), "audio-reader-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const root = join(dir, "workspace");
	mkdirSync(root);
	const file = join(root, "recording.wav");
	writeFileSync(file, "fixture");
	assert.deepEqual(await readAudioFile(root, "recording.wav"), { type: "audio", data: "Zml4dHVyZQ==", mimeType: "audio/wav" });
	writeFileSync(join(dir, "outside.wav"), "outside");
	symlinkSync("../outside.wav", join(root, "escape.wav"));
	await assert.rejects(readAudioFile(root, "escape.wav"), /trusted workspace/);
	await assert.rejects(readAudioFile(root, "//server/share/audio.wav"), /trusted workspace/);
	await assert.rejects(readAudioFile(root, "recording.wav", AbortSignal.abort()), { name: "AbortError" });
	truncateSync(file, 40 * 1024 ** 2);
	await assert.rejects(readAudioFile(root, "recording.wav"), /audio_too_large/);
});
