import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { digest } from "./release-consumer-artifacts.mjs";
import { verifyConsumerReceipt } from "./release-consumer-receipt.mjs";

test("protected no-network receipt validator rejects candidate, manifest and publish-byte mutation", t => {
  const parent = join(homedir(), ".local/state/agents/tmp"); mkdirSync(parent, { recursive: true });
  for (const mutate of [false, "archive", "manifest", "candidate", "commit"]) {
    const directory = mkdtempSync(join(parent, "release-receipt-test-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const manifestPath = join(directory, "manifest.json"), receiptPath = join(directory, "consumer-verification.json");
    const tarball = join(directory, "fixture.tgz"); writeFileSync(tarball, "tested bytes");
    const candidate = { name: "@oai404iao/fixture", version: "1.0.0", sourceCommit: "a".repeat(40),
      integrity: digest(readFileSync(tarball)), mode: "publish", filename: "fixture.tgz" };
    const manifest = { schemaVersion: 2, commit: candidate.sourceCommit, requestedPackages: [candidate.name], candidates: [candidate] };
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const receipt = { schemaVersion: 2, commit: manifest.commit, manifestIntegrity: digest(readFileSync(manifestPath)),
      requestedPackages: manifest.requestedPackages, compatibility: { latest: [], checks: [] }, artifacts: [candidate],
      consumers: [{ label: "fixture", requested: [candidate.name], included: [candidate.name] }] };
    if (mutate === "candidate") receipt.artifacts = [];
    if (mutate === "commit") receipt.commit = "b".repeat(40);
    writeFileSync(receiptPath, JSON.stringify(receipt));
    if (mutate === "archive") writeFileSync(tarball, "different bytes");
    if (mutate === "manifest") writeFileSync(manifestPath, JSON.stringify({ ...manifest, requestedPackages: [] }));
    const verify = () => verifyConsumerReceipt(manifestPath, receiptPath, { entries: [{ name: candidate.name, releaseStatus: "publishable" }], source: () => candidate });
    if (mutate) assert.throws(verify);
    else assert.equal(verify().commit, manifest.commit);
  }
});

test("receipt consumer coverage requires unique complete standalone and combined candidate cases", t => {
  const parent = join(homedir(), ".local/state/agents/tmp"); mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, "release-receipt-coverage-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const manifestPath = join(directory, "manifest.json"), receiptPath = join(directory, "consumer-verification.json");
  const names = ["@oai404iao/target", "@oai404iao/dependency"];
  const candidates = names.map(name => ({ name, version: "1.0.0", sourceCommit: "a".repeat(40),
    integrity: digest(Buffer.from(name)), mode: "recover" }));
  const manifest = { schemaVersion: 2, commit: "a".repeat(40), requestedPackages: [names[0]], candidates };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const good = { schemaVersion: 2, commit: manifest.commit, manifestIntegrity: digest(readFileSync(manifestPath)),
    requestedPackages: manifest.requestedPackages, compatibility: { latest: [], checks: [] }, artifacts: candidates,
    consumers: [
      { label: "target", requested: [names[0]], included: names },
      { label: "dependency", requested: [names[1]], included: [names[1]] },
      { label: "combined", requested: names, included: names },
    ] };
  writeFileSync(receiptPath, JSON.stringify(good));
  const verify = () => verifyConsumerReceipt(manifestPath, receiptPath, { entries: names.map(name => ({ name, releaseStatus: "publishable" })),
    source: c => c.name === names[0] ? { ...c, dependencies: { [names[1]]: "1.0.0" } } : c });
  assert.doesNotThrow(verify);
  for (const mutate of [r => r.consumers = [{}], r => r.consumers.pop(),
    r => r.consumers[1].label = "target", r => r.consumers[0].requested = [],
    r => r.consumers[0].included.push("@oai404iao/unknown"), r => r.consumers[0].included = [names[0]],
    r => r.consumers[1].included.push(names[1]),
    r => r.consumers[1].included = [names[0]],
    r => r.consumers[1].requested = [names[0]],
    r => r.consumers[2].requested = [names[0]],
    r => r.consumers[2].included = [names[0]],
    r => r.consumers[2].label = "unexpected"]) {
    const bad = structuredClone(good); mutate(bad);
    writeFileSync(receiptPath, JSON.stringify(bad));
    assert.throws(verify);
  }
});

test("receipt binds reverse install evidence and both exclusion reasons to immutable consumer ranges", t => {
  const parent = join(homedir(), ".local/state/agents/tmp"); mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, "release-receipt-compatibility-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const manifestPath = join(directory, "manifest.json"), receiptPath = join(directory, "consumer-verification.json");
  const sourceCommit = "a".repeat(40), library = "@oai404iao/library";
  const artifact = (name, version) => ({ name, version, sourceCommit, integrity: digest(Buffer.from(name)) });
  const candidate = { ...artifact(library, "1.2.1"), mode: "publish", filename: "library.tgz" };
  writeFileSync(join(directory, candidate.filename), library);
  const manifest = { schemaVersion: 2, commit: sourceCommit, requestedPackages: [library], candidates: [candidate] };
  writeFileSync(manifestPath, JSON.stringify(manifest));

  const receipts = [
    ["same-line", "^1.2.0", "installed"],
    ["earlier-line", "^1.0.0", "outside-compatibility-line"],
    ["out-of-range", "^2.0.0", "outside-declared-range"],
    ["exact", "1.2.1", "installed"],
  ];
  const latest = receipts.map(([name]) => artifact(`@oai404iao/${name}`, "1.0.0"));
  const historical = new Map(latest.map((identity, i) => [identity.name, { ...identity, dependencies: { [library]: receipts[i][1] } }]));
  const entry = ({ name }) => ({ name, releaseStatus: "publishable" });
  const good = { schemaVersion: 2, commit: manifest.commit, manifestIntegrity: digest(readFileSync(manifestPath)),
    requestedPackages: manifest.requestedPackages, artifacts: [candidate],
    consumers: [{ label: "library", requested: [library], included: [library] }],
    compatibility: { latest, checks: receipts.map(([name, range, status], i) => ({
      label: `published-${name}-with-library`, subject: library, requested: latest[i].name, range, status,
      ...(status === "installed" ? { artifacts: [artifact(library, candidate.version), latest[i]] } : {}),
    })) } };
  const verify = () => verifyConsumerReceipt(manifestPath, receiptPath, { entries: [candidate, ...latest].map(entry),
    source: id => historical.get(id.name) ?? candidate, inventory: () => latest.map(entry) });
  writeFileSync(receiptPath, JSON.stringify(good));
  assert.deepEqual(verify(), good);

  for (const mutate of [
    checks => checks[0].status = "outside-compatibility-line",
    checks => delete checks[0].artifacts,
    checks => checks[1].status = "outside-declared-range",
    checks => checks[1].range = "^1.2.0",
    checks => checks[1].artifacts = [],
    checks => checks[2].status = "outside-compatibility-line",
    checks => checks[3].status = "outside-compatibility-line",
  ]) {
    const bad = structuredClone(good); mutate(bad.compatibility.checks);
    writeFileSync(receiptPath, JSON.stringify(bad));
    assert.throws(verify);
  }
});
