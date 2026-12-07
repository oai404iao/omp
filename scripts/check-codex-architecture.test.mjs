import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkArchitecture, findCycles, moduleReferences, reachablePath } from "./check-codex-architecture.mjs";

test("module references include type, dynamic and re-export edges, not comments or strings", () => {
  assert.deepEqual(moduleReferences(`
    import type { A } from "./a.js";
    export { b } from "./b.js";
    export * from "./all.js";
    type C = import("./c.js").C;
    const d = import("./d.js");
    const e = require("./e.js");
    import f = require("./f.js");
    // import bad from "./comment.js";
    const text = 'import bad from "./string.js"';
    const template = \`import bad from "./template.js"\`;
  `), ["./a.js", "./b.js", "./all.js", "./c.js", "./d.js", "./e.js", "./f.js"]);
});

test("cycle detection accepts diamonds and rejects cycles including self-imports", () => {
  assert.deepEqual(findCycles(new Map([
    ["a", ["b", "c"]], ["b", ["d"]], ["c", ["d"]], ["d", []],
  ])), []);
  assert.deepEqual(findCycles(new Map([["a", ["b"]], ["b", ["a"]]])), [["a", "b", "a"]]);
  assert.deepEqual(findCycles(new Map([["a", ["a"]]])), [["a", "a"]]);
});

test("reachability checks report indirect paths and terminate on cycles", () => {
  const graph = new Map([["core", ["shared"]], ["shared", ["core", "image"]], ["image", []]]);
  assert.deepEqual(reachablePath(graph, "core", name => name === "image"), ["core", "shared", "image"]);
  assert.equal(reachablePath(graph, "core", name => name === "missing"), undefined);
});

function withSources(files, callback) {
  const directory = mkdtempSync(join(tmpdir(), "omp-architecture-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      const path = join(directory, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    return callback(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const policy = { maxLines: 3, exceptions: {}, forbidden: [] };

test("relative .js edges resolve to TS and participate in cycle detection", () => {
  withSources({
    "index.ts": 'export { a } from "./impl/a.js";',
    "impl/a.ts": 'import type { A } from "../index.js";\nexport const a = 1;',
  }, (directory) => {
    const { errors } = checkArchitecture(directory, policy);
    assert.deepEqual(errors, ["cycle: impl/a.ts -> index.ts -> impl/a.ts"]);
  });
});

test("missing modules and forbidden layer edges fail closed", () => {
  withSources({
    "low/a.ts": 'import "../missing.js";\nimport "../high/b.js";',
    "high/b.ts": "export {};",
  }, (directory) => {
    const { errors } = checkArchitecture(directory, {
      ...policy, forbidden: [{ from: "low/", to: "high/" }],
    });
    assert.equal(errors.length, 2);
    assert.match(errors[0], /unresolved local module/);
    assert.match(errors[1], /forbidden dependency/);
  });
});

test("a neutral intermediary cannot hide a forbidden capability dependency", () => {
  withSources({
    "core.ts": 'import "./shared.js";',
    "shared.ts": 'export * from "./tools/image.js";',
    "tools/image.ts": "export {};",
  }, directory => {
    const { errors } = checkArchitecture(directory, {
      ...policy, forbiddenReachable: [{ from: "core.ts", to: "tools/" }],
    });
    assert.deepEqual(errors, ["forbidden dependency path: core.ts -> shared.ts -> tools/image.ts"]);
  });
});

test("workspace edges require exported paths and declared runtime dependencies, even when the local provider is on another line", () => {
  const core = { name: "@test/core", version: "1.0.0", exports: { ".": "./src/index.ts" } };
  const runtime = { name: "@test/runtime", version: "1.0.0", exports: { ".": "./src/index.ts" } };
  const matrix = {
    ...policy, sourceRoots: ["core/src", "runtime/src"],
    packageRoots: { "@test/core": "core", "@test/runtime": "runtime" },
  };
  const files = {
    "core/package.json": JSON.stringify(core),
    "runtime/package.json": JSON.stringify(runtime),
    "core/src/index.ts": 'import "@test/runtime";',
    "runtime/src/index.ts": "export {};",
  };
  withSources(files, dir => assert.match(checkArchitecture(dir, matrix).errors[0], /declared runtime dependency/));
  core.dependencies = { "@test/runtime": "^2.0.0" };
  files["core/package.json"] = JSON.stringify(core);
  files["core/src/index.ts"] = 'import "@test/runtime/only-in-v2";';
  withSources(files, dir => assert.deepEqual(checkArchitecture(dir, matrix).errors, []));
  core.dependencies = { "@test/runtime": "^1.0.0" };
  files["core/package.json"] = JSON.stringify(core);
  files["core/src/index.ts"] = 'import "@test/runtime";';
  withSources(files, dir => assert.deepEqual(checkArchitecture(dir, matrix).errors, []));
  files["core/src/index.ts"] = 'import "@test/runtime/private";';
  withSources(files, dir => assert.match(checkArchitecture(dir, matrix).errors[0], /not exported/));
  files["core/src/index.ts"] = 'import "../../runtime/src/index.js";';
  withSources(files, dir => assert.match(checkArchitecture(dir, matrix).errors[0], /cross-package imports/));
  files["core/src/index.ts"] = "export {};";
  matrix.packageDependencies = { "@test/core": ["@test/runtime"] };
  core.optionalDependencies = { "@test/hidden-capability": "1.0.0" };
  files["core/package.json"] = JSON.stringify(core);
  withSources(files, dir => assert.match(checkArchitecture(dir, matrix).errors[0], /forbidden installed package dependency/));
});

test("line budgets warn without changing architectural acceptance", () => {
  withSources({ "a.ts": "// a\n// b\n// c\n// d\n" }, directory => {
    const result = checkArchitecture(directory, policy);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.warnings, ["a.ts: 4 lines exceeds 3"]);
    assert.deepEqual(checkArchitecture(directory, {
      ...policy, exceptions: { "a.ts": { maxLines: 4, reason: "Existing state machine" } },
    }).warnings, []);
  });
  withSources({ "a.ts": "export {};\n" }, directory => {
    assert.deepEqual(checkArchitecture(directory, {
      ...policy, exceptions: { "a.ts": { maxLines: 4 }, "missing.ts": { maxLines: 4 } },
    }).errors, []);
  });
});

test("test boundaries reject cross-capability workspace and relative imports", () => {
  const pkgPolicy = {
    ...policy,
    sourceRoots: ["runtime/src", "core/src"],
    packageRoots: { "@test/runtime": "runtime", "@test/core": "core" },
    testBoundaries: [{ testRoot: "runtime/tests", forbiddenPackages: ["@test/core"] }],
  };
  const baseFiles = {
    "runtime/package.json": JSON.stringify({ name: "@test/runtime", version: "1.0.0", exports: { ".": "./src/index.ts" } }),
    "core/package.json": JSON.stringify({ name: "@test/core", version: "1.0.0", exports: { ".": "./src/index.ts" } }),
    "runtime/src/index.ts": "export const r = 1;\n",
    "core/src/index.ts": "export const c = 1;\n",
  };
  withSources({ ...baseFiles, "runtime/tests/ok.test.ts": 'import "@test/runtime";\n' }, dir => {
    assert.deepEqual(checkArchitecture(dir, pkgPolicy).errors, []);
  });
  withSources({ ...baseFiles, "runtime/tests/bad.test.ts": 'import "@test/core";\n' }, dir => {
    assert.match(checkArchitecture(dir, pkgPolicy).errors[0], /forbidden test dependency on @test\/core/);
  });
  withSources({ ...baseFiles, "runtime/tests/rel.test.ts": 'import "../../core/src/index.js";\n' }, dir => {
    assert.match(checkArchitecture(dir, pkgPolicy).errors[0], /forbidden test dependency on @test\/core/);
  });
});

test("forbidden directories reject disallowed layout folders in composition packages", () => {
  const dirPolicy = {
    ...policy,
    sourceRoots: ["bundle"],
    forbiddenDirectories: { bundle: ["src", "tests"] },
  };
  withSources({ "bundle/index.ts": "export {};\n" }, dir => {
    assert.deepEqual(checkArchitecture(dir, dirPolicy).errors, []);
  });
  withSources({ "bundle/index.ts": "export {};\n", "bundle/src/extra.ts": "export {};\n" }, dir => {
    assert.deepEqual(checkArchitecture(dir, dirPolicy).errors, ["bundle: forbidden directory src"]);
  });
});
