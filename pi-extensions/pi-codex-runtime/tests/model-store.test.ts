import assert from "node:assert/strict";
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import test from "node:test";
import { withCodexSettings } from "../../../tests/codex/support/provider-lifecycle-test-support.js";
import { modelsPath, resolveModelProfile } from "../src/model-catalog/catalog.js";
import { previewModelOverrideDiff, readUserModelCatalog, removeUserModelOverride, upsertUserModelOverride } from "../src/model-catalog/store.js";
import { configPath, updateConfig } from "../src/settings.js";

const parent = "openai/gpt-5.5";
const custom = "custom/demo";

test("confirmed writes tighten permissions, preserve adjacent settings and omit inherited fields", () =>
	withCodexSettings({ $schema: "config", endpoint_config: [] }, async () => {
		chmodSync(configPath(), 0o644);
		updateConfig({ enabled: false });
		assert.equal(statSync(configPath()).mode & 0o777, 0o600);
		assert.deepEqual(JSON.parse(readFileSync(configPath(), "utf8")), { $schema: "config", endpoint_config: [], enabled: false });
		const other = { id: "custom/other", tools: { parallelCalls: false } };
		writeFileSync(modelsPath(), JSON.stringify({ $schema: "models", version: 1, models: [other] }));
		chmodSync(modelsPath(), 0o644);
		upsertUserModelOverride(parent, { enabled: false });
		assert.equal(statSync(modelsPath()).mode & 0o777, 0o600);
		assert.deepEqual(previewModelOverrideDiff(custom, { extends: parent, enabled: false }), { id: custom, extends: parent });
		upsertUserModelOverride(custom, { extends: parent });
		const profile = () => resolveModelProfile({ provider: "custom", id: "demo" })!;
		const disabled = profile();
		assert.equal(disabled.effective.enabled, false);
		upsertUserModelOverride(parent, { enabled: true });
		assert.notEqual(profile().profileHash, disabled.profileHash);
		assert.deepEqual(readUserModelCatalog(), { $schema: "models", version: 1, models: [other, { id: custom, extends: parent }] });
		upsertUserModelOverride(custom, { extends: undefined });
		upsertUserModelOverride(other.id, { enabled: false });
		assert.deepEqual(readUserModelCatalog().models, [{ ...other, enabled: false }, { id: custom }]);
		removeUserModelOverride(custom);
		assert.deepEqual(readUserModelCatalog().models, [{ ...other, enabled: false }]);
	}));

test("broken inheritance or malformed documents never replace the original files", () =>
	withCodexSettings({ models: [{ id: custom, extends: parent }] }, async () => {
		const before = readFileSync(modelsPath(), "utf8");
		assert.throws(() => upsertUserModelOverride(parent, { extends: custom }), /cyclic/);
		assert.throws(() => upsertUserModelOverride(custom, { extends: "missing/model" }), /missing/);
		assert.equal(readFileSync(modelsPath(), "utf8"), before);
		for (const raw of ["{", "[]", '{"version":2,"models":[]}', '{"version":1,"models":{}}']) {
			writeFileSync(modelsPath(), raw);
			assert.throws(() => removeUserModelOverride(custom));
			assert.equal(readFileSync(modelsPath(), "utf8"), raw);
		}
		writeFileSync(configPath(), "{");
		assert.throws(() => updateConfig({ enabled: true }), /malformed/);
		assert.equal(readFileSync(configPath(), "utf8"), "{");
	}));

test("a bundled root inherits enabled from a new parent and restoring the bundled parent removes the delta", () =>
	withCodexSettings({ models: [{ id: custom, enabled: false }] }, async () => {
		const root = "openai/gpt-6-astra";
		upsertUserModelOverride(root, { extends: custom, enabled: "inherit" });
		assert.equal(resolveModelProfile({ provider: "openai", id: "gpt-6-astra" })?.effective.enabled, false);
		assert.deepEqual(previewModelOverrideDiff(root, { enabled: false }), { id: root, extends: custom });
		const child = "openai/gpt-5.4";
		upsertUserModelOverride(child, { extends: custom });
		assert.equal(previewModelOverrideDiff(child, { extends: parent.toUpperCase() }), undefined);
		upsertUserModelOverride(child, { extends: parent });
		assert.deepEqual(readUserModelCatalog().models, [{ id: custom, enabled: false }, { id: root, extends: custom }]);
	}));
