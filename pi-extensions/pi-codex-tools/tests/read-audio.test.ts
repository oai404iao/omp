import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createReadTool } from "@earendil-works/pi-coding-agent";
import { readAudioFile } from "../src/read-audio.js";

test("audio follows Pi read paths to external Herdr attachments", async t => {
	const dir = mkdtempSync(join(tmpdir(), "audio-reader-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const root = join(dir, "workspace");
	mkdirSync(root);
	const attachments = join(dir, "Herdr", "attachments");
	mkdirSync(attachments, { recursive: true });
	const file = join(attachments, "voice memo.wav");
	writeFileSync(file, "fixture");
	const url = pathToFileURL(file).href;
	const paths = [file, `@${file}`, url, `@${url}`, relative(root, file), file.replace(" ", "\u00a0")];
	const read = createReadTool(root);
	for (const path of paths) {
		const result = await read.execute("reference", { path });
		assert.equal(result.content[0]?.type, "text");
		assert.equal(result.content[0].text, "fixture");
		assert.deepEqual(await readAudioFile(root, path), { type: "audio", data: "Zml4dHVyZQ==", mimeType: "audio/wav" });
	}
});

test("audio follows external symlinks, home paths and local names with colons", { skip: process.platform === "win32" }, async t => {
	const dir = mkdtempSync(join(tmpdir(), "audio-reader-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const root = join(dir, "workspace");
	mkdirSync(root);
	const file = join(dir, "outside.wav");
	writeFileSync(file, "fixture");
	const name = "meeting-2026-08-03T12:34:56.wav";
	symlinkSync(file, join(root, name));
	for (const path of [name, `~/${relative(homedir(), file)}`]) {
		const result = await createReadTool(root).execute("reference", { path });
		assert.equal(result.content[0]?.type, "text");
		assert.equal(result.content[0].text, "fixture");
		assert.equal((await readAudioFile(root, path)).data, "Zml4dHVyZQ==");
	}
});

test("audio distinguishes file errors, limits input and honors cancellation", async t => {
	const root = mkdtempSync(join(tmpdir(), "audio-reader-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const file = join(root, "recording.wav");
	await assert.rejects(readAudioFile(root, ""), /empty path/i);
	await assert.rejects(readAudioFile(root, "https://example.invalid/a.wav"), /ENOENT/);
	await assert.rejects(readAudioFile(root, root), /directory/i);
	await assert.rejects(readAudioFile(root, file), /ENOENT/);
	writeFileSync(file, "");
	await assert.rejects(readAudioFile(root, file), /empty audio/i);
	await assert.rejects(readAudioFile(root, file, AbortSignal.abort()), { name: "AbortError" });
	truncateSync(file, 40 * 1024 ** 2);
	await assert.rejects(readAudioFile(root, file), /audio_too_large/);
});
