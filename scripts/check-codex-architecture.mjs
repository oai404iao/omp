import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript-ast";
import { isWorkspaceRange, satisfiesWorkspaceDependency } from "./workspace-ranges.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
export const codexSource = resolve(root, "pi-extensions");
const policyPath = resolve(root, "scripts/codex-architecture.json");

export function moduleReferences(text, filename = "module.ts") {
  const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true);
  const references = [];
  const add = (node) => {
    if (node && ts.isStringLiteralLike(node)) references.push(node.text);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal);
    } else if (ts.isCallExpression(node) && (
      node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === "require")
    )) {
      add(node.arguments[0]);
    } else if (ts.isExternalModuleReference(node)) {
      add(node.expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...new Set(references)];
}

export function findCycles(graph) {
  const visiting = new Set();
  const visited = new Set();
  const stack = [];
  const cycles = [];
  const visit = (file) => {
    if (visiting.has(file)) {
      cycles.push([...stack.slice(stack.indexOf(file)), file]);
      return;
    }
    if (visited.has(file)) return;
    visiting.add(file);
    stack.push(file);
    for (const dependency of graph.get(file) ?? []) visit(dependency);
    stack.pop();
    visiting.delete(file);
    visited.add(file);
  };
  for (const file of graph.keys()) visit(file);
  return cycles;
}

export function reachablePath(graph, start, matches) {
  const queue = [[start]];
  const seen = new Set([start]);
  for (let index = 0; index < queue.length; index++) {
    const path = queue[index];
    for (const next of graph.get(path.at(-1)) ?? []) {
      if (seen.has(next)) continue;
      const nextPath = [...path, next];
      if (matches(next)) return nextPath;
      seen.add(next);
      queue.push(nextPath);
    }
  }
  return undefined;
}

function sources(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? sources(path) : path.endsWith(".ts") ? [path] : [];
  }).sort();
}

export function checkArchitecture(directory, policy) {
  const files = policy.sourceRoots
    ? policy.sourceRoots.flatMap(path => sources(resolve(directory, path)))
    : sources(directory);
  const known = new Set(files);
  const graph = new Map();
  const errors = [];
  const warnings = [];
  const measured = {};
  const packageRoots = policy.packageRoots ?? {};
  const manifests = new Map(Object.entries(packageRoots).map(([name, path]) =>
    [name, JSON.parse(readFileSync(resolve(directory, path, "package.json"), "utf8"))]));
  const ownerOf = path => Object.keys(packageRoots).find(name =>
    path.startsWith(`${resolve(directory, packageRoots[name])}${sep}`));
  const scopes = [...new Set(Object.keys(packageRoots).filter(name => name.startsWith("@")).map(name => `${name.split("/")[0]}/`))];
  for (const [name, manifest] of manifests) {
    const permitted = policy.packageDependencies?.[name];
    if (!permitted) continue;
    for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies })) {
      if (scopes.some(scope => dependency.startsWith(scope)) && !permitted.includes(dependency)) {
        errors.push(`${name}: forbidden installed package dependency on ${dependency}`);
      }
    }
  }
  const workspaceTarget = (specifier, importer) => {
    const name = [...manifests.keys()].find(name => specifier === name || specifier.startsWith(`${name}/`));
    if (!name) return undefined;
    const declaration = manifests.get(importer)?.dependencies?.[name];
    // This edge resolves to a registry artifact, not a node in the source graph.
    // Its subpath belongs to the installed version's typecheck/installation check.
    if (isWorkspaceRange(declaration) && !satisfiesWorkspaceDependency(manifests.get(name).version, declaration)) return undefined;
    const key = specifier === name ? "." : `.${specifier.slice(name.length)}`;
    const exports = manifests.get(name).exports ?? {};
    let path = exports[key];
    if (!path) {
      for (const [pattern, template] of Object.entries(exports)) {
        if (!pattern.endsWith("*") || !key.startsWith(pattern.slice(0, -1))) continue;
        path = template.replace("*", key.slice(pattern.length - 1));
        break;
      }
    }
    if (typeof path !== "string") return null;
    return resolve(directory, packageRoots[name], path);
  };
  const localName = (path) => relative(directory, path).replaceAll("\\", "/");
  for (const file of files) {
    const name = localName(file);
    const text = readFileSync(file, "utf8");
    const lines = text.replace(/\n$/, "").split("\n").length;
    measured[name] = lines;
    const limit = policy.exceptions[name]?.maxLines ?? policy.maxLines;
    if (lines > limit) warnings.push(`${name}: ${lines} lines exceeds ${limit}`);
    const dependencies = new Set();
    const importer = ownerOf(file);
    for (const specifier of moduleReferences(text, file)) {
      const target = specifier.startsWith(".")
        ? resolve(dirname(file), specifier.replace(/\.(?:m?js|tsx?)$/, ".ts"))
        : workspaceTarget(specifier, importer);
      if (target === undefined) continue;
      if (target === null) {
        errors.push(`${name}: workspace import is not exported: ${specifier}`);
        continue;
      }
      if (!known.has(target)) {
        // JSON/grammar assets are checked by typecheck and pack:check.
        if (!/\.(json|lark)$/.test(specifier)) errors.push(`${name}: unresolved local module ${specifier}`);
        continue;
      }
      dependencies.add(target);
      const imported = ownerOf(target);
      if (importer && imported && importer !== imported) {
        if (specifier.startsWith(".")) errors.push(`${name}: cross-package imports must use exports: ${specifier}`);
        const declaration = manifests.get(importer).dependencies?.[imported];
        if (!isWorkspaceRange(declaration) && declaration !== manifests.get(imported).version) {
          errors.push(`${name}: ${imported} needs a declared runtime dependency, not an implicit workspace hoist`);
        }
      }
      const targetName = localName(target);
      for (const rule of policy.forbidden ?? []) {
        if (name.startsWith(rule.from) && targetName.startsWith(rule.to)) {
          errors.push(`${name}: forbidden dependency on ${targetName}`);
        }
      }
    }
    graph.set(file, dependencies);
  }
  for (const cycle of findCycles(graph)) errors.push(`cycle: ${cycle.map(localName).join(" -> ")}`);
  for (const rule of policy.forbiddenReachable ?? []) {
    for (const file of files) {
      if (!localName(file).startsWith(rule.from)) continue;
      const path = reachablePath(graph, file, (target) => localName(target).startsWith(rule.to));
      if (path) errors.push(`forbidden dependency path: ${path.map(localName).join(" -> ")}`);
    }
  }
  for (const [pkgDir, dirs] of Object.entries(policy.forbiddenDirectories ?? {})) {
    for (const dir of dirs) {
      if (existsSync(resolve(directory, pkgDir, dir))) {
        errors.push(`${pkgDir}: forbidden directory ${dir}`);
      }
    }
  }
  for (const rule of policy.testBoundaries ?? []) {
    const testRoot = resolve(directory, rule.testRoot);
    if (!existsSync(testRoot)) continue;
    const forbiddenRoots = rule.forbiddenPackages
      .map(pkg => [pkg, packageRoots[pkg] ? resolve(directory, packageRoots[pkg]) : undefined]);
    for (const file of sources(testRoot)) {
      const name = localName(file);
      const text = readFileSync(file, "utf8");
      for (const specifier of moduleReferences(text, file)) {
        for (const [pkg, pkgRoot] of forbiddenRoots) {
          if (specifier === pkg || specifier.startsWith(`${pkg}/`)) {
            errors.push(`${name}: forbidden test dependency on ${pkg} (${specifier})`);
          } else if (pkgRoot && specifier.startsWith(".")) {
            const resolved = resolve(dirname(file), specifier);
            if (resolved === pkgRoot || resolved.startsWith(`${pkgRoot}${sep}`)) {
              errors.push(`${name}: forbidden test dependency on ${pkg} (${specifier})`);
            }
          }
        }
      }
    }
  }
  return { errors, warnings, measured, graph };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkArchitecture(codexSource, JSON.parse(readFileSync(policyPath, "utf8")));
  for (const warning of result.warnings) console.warn(`Warning: ${warning}`);
  if (result.errors.length) {
    console.error(result.errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(`✓ Codex: ${result.graph.size} modules; no cycles or forbidden capability paths`);
  }
}
