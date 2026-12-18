import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { listResolvedModelProfiles, resolveModelProfile } from "@oai404iao/pi-codex-runtime/internal/model-catalog/catalog";
import { matchesCheckpointProfile } from "../src/adapter/compaction/profile-migration.js";
import { applyNativeCompactionContext, NATIVE_COMPACTION_DETAILS_KIND } from "../src/native-compaction.js";
import { responsesModel as model, withCodexSettings } from "../../../tests/codex/support/provider-lifecycle-test-support.js";

const oldestHash = "0170ea402464164e";
const previousHash = "0121c311a15cd358";
const catalogCleanupHash = "6e4ad1e55781fd74";
const currentHash = "c6fc341a19667e9e";

for (const [release, hash] of [
	["endpoint removal", "c82e1612936ac39a"], ["oldest", oldestHash], ["aligned", previousHash], ["catalog cleanup", catalogCleanupHash],
] as const) {
	test(`a fixed ${release} bundled checkpoint replays without rewriting opaque history`, () =>
		withCodexSettings({}, async cwd => {
			const manager = SessionManager.inMemory(cwd);
			manager.appendCompaction("opaque [native-checkpoint:previous-release]", null, 100, {
				kind: NATIVE_COMPACTION_DETAILS_KIND, version: 4, checkpointId: "previous-release",
				mode: "responses", provider: model.provider, model: model.id, api: model.api,
				profileHash: hash, output: [{ type: "compaction", encrypted_content: "HISTORICAL_OPAQUE" }],
			}, true);
			const profile = resolveModelProfile(model)!;
			assert.deepEqual(profile.sources, ["bundled"]);
			assert.equal(profile.profileHash, currentHash);
			assert.notEqual(profile.profileHash, hash);
			const raw = structuredClone(manager.getBranch());
			const messages = manager.buildSessionContext().messages;
			const replay = applyNativeCompactionContext(messages, manager.getBranch(), model);
			assert.match(JSON.stringify(replay), /HISTORICAL_OPAQUE/);
			assert(!replay.some(message => message.role === "compactionSummary"));
			assert.deepEqual(manager.getBranch(), raw, "migration must not rewrite the stored checkpoint");
			assert.throws(() => applyNativeCompactionContext(messages, manager.getBranch(),
				{ ...model, id: "gpt-5.4" }), /original model and profile/);
			assert.throws(() => applyNativeCompactionContext(messages, manager.getBranch(),
				{ ...model, api: "openai-codex-responses" }), /original model and profile/);
			writeFileSync(join(cwd, "extensions/pi-codex/models.json"),
				JSON.stringify({ version: 1, models: [{ id: "openai/gpt-5.5", responses: { transport: "sse" } }] }));
			assert.throws(() => applyNativeCompactionContext(messages, manager.getBranch(), model),
				/original model and profile/, "unreviewed user overrides must not migrate");
		}));
}

test("historical profile migration pins historical and current hashes, identity, and bundled-only provenance", () =>
	withCodexSettings({}, async () => {
		const profile = resolveModelProfile(model)!;
		assert(matchesCheckpointProfile(profile, oldestHash));
		assert(matchesCheckpointProfile(profile, previousHash));
		assert(matchesCheckpointProfile(profile, catalogCleanupHash));
		assert(matchesCheckpointProfile(profile, profile.profileHash));
		assert(!matchesCheckpointProfile(profile, "unrecognized-previous-profile"));
		assert(!matchesCheckpointProfile(profile, "0121c311a15cd359"));
		assert(!matchesCheckpointProfile({ ...profile, profileHash: "future-profile" }, oldestHash));
		assert(!matchesCheckpointProfile({ ...profile, profileHash: "future-profile" }, previousHash));
		assert(!matchesCheckpointProfile({ ...profile, id: "openai/other-model" }, previousHash));
		assert(!matchesCheckpointProfile({ ...profile, sources: ["bundled", "user"] }, previousHash));
		assert(!matchesCheckpointProfile({ ...profile, sources: ["user"] }, previousHash));
		assert(!matchesCheckpointProfile(undefined, previousHash));
	}));

const historicalProfiles = [
	["openai/gpt-5.6-sol", "3ffd88597175e11a", "6cb0962048490234", "ca494cf82f19d13c", "a12fca7f9c21046b"],
	["openai/gpt-6.1-sol", "3ffd88597175e11a", "6cb0962048490234", "ca494cf82f19d13c", "a12fca7f9c21046b"],
	["openai/gpt-5.6-terra", "3ffd88597175e11a", "684fb3bd165b4364", "4e248e2fbc560038", "c456091aa7a74718"],
	["openai/gpt-5.6-luna", "3ffd88597175e11a", "684fb3bd165b4364", "4e248e2fbc560038", "c456091aa7a74718"],
	["openai/gpt-5.5", "0170ea402464164e", "0121c311a15cd358", "6e4ad1e55781fd74", "c82e1612936ac39a"],
	["openai/gpt-5.4", "e020eb8c2dfe85f6", "e1d625d42c91b055", "7184c9573c20d378", "e312b2fb5501a5c6"],
	["openai/gpt-5.4-mini", "f7b3b324c901e15d", "332533df2b8142aa", "49618d1041eae5e8", "af2dabff599df506"],
	["openai/gpt-5.2", "46448b062babfe16", "91ef9c281a8a9fd4", "0b5f2bda5a3d6bb2", "2821da1094381e32"],
	["openai/codex-auto-review", "f7b3b324c901e15d", "332533df2b8142aa", "49618d1041eae5e8", "af2dabff599df506"],
	["openai/gpt-5", "a683eac101e69e40", "f65c8b1a90f592ba", "737b5cac503149ce", "282c3b6a05ca880b"],
	["openai/gpt-5-mini", "46448b062babfe16", "91ef9c281a8a9fd4", "0b5f2bda5a3d6bb2", "2821da1094381e32"],
	["openai/gpt-5.1", "a683eac101e69e40", "f65c8b1a90f592ba", "737b5cac503149ce", "282c3b6a05ca880b"],
	["openai/gpt-5.1-codex", "a683eac101e69e40", "f65c8b1a90f592ba", "737b5cac503149ce", "282c3b6a05ca880b"],
	["openai/gpt-5.3-codex", "f7b3b324c901e15d", "332533df2b8142aa", "49618d1041eae5e8", "af2dabff599df506"],
	["openai-codex/gpt-5.6-sol", "edf3dad13ceaa4d6", "848ea196a09d3ab0", "6ed90ecabea9b8bf", "8f693b639b0ad193"],
	["openai-codex/gpt-6-sol", "cadfaef369d49300", "372ef25b035a56bb", "79b762db68178a02", "a38cd3a21eb2cebd"],
	["openai-codex/gpt-6-luna", "cadfaef369d49300", "372ef25b035a56bb", "79b762db68178a02", "a38cd3a21eb2cebd"],
	["openai-codex/gpt-6-astra", "edf3dad13ceaa4d6", "848ea196a09d3ab0", "6ed90ecabea9b8bf", "8f693b639b0ad193"],
	["openai-codex/gpt-5.6-terra", "edf3dad13ceaa4d6", "7666ef477e06833e", "b4e138126aa10f5f", "cd3805d88006027c"],
	["openai-codex/gpt-5.6-luna", "edf3dad13ceaa4d6", "7666ef477e06833e", "b4e138126aa10f5f", "cd3805d88006027c"],
	["openai-codex/gpt-5.5", "9e7f4d6833f6fa90", "977f83e16ab2bbff", "53799230e8ba5f76", "fd234e2667b3fb6d"],
	["openai-codex/gpt-5.4", "ffd0ddaf49ad4cbf", "6f61d2933d73bfc1", "f00d72db4938fd6e", "446cadea639307d1"],
	["openai-codex/gpt-5.4-mini", "1dcd3a7974c50447", "d1a459d86fc49595", "bb47ddcde46a5735", "89437275862983ba"],
	["openai-codex/gpt-5.2", "cf9d2786d1ce5bb7", "612c070f776a1741", "d788b58cccba0816", "f22794aa75016248"],
	["openai-codex/codex-auto-review", "1dcd3a7974c50447", "d1a459d86fc49595", "bb47ddcde46a5735", "89437275862983ba"],
	["openai-codex/gpt-5", "3d1dde891d4bd92b", "7c181bf37d1b3014", "d9d10586ac246d0f", "74a532cb043d00c6"],
	["openai-codex/gpt-5-mini", "cf9d2786d1ce5bb7", "612c070f776a1741", "d788b58cccba0816", "f22794aa75016248"],
	["openai-codex/gpt-5.1", "3d1dde891d4bd92b", "7c181bf37d1b3014", "d9d10586ac246d0f", "74a532cb043d00c6"],
	["openai-codex/gpt-5.1-codex", "3d1dde891d4bd92b", "7c181bf37d1b3014", "d9d10586ac246d0f", "74a532cb043d00c6"],
	["openai-codex/gpt-5.3-codex", "1dcd3a7974c50447", "d1a459d86fc49595", "bb47ddcde46a5735", "89437275862983ba"],
] as const;

test("bundled Responses checkpoint profiles accept only their reviewed history", () =>
	withCodexSettings({}, async () => {
		const profiles = listResolvedModelProfiles().filter(profile => profile.effective.compaction === "responses");
		const astra = profiles.find(profile => profile.id === "openai-codex/gpt-6.3-astra")!;
		const parent = profiles.find(profile => profile.id === "openai-codex/gpt-6-astra")!;
		assert(matchesCheckpointProfile(astra, astra.profileHash));
		assert(!matchesCheckpointProfile(astra, parent.profileHash));
		assert.deepEqual(profiles.map(profile => profile.id).sort(), [...historicalProfiles.map(([id]) => id), astra.id].sort());
		for (const [id, oldest, previous, cleanup, endpoint] of historicalProfiles) {
			const profile = profiles.find(profile => profile.id === id)!;
			assert(matchesCheckpointProfile(profile, oldest), `${id}: oldest checkpoint`);
			assert(matchesCheckpointProfile(profile, previous), `${id}: aligned checkpoint`);
			assert(matchesCheckpointProfile(profile, endpoint), `${id}: endpoint checkpoint`);
			assert(matchesCheckpointProfile(profile, cleanup), `${id}: catalog cleanup checkpoint`);
			assert(!matchesCheckpointProfile({ ...profile, profileHash: "future-profile" }, previous), id);
		}
	}));

test("an ignored legacy compaction setting preserves reviewed Responses checkpoint hashes", () =>
	withCodexSettings({ compactionMode: "pi" }, async () => {
		const profile = resolveModelProfile(model)!;
		assert.equal(profile.effective.compaction, "responses");
		assert(matchesCheckpointProfile(profile, oldestHash));
		assert(matchesCheckpointProfile(profile, previousHash));
		assert(matchesCheckpointProfile(profile, catalogCleanupHash));
		assert(matchesCheckpointProfile(profile, currentHash));
	}));

test("custom and user-overridden profiles cannot migrate bundled checkpoint hashes", () =>
	withCodexSettings({}, async cwd => {
		writeFileSync(join(cwd, "extensions/pi-codex/models.json"),
			JSON.stringify({ version: 1, models: [
				{ id: "custom/checkpoint-fixture", extends: "openai/gpt-5.5" },
				{ id: "openai/gpt-5.5", tools: { parallelCalls: false } },
			] }));
		for (const candidate of [model, { provider: "custom", id: "checkpoint-fixture" }]) {
			const profile = resolveModelProfile(candidate)!;
			assert(profile.sources.includes("user"));
			assert(!matchesCheckpointProfile(profile, oldestHash));
			assert(!matchesCheckpointProfile(profile, previousHash));
			assert(!matchesCheckpointProfile(profile, catalogCleanupHash));
		}
	}));

test("an unchanged user override replays its checkpoint from before the pricing field rename", () =>
	withCodexSettings({}, async cwd => {
		const modelsPath = join(cwd, "extensions/pi-codex/models.json");
		const writeOverride = (parallelCalls: boolean) => writeFileSync(modelsPath, JSON.stringify({
			version: 1, models: [{ id: "openai/gpt-5.5", tools: { parallelCalls } }],
		}));
		writeOverride(false);
		const manager = SessionManager.inMemory(cwd);
		manager.appendCompaction("opaque [native-checkpoint:user-override]", null, 100, {
			kind: NATIVE_COMPACTION_DETAILS_KIND, version: 4, checkpointId: "user-override",
			mode: "responses", provider: model.provider, model: model.id, api: model.api,
			profileHash: "b06a32e6f84bb43d", output: [{ type: "compaction", encrypted_content: "HISTORICAL_OPAQUE" }],
		}, true);
		const messages = manager.buildSessionContext().messages;
		assert.match(JSON.stringify(applyNativeCompactionContext(messages, manager.getBranch(), model)), /HISTORICAL_OPAQUE/);
		writeOverride(true);
		assert.throws(() => applyNativeCompactionContext(messages, manager.getBranch(), model), /original model and profile/);
	}));

test("pre-removal endpoint hashes match the effective profile even with inherited overrides", () =>
	withCodexSettings({ models: [
		{ id: "custom/standalone", responses: { providerShim: true }, compaction: "responses" },
		{ id: "custom/codex", extends: "openai-codex/gpt-5.5" },
		{ id: "openai/gpt-5.5", responses: { transport: "sse" } },
	] }, async () => {
		const profile = (provider: string, id: string) => resolveModelProfile({ provider, id });
		assert(matchesCheckpointProfile(profile("custom", "standalone"), "1ff72805de1388bb"));
		assert(matchesCheckpointProfile(profile("custom", "codex"), "db8e9df91715620d"));
		assert(matchesCheckpointProfile(profile("openai", "gpt-5.4"), "fc5c35b6effc555b"));
		assert(matchesCheckpointProfile(profile("openai", "GPT-5.6-SOL"), "3ffd88597175e11a"));
		assert(!matchesCheckpointProfile(profile("openai", "gpt-5.4"), "e312b2fb5501a5c6"));
	}));
