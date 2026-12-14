import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SERVICE_TIERS } from "../src/service-tier.js";

type SchemaNode = {
	[key: string]: unknown;
};

const schema = JSON.parse(
	readFileSync(new URL("../models.schema.json", import.meta.url), "utf8"),
) as SchemaNode;

function propertySchema(path: string[]): SchemaNode {
	let current: unknown = schema;
	for (const segment of path) {
		assert.ok(current && typeof current === "object" && !Array.isArray(current));
		current = (current as SchemaNode)[segment];
	}
	assert.ok(current && typeof current === "object" && !Array.isArray(current));
	return current as SchemaNode;
}

function containsKey(value: unknown, key: string): boolean {
	if (!value || typeof value !== "object") return false;
	if (Array.isArray(value)) return value.some((item) => containsKey(item, key));
	const record = value as SchemaNode;
	return Object.hasOwn(record, key)
		|| Object.values(record).some((item) => containsKey(item, key));
}

test("model schema avoids oneOf so JSON LSPs can offer every value completion", () => {
	assert.equal(containsKey(schema, "oneOf"), false);

	const tools = ["$defs", "model", "properties", "tools", "properties"];
	assert.deepEqual(
		propertySchema([...tools, "applyPatch"]).enum,
		[false, "function", "custom"],
	);
	assert.deepEqual(
		propertySchema([...tools, "imageGeneration"]).enum,
		[false, "standalone"],
	);
	assert.deepEqual(
		propertySchema(["$defs", "model", "properties", "responses", "properties", "reasoningSummary"]).enum,
		["auto", "concise", "detailed", "none"],
	);

	const webSearch = propertySchema([...tools, "webSearch"]);
	assert.deepEqual(webSearch.if, { type: "boolean" });
	assert.deepEqual(webSearch.then, { const: false });
	assert.deepEqual(webSearch.else, { type: "object" });
	assert.deepEqual(
		(webSearch.defaultSnippets as Array<{ body: unknown }>).map(({ body }) => body),
		[
			false,
			{ implementation: "hosted" },
			{ implementation: "standalone" },
		],
	);
});

test("model schema offers only named service tiers with positive multipliers", () => {
	const multipliers = propertySchema(["$defs", "model", "properties", "serviceTierCostMultipliers"]);
	assert.equal(multipliers.type, "object");
	assert.equal(multipliers.additionalProperties, false);
	assert.deepEqual(multipliers.properties, Object.fromEntries(
		SERVICE_TIERS.map(tier => [tier, { $ref: "#/$defs/serviceTierCostMultiplier" }]),
	));
	assert.deepEqual(propertySchema(["$defs", "serviceTierCostMultiplier"]), { type: "number", exclusiveMinimum: 0 });
});

test("bundled profiles omit removed and inferred fields", () => {
	const catalog = JSON.parse(readFileSync(new URL("../src/model-catalog/default-models.json", import.meta.url), "utf8"));
	assert.equal(containsKey(schema, "endpoint"), false);
	assert.equal(containsKey(catalog, "endpoint"), false);
	assert.equal(containsKey(catalog, "systemPromptPlacement"), false);
	for (const model of catalog.models.filter((entry: any) => entry.responses?.mode === "lite")) {
		assert.equal(model.tools?.parallelCalls, undefined, model.id);
	}
});
