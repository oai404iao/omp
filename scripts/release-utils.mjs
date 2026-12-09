import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { registry, root } from "./workspaces.mjs";

const npmExecutable = process.platform === "win32" ? "npm.cmd" : "npm";
const localNpm = resolve(root, "node_modules/.bin", npmExecutable);
export const npm = existsSync(localNpm) ? localNpm : npmExecutable;
const npmVersion = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).devDependencies?.npm;
if (typeof npmVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(npmVersion)) {
  throw new Error("release tooling requires an exact npm devDependency pin");
}
let npmClientValidated = false;
function assertNpmClient() {
  if (npmClientValidated) return;
  const npmClient = spawnSync(npm, ["--version"], { cwd: root, encoding: "utf8" });
  if (npmClient.status !== 0 || npmClient.stdout.trim() !== npmVersion) {
    throw new Error(`release tooling requires npm ${npmVersion}; run through pnpm with dependencies installed`);
  }
  npmClientValidated = true;
}
const onlineRegistryOptions = ["--prefer-online", "--prefer-offline=false", "--offline=false"];
const publishedArtifactLock = JSON.parse(
  readFileSync(resolve(root, "release-locks/npm-published-artifacts.json"), "utf8"),
);
if (
  publishedArtifactLock.schemaVersion !== 1
  || publishedArtifactLock.registry !== registry
  || !publishedArtifactLock.releases
  || typeof publishedArtifactLock.releases !== "object"
  || Array.isArray(publishedArtifactLock.releases)
) {
  throw new Error("published-artifact lock is malformed or targets another registry");
}

export function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

export function currentCommit() {
  return git(["rev-parse", "HEAD"]);
}

export function tagFor(name, version) {
  return `${name}@${version}`;
}

export function lookupPublishedVersion(name, version) {
  assertNpmClient();
  const result = spawnSync(
    npm,
    [
      "view",
      `${name}@${version}`,
      "version",
      "gitHead",
      "dist.integrity",
      "--json",
      ...onlineRegistryOptions,
      "--registry",
      registry,
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, npm_config_loglevel: "error" },
    },
  );

  if (result.status !== 0) {
    const output = `${result.stdout}\n${result.stderr}`;
    if (/\bE404\b|404 Not Found/i.test(output)) return { exists: false };
    throw new Error(`npm view failed for ${name}@${version}: ${output.trim()}`);
  }

  const response = JSON.parse(result.stdout);
  if (Array.isArray(response) && response.length !== 1) {
    throw new Error(`npm returned ambiguous version metadata for ${name}@${version}`);
  }
  const value = Array.isArray(response) ? response[0] : response;
  const publishedVersion = typeof value === "string" ? value : value?.version;
  const gitHead = typeof value === "object" && value ? value.gitHead : undefined;
  const integrity = typeof value === "object" && value
    ? value["dist.integrity"] ?? value.dist?.integrity
    : undefined;
  if (publishedVersion !== version) {
    throw new Error(`npm returned version ${String(publishedVersion)} for ${name}@${version}`);
  }
  return {
    exists: true,
    version: publishedVersion,
    gitHead: typeof gitHead === "string" ? gitHead : undefined,
    integrity: typeof integrity === "string" ? integrity : undefined,
  };
}

export function lockedPublishedArtifact(name, version) {
  const key = `${name}@${version}`;
  const artifact = publishedArtifactLock.releases?.[key];
  if (artifact === undefined) return undefined;
  if (
    typeof artifact.gitHead !== "string"
    || !/^[0-9a-f]{40,64}$/i.test(artifact.gitHead)
    || typeof artifact.integrity !== "string"
    || !artifact.integrity.startsWith("sha512-")
  ) {
    throw new Error(`published-artifact lock is malformed for ${key}`);
  }
  return artifact;
}

export function assertLockedPublishedArtifact(name, version, published) {
  const expected = lockedPublishedArtifact(name, version);
  if (!expected) return;
  if (published.gitHead !== expected.gitHead) {
    throw new Error(
      `${name}@${version} npm gitHead ${published.gitHead ?? "(missing)"} does not match locked ${expected.gitHead}`,
    );
  }
  if (published.integrity !== expected.integrity) {
    throw new Error(
      `${name}@${version} npm integrity ${published.integrity ?? "(missing)"} does not match locked ${expected.integrity}`,
    );
  }
}

export function lookupDistTags(name) {
  assertNpmClient();
  const result = spawnSync(
    npm,
    ["view", name, "dist-tags", "--json", ...onlineRegistryOptions, "--registry", registry],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, npm_config_loglevel: "error" },
    },
  );
  if (result.status !== 0) {
    throw new Error(`npm dist-tag lookup failed for ${name}: ${(result.stderr || result.stdout).trim()}`);
  }
  const response = JSON.parse(result.stdout);
  const value = Array.isArray(response) && response.length === 1 ? response[0] : response;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`npm returned malformed dist-tags for ${name}`);
  }
  return value;
}

export function lookupPublishedVersions(name) {
  assertNpmClient();
  const result = spawnSync(
    npm,
    ["view", name, "versions", "--json", ...onlineRegistryOptions, "--registry", registry],
    { cwd: root, encoding: "utf8", env: { ...process.env, npm_config_loglevel: "error" } },
  );
  if (result.status !== 0) throw new Error(`npm version-history lookup failed for ${name}`);
  const value = JSON.parse(result.stdout);
  const versions = typeof value === "string" ? [value] : value;
  if (!Array.isArray(versions) || versions.length === 0 || versions.some(version => typeof version !== "string")) {
    throw new Error(`npm returned malformed version history for ${name}`);
  }
  return versions;
}

export function existingTagCommit(tag) {
  const result = spawnSync("git", ["rev-list", "-n", "1", tag], {
    cwd: root,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

export function sha512(path) {
  return `sha512-${createHash("sha512").update(readFileSync(path)).digest("base64")}`;
}

export function releaseNotes(directory, name, version, commit) {
  const changelog = spawnSync("git", ["show", `${commit}:${directory}/CHANGELOG.md`], {
    cwd: root,
    encoding: "utf8",
  });
  if (changelog.status !== 0) return `${name} ${version}\n\nSource commit: \`${commit}\``;

  const lines = changelog.stdout.split(/\r?\n/);
  const heading = new RegExp(`^##\\s+${version.replaceAll(".", "\\.")}(?:\\s|$)`);
  const start = lines.findIndex((line) => heading.test(line.trim()));
  if (start < 0) return `${name} ${version}\n\nSource commit: \`${commit}\``;

  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n").trim();
}
