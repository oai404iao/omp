import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { copyReleaseScripts } from "./test-support/release-scripts.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const commit = "0123456789012345678901234567890123456789";

function candidate(name) {
  return {
    name,
    version: "1.0.0",
    directory: name.replaceAll("/", "-"),
    tag: `${name}@1.0.0`,
    mode: "recover",
    integrity: `sha512-${createHash("sha512").update(name).digest("base64")}`,
    sourceCommit: commit,
    distTag: "latest",
    prerelease: false,
    notes: "Example release",
  };
}

async function runPublisher(candidates, wrongDistTagFor, options = {}) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "omp-publish-result-"));
  try {
    const binaryDirectory = join(temporaryDirectory, "bin");
    const manifestPath = join(temporaryDirectory, "manifest.json");
    const resultPath = join(temporaryDirectory, "result.json");
    const callLog = join(temporaryDirectory, "calls.log");
    const environment = { PATH: `${binaryDirectory}:${process.env.PATH}`, HOME: temporaryDirectory, TMPDIR: temporaryDirectory };
    mkdirSync(binaryDirectory);
    writeFileSync(join(temporaryDirectory, "package.json"), JSON.stringify({ devDependencies: { npm: "11.19.0" } }));
    const scripts = join(temporaryDirectory, "scripts");
    mkdirSync(scripts);
    copyReleaseScripts(scripts, ["publish-release-artifacts.mjs", "initial-codex-bootstrap.mjs"]);
    writeFileSync(join(scripts, "registry-visibility-implementation.mjs"), readFileSync(join(root, "scripts/registry-visibility.mjs")));
    writeFileSync(join(scripts, "registry-visibility.mjs"), `
      import { spawnSync } from "node:child_process";
      import { appendFileSync } from "node:fs";
      import { waitForRegistryVisibility as wait, RegistryVisibilityPending } from "./registry-visibility-implementation.mjs";
      export { RegistryVisibilityPending };
      export async function waitForRegistryVisibility(candidate, options) {
        let time = 0;
        const view = (...args) => {
          const child = spawnSync("npm", ["view", ...args, "--json", "--prefer-online", "--prefer-offline=false", "--offline=false"], {encoding:"utf8"});
          if (child.status !== 0) return undefined;
          return JSON.parse(child.stdout);
        };
        const metadata = await wait(candidate, {...options, now: () => time, random: () => 0.5,
          sleep: async ms => { time += ms; },
          fetch: async (url, init) => {
            if (init.method === "HEAD") return new Response(null, {status:200});
            const value = view(candidate.name + "@" + candidate.version, "version");
            if (!value) return new Response(null, {status:404});
            if (url.endsWith("/" + candidate.version)) return Response.json({name:candidate.name, version:value.version,
              gitHead:value.gitHead, dist:{integrity:value["dist.integrity"], tarball:"https://registry.npmjs.org/" + candidate.name + "/-/" + candidate.name.split("/").at(-1) + "-" + candidate.version + ".tgz"}});
            const distTags = view(candidate.name, "dist-tags");
            const versions = candidate.prerelease ? view(candidate.name, "versions") : [candidate.version];
            if (!Array.isArray(versions)) return Response.json({name:candidate.name, versions: {bad: null, [candidate.version]: null}});
            const historical = Array.isArray(versions) ? Object.fromEntries(versions.map(v => [v, {}])) : {};
            return Response.json({ name: candidate.name, "dist-tags": distTags, versions: {
              ...historical, [candidate.version]: {name:candidate.name, version:value.version, gitHead:value.gitHead,
                dist:{ integrity:value["dist.integrity"], tarball:"https://registry.npmjs.org/" + candidate.name + "/-/" + candidate.name.split("/").at(-1) + "-" + candidate.version + ".tgz"} }
            }});
          }
        });
        appendFileSync(process.env.CALL_LOG, "registry verified " + candidate.name + "@" + candidate.version + "\\n");
        return metadata;
      }
    `);
    mkdirSync(join(temporaryDirectory, "release-locks"));
    writeFileSync(join(temporaryDirectory, "release-locks/npm-published-artifacts.json"),
      JSON.stringify({ schemaVersion: 1, registry: "https://registry.npmjs.org/", releases: options.locked ?? {} }));
    const entries = candidates.map(c => ({ name: c.name, directory: c.directory, releaseStatus: "publishable" }));
    const manifests = {};
    const registryPackages = {};
    for (const c of candidates) {
      const manifest = { name: c.name, version: c.version, dependencies: options.dependencies?.[c.name] };
      if (options.privateFor === c.name) manifest.private = true;
      manifests[c.directory] = manifest;
      mkdirSync(join(temporaryDirectory, c.directory));
      writeFileSync(join(temporaryDirectory, c.directory, "package.json"), JSON.stringify(manifest));
      if (c.mode === "publish") {
        const stage = join(temporaryDirectory, "stage", c.directory);
        mkdirSync(join(stage, "package"), { recursive: true });
        writeFileSync(join(stage, "package/package.json"), JSON.stringify({ ...manifest, gitHead: commit }));
        c.filename = `${c.name.split("/").at(-1)}.tgz`;
        const tar = join(temporaryDirectory, c.filename);
        assert.equal(spawnSync("tar", ["-czf", tar, "-C", stage, "package"], { env: environment }).status, 0);
        c.integrity = `sha512-${createHash("sha512").update(readFileSync(tar)).digest("base64")}`;
      }
      registryPackages[`${c.name}@${c.version}`] = {
        version: c.version, gitHead: c.sourceCommit,
        "dist.integrity": options.wrongIntegrityFor === c.name ? "sha512-wrong" : c.integrity,
      };
      if (options.corruptFor === c.name) c.integrity = "sha512-invalid";
    }
    writeFileSync(join(scripts, "workspaces.mjs"), `
      export const root = ${JSON.stringify(temporaryDirectory)};
      export const registry = "https://registry.npmjs.org/";
      export const workspaces = ${JSON.stringify(entries)};
      const manifests = ${JSON.stringify(manifests)};
      export const readManifest = directory => manifests[directory];
    `);
    writeFileSync(
      join(binaryDirectory, "git"),
      [
        "#!/bin/sh",
        "printf 'git %s\\n' \"$*\" >> \"$CALL_LOG\"",
        "if [ \"$1\" = \"rev-parse\" ]; then echo \"$FAKE_COMMIT\"; exit 0; fi",
        "if [ \"$1\" = \"rev-list\" ]; then exit 1; fi",
        'if [ "$1" = "show" ]; then cat "${2#*:}"; exit $?; fi',
        "exit 0",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(binaryDirectory, "npm"),
      `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("11.19.0"); process.exit(0); }
fs.appendFileSync(process.env.CALL_LOG, "npm " + args.join(" ") + "\\n");
function isDelayed(kind, target, attempts) {
  if (!target || args[1] !== target || !attempts) return false;
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(process.env.FAKE_REGISTRY_STATE, "utf8"));
  } catch {}
  state[kind] = (state[kind] ?? 0) + 1;
  fs.writeFileSync(process.env.FAKE_REGISTRY_STATE, JSON.stringify(state));
  return state[kind] <= Number(attempts);
}
if (args[0] === "publish") {
  if (process.env.npm_config_dry_run === "true" && !args.includes("--dry-run=false")) {
    console.log("Publishing (dry-run)");
    process.exit(0);
  }
  if (process.env.PUBLISH_STDOUT) console.log(process.env.PUBLISH_STDOUT);
  if (process.env.PUBLISH_STDERR) console.error(process.env.PUBLISH_STDERR);
  process.exit(args[1] === process.env.FAIL_PUBLISH_PATH ? 1 : 0);
}
if (args[0] !== "view") process.exit(1);
if (args[2] === "version") {
  if (isDelayed("version", process.env.DELAY_VERSION_SPEC, process.env.DELAY_VERSION_ATTEMPTS)) {
    console.error("npm error code E404\\nnpm error 404 Not Found");
    process.exit(1);
  }
  console.log(JSON.stringify(JSON.parse(process.env.FAKE_PACKAGES)[args[1]]));
} else if (args[2] === "dist-tags") {
  const delayed = isDelayed("distTag", process.env.DELAY_DIST_TAG_FOR, process.env.DELAY_DIST_TAG_ATTEMPTS);
  console.log(JSON.stringify(delayed ? { latest: "0.9.0" } : JSON.parse(process.env.FAKE_DIST_TAGS)[args[1]]
    ?? { latest: args[1] === process.env.WRONG_DIST_TAG_FOR ? "0.9.0" : "1.0.0" }));
} else if (args[2] === "versions") {
  const value = JSON.parse(process.env.FAKE_VERSIONS)[args[1]];
  if (value === "lookup-error") process.exit(1);
  console.log(JSON.stringify(value ?? []));
} else process.exit(1);
`,
    );
    chmodSync(join(binaryDirectory, "git"), 0o755);
    chmodSync(join(binaryDirectory, "npm"), 0o755);
    writeFileSync(
      manifestPath,
      `${JSON.stringify({
        schemaVersion: 2,
        requestedPackages: candidates.map(c => c.name).sort(),
        commit,
        registry: "https://registry.npmjs.org/",
        candidates,
      })}\n`,
    );

    const child = await new Promise((resolveChild, rejectChild) => {
      const proc = spawn(process.execPath, [join(scripts, "publish-release-artifacts.mjs"), manifestPath, resultPath], {
        cwd: temporaryDirectory,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...environment,
          ...(options.runId === undefined ? {} : { GITHUB_RUN_ID: options.runId }),
          RELEASE_PACKAGE: candidates.map(c => c.name).join(","),
          RELEASE_VERIFY_ONLY: options.verifyOnly ? "true" : "false",
          npm_config_dry_run: options.inheritedDryRun ? "true" : "false",
          PUBLISH_STDOUT: options.publishStdout ?? "",
          PUBLISH_STDERR: options.publishStderr ?? "",
          CALL_LOG: callLog,
          FAKE_COMMIT: commit,
          GITHUB_SHA: commit,
          WRONG_DIST_TAG_FOR: wrongDistTagFor ?? "",
          FAKE_REGISTRY_STATE: join(temporaryDirectory, "registry-state.json"),
          DELAY_VERSION_SPEC: options.delayVersionSpec ?? "",
          DELAY_VERSION_ATTEMPTS: String(options.delayVersionAttempts ?? 0),
          DELAY_DIST_TAG_FOR: options.delayDistTagFor ?? "",
          DELAY_DIST_TAG_ATTEMPTS: String(options.delayDistTagAttempts ?? 0),
          FAKE_PACKAGES: JSON.stringify(registryPackages),
          FAKE_DIST_TAGS: JSON.stringify(options.distTags ?? {}),
          FAKE_VERSIONS: JSON.stringify(options.versions ?? {}),
          NPM_REGISTRY_PROPAGATION_TIMEOUT_MS: String(options.propagationTimeoutMs ?? 1_000),
          NPM_REGISTRY_PROPAGATION_INITIAL_DELAY_MS: String(options.propagationInitialDelayMs ?? 1),
          NPM_REGISTRY_PROPAGATION_MAX_DELAY_MS: String(options.propagationMaxDelayMs ?? 2),
          FAIL_PUBLISH_PATH: options.failPublishFor
            ? join(temporaryDirectory, `${options.failPublishFor.split("/").at(-1)}.tgz`) : "",
        },
      });
      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", chunk => { stdout += chunk; });
      proc.stderr.on("data", chunk => { stderr += chunk; });
      proc.once("error", rejectChild);
      proc.once("close", status => resolveChild({ status, stdout, stderr }));
    });
    return {
      process: child,
      result: existsSync(resultPath) ? JSON.parse(readFileSync(resultPath, "utf8")) : undefined,
      calls: readFileSync(callLog, "utf8"),
    };
  } finally {
    // The caller receives all data it needs before this task-owned directory is removed.
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function bootstrapCandidate(name = "@oai404iao/pi-codex-runtime") {
  const version = "0.1.0-alpha.1";
  return { ...candidate(name), version, tag: `${name}@${version}`, distTag: "next", prerelease: true,
    sourceCommit: name === "@oai404iao/pi-codex-tools"
      ? "b9deaba6ba07d87c048e474b2ddc977f3bd2b442" : "32ba01f3c08b7fd63d09e9b2373cf081c4525533" };
}

function bootstrapOptions(value) {
  return {
    locked: { [`${value.name}@${value.version}`]: { gitHead: value.sourceCommit, integrity: value.integrity } },
    distTags: { [value.name]: { next: value.version, latest: value.version } },
    versions: { [value.name]: value.name === "@oai404iao/pi-codex-tools"
      ? ["0.0.0-stage", value.version] : [value.version] },
  };
}

describe("publish-release-artifacts", { concurrency: true }, () => {
for (const name of ["@oai404iao/pi-codex-runtime", "@oai404iao/pi-codex-tools"]) {
  test(`reviewed ${name} recovery accepts the initial latest alias without republishing or modifying tags`, async () => {
    const value = bootstrapCandidate(name);
    const bundle = { ...candidate("@oai404iao/consumer"), mode: "publish" };
    const { process, result, calls } = await runPublisher([bundle, value], undefined, {
      ...bootstrapOptions(value), dependencies: { [bundle.name]: { [value.name]: value.version } },
    });
    assert.equal(process.status, 0, process.stderr);
    assert.equal(result.ok, true);
    assert.doesNotMatch(calls, /^npm publish .*pi-codex-(runtime|tools)\.tgz/m);
    assert.doesNotMatch(calls, /^npm dist-tag/m);
    assert.ok(calls.indexOf(`npm view ${value.name} versions`) < calls.indexOf("npm publish "));
  });

  for (const failure of ["stable-history", "missing-lock", "wrong-lock", "wrong-source", "later-alpha", "wrong-next", "malformed-history", "lookup-error", "unapproved-package", "existing-bundle"]) {
    test(`${name} bootstrap latest alias rejects ${failure} before publishing consumers`, async () => {
      const value = bootstrapCandidate(failure === "unapproved-package" ? "@oai404iao/other-package" : name);
      if (failure === "existing-bundle") {
        value.name = "@oai404iao/pi-codex-minimal-tools";
        value.version = "1.4.1-alpha.0";
        value.tag = `${value.name}@${value.version}`;
      }
      if (failure === "wrong-source") value.sourceCommit = commit;
      if (failure === "later-alpha") {
        value.version = "0.1.0-alpha.2";
        value.tag = `${value.name}@${value.version}`;
      }
      const options = bootstrapOptions(value);
      if (failure === "stable-history") options.versions[value.name].unshift("0.0.1");
      if (failure === "missing-lock") options.locked = {};
      if (failure === "wrong-lock") options.locked[`${value.name}@${value.version}`].integrity = "sha512-wrong";
      if (failure === "wrong-next") options.distTags[value.name].next = "0.1.0-alpha.0";
      if (failure === "malformed-history") options.versions[value.name] = { bad: true };
      if (failure === "lookup-error") options.versions[value.name] = "lookup-error";
      if (failure === "existing-bundle") options.versions[value.name].unshift("1.4.0");
      const bundle = { ...candidate("@oai404iao/consumer"), mode: "publish" };
      const { process, result, calls } = await runPublisher([value, bundle], undefined, {
        ...options, dependencies: { [bundle.name]: { [value.name]: value.version } },
      });
      {
        assert.equal(process.status, 0, process.stderr);
        assert.equal(result.ok, false);
      }
      assert.doesNotMatch(calls, /^npm publish /m);
      assert.doesNotMatch(calls, /^git tag /m);
    });
  }
}

test("historical recovery ignores newer dist-tags without moving registry tags", { skip: process.platform === "win32" }, async () => {
  const first = "@oai404iao/first";
  const second = "@oai404iao/second";
  const { process, result, calls } = await runPublisher([candidate(first), candidate(second)], second);

  assert.equal(process.status, 0, process.stderr);
  assert.equal(result.ok, true);
  assert.equal(result.releases.length, 2);
  assert.deepEqual(result.unresolved, []);
  assert.doesNotMatch(calls, /^npm dist-tag /m);
});

test("clean recovery creates missing tags only after all candidates reconcile", { skip: process.platform === "win32" }, async () => {
  const first = "@oai404iao/first";
  const { process, result, calls } = await runPublisher([candidate(first)]);

  assert.equal(process.status, 0, process.stderr);
  assert.equal(result.ok, true);
  assert.deepEqual(result.unresolved, []);
  assert.deepEqual(result.publishWarnings, []);
  assert.match(calls, new RegExp(`^git tag ${first.replace("/", "\\/")}@1\\.0\\.0 ${commit}$`, "m"));
});

test("publisher reorders a shuffled batch and verifies dependency visibility before publishing dependents", async () => {
  const runtime = "@oai404iao/runtime", bundle = "@oai404iao/bundle";
  const runtimeSpec = `${runtime}@1.0.0`;
  const values = [bundle, runtime].map(name => ({ ...candidate(name), mode: "publish" }));
  const { process, result, calls } = await runPublisher(values, undefined, {
    dependencies: { [bundle]: { [runtime]: "1.0.0" } },
  });
  assert.equal(process.status, 0, process.stderr);
  assert.equal(result.ok, true);
  const lines = calls.trim().split("\n");
  const publish = lines.filter(line => line.startsWith("npm publish "));
  assert.equal(publish.length, 2, calls);
  assert.match(publish[0], /\/runtime\.tgz /);
  assert.match(publish[1], /\/bundle\.tgz /);
  const betweenUploads = lines.slice(lines.indexOf(publish[0]) + 1, lines.indexOf(publish[1]));
  const lookup = betweenUploads.findIndex(line => line.startsWith(`npm view ${runtimeSpec} version `));
  assert.notEqual(lookup, -1,
    `Expected an exact-version lookup for ${runtimeSpec} between uploads:\n${calls}`);
  assert.ok(betweenUploads.slice(lookup + 1).includes(`registry verified ${runtimeSpec}`),
    `Expected verified identity and dist-tag for ${runtimeSpec} between uploads:\n${calls}`);
});

test("authorized publication overrides inherited dry-run and retains npm's receipt", async () => {
  const value = { ...candidate("@fixture/receipt"), mode: "publish" };
  const { process, result, calls } = await runPublisher([value], undefined, {
    inheritedDryRun: true,
    publishStdout: "+ @fixture/receipt@1.0.0",
    publishStderr: "npm notice Publishing with provenance",
  });
  assert.equal(process.status, 0, process.stderr);
  assert.equal(result.ok, true);
  assert.equal(result.receipts[0].runId, null);
  assert.match(calls, /^npm publish .* --dry-run=false /m);
  assert.match(process.stdout, /\+ @fixture\/receipt@1\.0\.0/);
  assert.match(process.stderr, /npm notice Publishing with provenance/);
  assert.doesNotMatch(process.stdout, /Publishing \(dry-run\)/);
});

test("publisher waits for fresh exact-version metadata without republishing", async () => {
  const runtime = "@oai404iao/runtime", bundle = "@oai404iao/bundle";
  const values = [bundle, runtime].map(name => ({ ...candidate(name), mode: "publish" }));
  const { process, result, calls } = await runPublisher(values, undefined, {
    dependencies: { [bundle]: { [runtime]: "1.0.0" } },
    delayVersionSpec: `${runtime}@1.0.0`,
    delayVersionAttempts: 3,
  });
  assert.equal(process.status, 0, process.stderr);
  assert.equal(result.ok, true);
  const lines = calls.trim().split("\n");
  const runtimePublishes = lines.filter(line => /^npm publish .*runtime\.tgz/.test(line));
  const bundlePublishIndex = lines.findIndex(line => /^npm publish .*bundle\.tgz/.test(line));
  const runtimeLookupsBeforeBundle = lines.slice(0, bundlePublishIndex)
    .filter(line => line.startsWith(`npm view ${runtime}@1.0.0 version`));
  assert.equal(runtimePublishes.length, 1);
  assert.ok(runtimeLookupsBeforeBundle.length >= 4);
  assert.match(runtimeLookupsBeforeBundle[0], /--prefer-online --prefer-offline=false --offline=false/);
});

test("publisher waits for dist-tag propagation before publishing dependents", async () => {
  const runtime = "@oai404iao/runtime", bundle = "@oai404iao/bundle";
  const values = [bundle, runtime].map(name => ({ ...candidate(name), mode: "publish" }));
  const { process, result, calls } = await runPublisher(values, undefined, {
    dependencies: { [bundle]: { [runtime]: "1.0.0" } },
    delayDistTagFor: runtime,
    delayDistTagAttempts: 3,
  });
  assert.equal(process.status, 0, process.stderr);
  assert.equal(result.ok, true);
  const lines = calls.trim().split("\n");
  const bundlePublishIndex = lines.findIndex(line => /^npm publish .*bundle\.tgz/.test(line));
  const tagLookupsBeforeBundle = lines.slice(0, bundlePublishIndex)
    .filter(line => line.startsWith(`npm view ${runtime} dist-tags`));
  assert.ok(tagLookupsBeforeBundle.length >= 4);
});

test("propagation timeout remains fail-closed and never retries npm publish", async () => {
  const runtime = "@oai404iao/runtime", bundle = "@oai404iao/bundle";
  const values = [bundle, runtime].map(name => ({ ...candidate(name), mode: "publish" }));
  const { process, result, calls } = await runPublisher(values, undefined, {
    dependencies: { [bundle]: { [runtime]: "1.0.0" } },
    delayVersionSpec: `${runtime}@1.0.0`,
    delayVersionAttempts: 100,
    propagationTimeoutMs: 1,
  });
  assert.equal(process.status, 0, process.stderr);
  assert.equal(result.ok, false);
  assert.match(result.publishWarnings[0].message, /visibility|converge|visible/i);
  assert.equal(calls.split("\n").filter(line => /^npm publish .*runtime\.tgz/.test(line)).length, 1);
  assert.doesNotMatch(calls, /^npm publish .*bundle\.tgz/m);
  assert.doesNotMatch(calls, /^git tag /m);
});

for (const failure of ["failPublishFor", "wrongIntegrityFor"]) {
  test(`${failure} stops downstream publishing and all tag creation`, async () => {
    const runtime = "@oai404iao/runtime", bundle = "@oai404iao/bundle";
    const values = [bundle, runtime].map(name => ({ ...candidate(name), mode: "publish" }));
    const { process, result, calls } = await runPublisher(values, undefined, {
      dependencies: { [bundle]: { [runtime]: "1.0.0" } }, [failure]: runtime,
    });
    assert.equal(process.status, 0, process.stderr);
    assert.equal(result.ok, false);
    assert.doesNotMatch(calls, /^npm publish .*bundle\.tgz/m);
    assert.doesNotMatch(calls, /^git tag /m);
  });
}

for (const failure of ["corruptFor", "privateFor"]) {
  test(`${failure} fails the entire batch before any registry operation`, async () => {
    const first = "@oai404iao/first", second = "@oai404iao/second";
    const values = [first, second].map(name => ({ ...candidate(name), mode: "publish" }));
    const { process, calls } = await runPublisher(values, undefined, { [failure]: second });
    assert.notEqual(process.status, 0);
    assert.doesNotMatch(calls, /^npm /m);
    assert.doesNotMatch(calls, /^git tag /m);
  });
}

for (const mismatched of [false, true]) {
  test(`recovered dependencies ${mismatched ? "block consumers on integrity mismatch" : "allow consumers without republishing"}`, async () => {
    const runtime = "@oai404iao/runtime", bundle = "@oai404iao/bundle";
    const values = [{ ...candidate(bundle), mode: "publish" }, candidate(runtime)];
    const { process, result, calls } = await runPublisher(values, undefined, {
      dependencies: { [bundle]: { [runtime]: "1.0.0" } },
      wrongIntegrityFor: mismatched ? runtime : undefined,
    });
    assert.equal(process.status, 0, process.stderr);
    assert.equal(result.ok, !mismatched);
    assert.doesNotMatch(calls, /^npm publish .*runtime\.tgz/m);
    if (mismatched) {
      assert.doesNotMatch(calls, /^npm publish /m);
      assert.doesNotMatch(calls, /^git tag /m);
    } else assert.match(calls, /^npm publish .*bundle\.tgz/m);
  });
}

test("verify-only recovery of an original publish manifest never uploads again", async () => {
  const value = { ...candidate("@fixture/recovery"), mode: "publish" };
  const { process, result, calls } = await runPublisher([value], undefined, { verifyOnly: true });
  assert.equal(process.status, 0, process.stderr);
  assert.equal(result.ok, true);
  assert.doesNotMatch(calls, /^npm publish /m);
});

test("a stale unrelated recovery candidate blocks every upload in an explicit batch", async () => {
  const values = [{ ...candidate("@fixture/a"), mode: "publish" }, candidate("@fixture/z")];
  const { process, result, calls } = await runPublisher(values, undefined, { wrongIntegrityFor: values[1].name });
  assert.equal(process.status, 0, process.stderr);
  assert.equal(result.ok, false);
  assert.doesNotMatch(calls, /^npm publish |^git tag /m);
});

test("accepted receipt survives visibility deadline with original digest and run identity", async () => {
  const value = { ...candidate("@fixture/pending"), mode: "publish" };
  const { process, result } = await runPublisher([value], undefined, {
    runId: "fixture-run",
    delayVersionSpec: "@fixture/pending@1.0.0", delayVersionAttempts: 100, propagationTimeoutMs: 10,
  });
  assert.equal(process.status, 0, process.stderr);
  assert.equal(result.state, "pending-visibility");
  assert.equal(result.receipts[0].state, "pending-visibility");
  assert.equal(result.receipts[0].integrity, value.integrity);
  assert.equal(result.receipts[0].sourceCommit, commit);
  assert.equal(result.receipts[0].runId, "fixture-run");
  assert.ok(result.receipts[0].acceptedAt);
  assert.equal(result.receipts[0].registry, "https://registry.npmjs.org/");
});
});
