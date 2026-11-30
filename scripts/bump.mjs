#!/usr/bin/env node
// Moves every manifest to one new version, together.
//
//   node scripts/bump.mjs 0.2.0
//   node scripts/bump.mjs patch | minor | major
//   node scripts/bump.mjs 0.2.0 --dry-run
//
// The version lives in: the root package.json, every workspace package's
// package.json, .claude-plugin/plugin.json, module.json, the desktop app's
// tauri.conf.json, its Cargo.toml and the crate's own entry in Cargo.lock.
// A release moves them in lockstep, so this refuses to start when they do not
// already agree.
//
// It edits files and nothing else. It never runs git: the commands to run
// next are printed at the end. No dependencies.

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TAURI_DIR = "apps/desktop/src-tauri";

// The pattern semver.org gives, without the named groups.
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

function fail(message) {
  process.stderr.write(`bump: ${message}\n`);
  process.exit(1);
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

// ---------------------------------------------------------------------------
// Finding the manifests

/** The folders the workspace globs in pnpm-workspace.yaml name. */
function workspaceDirs() {
  const path = "pnpm-workspace.yaml";
  if (!existsSync(join(ROOT, path))) fail(`${path} is missing. Run this from the repository.`);
  const patterns = [];
  let inPackages = false;
  for (const line of read(path).split("\n")) {
    if (/^packages\s*:/.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    const item = /^\s+-\s+["']?([^"'#\s]+)["']?/.exec(line);
    if (item) patterns.push(item[1]);
    else if (/^\S/.test(line)) inPackages = false;
  }

  const dirs = [];
  const expand = (base, parts) => {
    if (parts.length === 0) {
      if (base !== "" && existsSync(join(ROOT, base, "package.json"))) dirs.push(base);
      return;
    }
    const [part, ...rest] = parts;
    const here = join(ROOT, base);
    if (!existsSync(here) || !statSync(here).isDirectory()) return;
    if (part === "*" || part === "**") {
      for (const entry of readdirSync(here, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        expand(base === "" ? entry.name : `${base}/${entry.name}`, rest);
      }
    } else {
      expand(base === "" ? part : `${base}/${part}`, rest);
    }
  };
  for (const pattern of patterns) {
    if (pattern.startsWith("!")) continue;
    expand("", pattern.replace(/^\.\//, "").replace(/\/$/, "").split("/"));
  }
  return [...new Set(dirs)].sort();
}

/**
 * A JSON manifest: its top-level version, and how to write a new one without
 * touching anything else in the file.
 */
function jsonManifest(rel) {
  const text = read(rel);
  let current;
  try {
    current = JSON.parse(text).version;
  } catch (error) {
    fail(`${rel} is not valid JSON: ${error.message}`);
  }
  if (typeof current !== "string") fail(`${rel} has no version.`);
  return {
    path: rel,
    current,
    next: (version) => {
      // The top-level field is the least indented one that holds this value.
      const pattern = new RegExp(`^([ \\t]*)"version"(\\s*:\\s*)"${escape(current)}"`, "gm");
      const matches = [...text.matchAll(pattern)].sort((a, b) => a[1].length - b[1].length);
      if (matches.length === 0) fail(`${rel}: could not find the version field to edit.`);
      const match = matches[0];
      const out =
        text.slice(0, match.index) + `${match[1]}"version"${match[2]}"${version}"` + text.slice(match.index + match[0].length);
      const before = JSON.parse(text);
      const after = JSON.parse(out);
      if (after.version !== version || JSON.stringify({ ...after, version: before.version }) !== JSON.stringify(before)) {
        fail(`${rel}: the edit would change more than the top-level version. Nothing was written.`);
      }
      return out;
    },
  };
}

/** The [package] table of Cargo.toml: where it starts and ends in the text. */
function cargoPackageTable(text, rel) {
  const start = /^\[package\]\s*$/m.exec(text);
  if (!start) fail(`${rel} has no [package] table.`);
  const from = start.index + start[0].length;
  const following = /^\[/m.exec(text.slice(from));
  return { from, to: following ? from + following.index : text.length };
}

function cargoToml(rel) {
  const text = read(rel);
  const { from, to } = cargoPackageTable(text, rel);
  const table = text.slice(from, to);
  const version = /^(version\s*=\s*)"([^"]*)"/m.exec(table);
  const name = /^name\s*=\s*"([^"]*)"/m.exec(table);
  if (!version) fail(`${rel}: [package] has no version.`);
  if (!name) fail(`${rel}: [package] has no name.`);
  return {
    crate: name[1],
    manifest: {
      path: rel,
      current: version[2],
      next: (next) => {
        const at = from + version.index;
        return text.slice(0, at) + `${version[1]}"${next}"` + text.slice(at + version[0].length);
      },
    },
  };
}

/** The crate's own entry in Cargo.lock, found by the name Cargo.toml gives. */
function cargoLock(rel, crate) {
  const text = read(rel);
  const entry = new RegExp(`^(\\[\\[package\\]\\]\\nname = "${escape(crate)}"\\nversion = )"([^"]*)"`, "m").exec(text);
  if (!entry) fail(`${rel} has no entry for the crate ${crate}. Run cargo check in ${TAURI_DIR} once, then try again.`);
  return {
    path: rel,
    current: entry[2],
    next: (next) => text.slice(0, entry.index) + `${entry[1]}"${next}"` + text.slice(entry.index + entry[0].length),
  };
}

function findManifests() {
  const manifests = [];
  const skipped = [];
  const optional = (rel, build) => {
    if (existsSync(join(ROOT, rel))) manifests.push(build(rel));
    else skipped.push(rel);
  };

  if (!existsSync(join(ROOT, "package.json"))) fail("package.json is missing. Run this from the repository.");
  manifests.push(jsonManifest("package.json"));
  for (const dir of workspaceDirs()) manifests.push(jsonManifest(`${dir}/package.json`));
  optional(".claude-plugin/plugin.json", jsonManifest);
  optional("module.json", jsonManifest);
  optional(`${TAURI_DIR}/tauri.conf.json`, jsonManifest);

  const tomlPath = `${TAURI_DIR}/Cargo.toml`;
  if (existsSync(join(ROOT, tomlPath))) {
    const { crate, manifest } = cargoToml(tomlPath);
    manifests.push(manifest);
    optional(`${TAURI_DIR}/Cargo.lock`, (rel) => cargoLock(rel, crate));
  } else {
    skipped.push(tomlPath);
  }
  return { manifests, skipped };
}

// ---------------------------------------------------------------------------
// The version

function nextVersion(request, current) {
  if (request === "patch" || request === "minor" || request === "major") {
    const parts = SEMVER.exec(current);
    if (!parts) fail(`The current version ${current} is not semver, so ${request} has nothing to count from.`);
    const [major, minor, patch] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
    if (request === "major") return `${major + 1}.0.0`;
    if (request === "minor") return `${major}.${minor + 1}.0`;
    // A prerelease of x.y.z becomes x.y.z itself.
    return parts[4] ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch + 1}`;
  }
  const version = request.startsWith("v") ? request.slice(1) : request;
  if (!SEMVER.test(version)) fail(`${request} is not a semver version. Write it like 1.2.3, or use patch, minor or major.`);
  return version;
}

// ---------------------------------------------------------------------------
// The run

const USAGE = `node scripts/bump.mjs <version | patch | minor | major> [--dry-run]

  Sets one version in every manifest: the root and each workspace package's
  package.json, .claude-plugin/plugin.json, module.json, tauri.conf.json,
  Cargo.toml and the crate's entry in Cargo.lock.

  --dry-run   Print what would change and write nothing.
`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(USAGE);
  process.exit(0);
}
const dryRun = args.includes("--dry-run");
const positional = args.filter((arg) => !arg.startsWith("-"));
const unknown = args.filter((arg) => arg.startsWith("-") && arg !== "--dry-run");
if (unknown.length > 0) fail(`Unknown argument ${unknown[0]}.\n\n${USAGE}`);
if (positional.length !== 1) fail(`Give one version, or patch, minor or major.\n\n${USAGE}`);

const { manifests, skipped } = findManifests();

const versions = new Set(manifests.map((manifest) => manifest.current));
if (versions.size !== 1) {
  const width = Math.max(...manifests.map((manifest) => manifest.path.length));
  const lines = manifests.map((manifest) => `  ${manifest.path.padEnd(width)}  ${manifest.current}`).join("\n");
  fail(`The manifests do not agree on the current version. Bring them level by hand first.\n${lines}`);
}
const current = manifests[0].current;
const version = nextVersion(positional[0], current);
if (version === current) fail(`Every manifest is already at ${current}.`);

// Every edit is worked out before the first write, so a failure leaves the tree as it was.
const edits = manifests.map((manifest) => ({ path: manifest.path, text: manifest.next(version) }));
if (!dryRun) for (const edit of edits) writeFileSync(join(ROOT, edit.path), edit.text);

const say = (text = "") => process.stdout.write(`${text}\n`);
say(dryRun ? `Dry run: ${current} -> ${version}. Nothing is written.` : `${current} -> ${version}`);
say();
say(dryRun ? "Would change" : "Changed");
for (const edit of edits) say(`  ${edit.path}`);
if (skipped.length > 0) {
  say();
  say("Not found, so left out");
  for (const path of skipped) say(`  ${path}`);
}
if (!dryRun) {
  say();
  say("Next, in order");
  say(`  git commit -am "🔖 chore(release): ${version}"`);
  say(`  git tag v${version}`);
  say(`  git push && git push origin v${version}`);
  say(`  gh release create v${version} --title v${version} --generate-notes`);
  say("  pnpm release:app");
  say();
  say("The release must be published, not a draft or a prerelease: the update check");
  say("only ever sees the latest published release.");
}
