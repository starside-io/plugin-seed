#!/usr/bin/env node
// Turns the seed into a named plugin by rewriting the tree, once.
//
//   node scripts/init.mjs                         asks for each value
//   node scripts/init.mjs --name lantern --yes    takes every derived default
//   node scripts/init.mjs --name lantern --dry-run
//
// The seed builds and runs as cloned because its placeholders are concrete
// values (the table in docs/DEVELOPMENT.md). Those values are the tokens this
// script replaces. It has no dependencies, so it runs before `pnpm install`.
//
// Flags, each with a prompt when it is left out and stdin is a terminal:
//
//   --name <name>            lowercase, [a-z][a-z0-9-]*
//   --display-name <Name>    letters and digits, the product name
//   --module-id <id>         [a-z][a-z0-9]*, the tool namespace
//   --host-port <n>          the host's default port
//   --dev-port <n>           the Vite dev server's port
//   --bundle-id <id>         the desktop app's bundle identifier
//   --crate <name>           the desktop app's Rust crate
//   --repo <owner/name>      the GitHub repository
//   --npm <name>             the npm package name
//   --hue <0 to 360>         the oklch hue of the accent
//   --mark <Name>            the logo component's name
//
//   --yes         take the derived default for whatever was not given
//   --dry-run     list what would change and write nothing
//   --no-install  do not run `pnpm install` afterwards
//
// What it leaves alone: docs/SPEC.md, this script and scripts/templates/.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The seed's own values: what a fresh clone carries, and what gets replaced. */
const SEED = {
  name: "seedling",
  Name: "Seedling",
  ENV: "SEEDLING",
  moduleId: "sample",
  hostPort: 4339,
  devPort: 4340,
  demoPort: 4341,
  bundleId: "dev.seedling.desktop",
  crate: "seedling-desktop",
  repo: "starside-io/plugin-seed",
  npm: "@starside/seedling",
  hue: 250,
  mark: "SeedMark",
  rootPackage: "plugin-seed",
  rootDescription: "The starting point for local-first plugins in the Fellowship and Reverie family.",
};

/** Folders never read: installed or built output, and local material. */
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "target",
  "gen",
  ".git",
  ".claude",
  ".plugin-build.lock",
  ".npm-package",
  ".release",
]);
/** Paths never read, relative to the root, with forward slashes. */
const SKIP_PATHS = new Set([
  "docs/SPEC.md",
  "scripts/init.mjs",
  "scripts/templates",
  "apps/desktop/src-tauri/binaries",
  "apps/desktop/src-tauri/resources",
  "apps/desktop/src-tauri/fingerprint",
  "LICENSE",
  ".plugin-build.log",
]);

const PNPM_LOCK = "pnpm-lock.yaml";
const CARGO_LOCK = "apps/desktop/src-tauri/Cargo.lock";
const README = "README.md";
const DEVELOPMENT = "docs/DEVELOPMENT.md";
const ROOT_PACKAGE = "package.json";
const README_TEMPLATE = "scripts/templates/README.md";
/** The files that carry the accent hue, with the text around it and how often it appears. */
const HUE_FILES = [
  { path: "packages/ui/src/styles/tokens.css", before: "--hue: ", after: ";", count: 1 },
  { path: "packages/ui/public/favicon.svg", before: "--hue: ", after: ";", count: 1 },
  { path: "docs/DESIGN.md", before: "`", after: "`", count: 2 },
];
/** A test file named after the module id. */
const MODULE_TEST = "packages/core/tests/tools/sample.test.ts";

// ---------------------------------------------------------------------------
// Arguments

const FLAGS = {
  "--name": "name",
  "--display-name": "Name",
  "--module-id": "moduleId",
  "--host-port": "hostPort",
  "--dev-port": "devPort",
  "--bundle-id": "bundleId",
  "--crate": "crate",
  "--repo": "repo",
  "--npm": "npm",
  "--hue": "hue",
  "--mark": "mark",
};
const SWITCHES = { "--yes": "yes", "-y": "yes", "--dry-run": "dryRun", "--no-install": "noInstall", "--help": "help", "-h": "help" };

const USAGE = `node scripts/init.mjs [flags]

  --name <name>            The plugin's name: lowercase letters, digits and
                           hyphens. The CLI, the data folder, the package
                           scope and the plugin id are named after it.
  --display-name <Name>    The product name, letters and digits. Default: the
                           name, capitalized.
  --module-id <id>         The tool namespace, as in <id>.list. Default: ${SEED.moduleId}.
  --host-port <n>          The host's default port. Default: ${SEED.hostPort}.
  --dev-port <n>           The Vite dev server's port. Default: ${SEED.devPort}.
  --bundle-id <id>         Default: dev.<name>.desktop.
  --crate <name>           Default: <name>-desktop.
  --repo <owner/name>      Default: starside-io/<name>.
  --npm <name>             Default: @starside/<name>.
  --hue <0 to 360>         The accent's oklch hue. Default: ${SEED.hue}.
  --mark <Name>            The logo component's name. Default: <Name>Mark.

  --yes                    Take the default for whatever was not given.
  --dry-run                List what would change and write nothing.
  --no-install             Do not run pnpm install afterwards.
  --help                   Print this.
`;

function fail(message) {
  process.stderr.write(`init: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const given = {};
  const switches = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const equals = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const flag = equals >= 0 ? arg.slice(0, equals) : arg;
    if (flag in SWITCHES && equals < 0) {
      switches[SWITCHES[flag]] = true;
    } else if (flag in FLAGS) {
      const value = equals >= 0 ? arg.slice(equals + 1) : argv[(index += 1)];
      if (value === undefined || value === "") fail(`${flag} needs a value.`);
      given[FLAGS[flag]] = value;
    } else {
      fail(`Unknown argument ${arg}. Run with --help for the list.`);
    }
  }
  return { given, switches };
}

// ---------------------------------------------------------------------------
// Values: validation and defaults

const pascal = (name) =>
  name
    .split("-")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join("");

const port = (label) => (value) => {
  const number = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isInteger(number) || number < 1024 || number > 65533) {
    return `${label} must be a whole number from 1024 to 65533.`;
  }
  return null;
};

/** Each value in the order it is asked for: its label, its default and its check. */
const FIELDS = [
  {
    key: "name",
    label: "Name (lowercase, as in the CLI and the data folder)",
    fallback: () => undefined,
    check: (value) =>
      /^[a-z][a-z0-9-]*$/.test(value) && !value.endsWith("-") && !value.includes("--")
        ? null
        : "The name must be lowercase and match [a-z][a-z0-9-]*, with single hyphens and none at the end.",
  },
  {
    key: "Name",
    label: "Display name",
    fallback: (values) => pascal(values.name),
    check: (value) =>
      /^[A-Za-z][A-Za-z0-9]*$/.test(value)
        ? null
        : "The display name must be letters and digits with no spaces: it names the app bundle and the release asset.",
  },
  {
    key: "moduleId",
    label: "Module id (the tool namespace)",
    fallback: () => SEED.moduleId,
    check: (value) => (/^[a-z][a-z0-9]*$/.test(value) ? null : "The module id must match [a-z][a-z0-9]*."),
  },
  { key: "hostPort", label: "Host port", fallback: () => String(SEED.hostPort), check: port("The host port") },
  { key: "devPort", label: "Dev server port", fallback: () => String(SEED.devPort), check: port("The dev port") },
  {
    key: "bundleId",
    label: "Bundle id",
    fallback: (values) => `dev.${values.name}.desktop`,
    check: (value) =>
      /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(value)
        ? null
        : "The bundle id must be dot-separated parts of letters, digits and hyphens, such as dev.name.desktop.",
  },
  {
    key: "crate",
    label: "Rust crate",
    fallback: (values) => `${values.name}-desktop`,
    check: (value) => (/^[a-z][a-z0-9_-]*$/.test(value) ? null : "The crate name must match [a-z][a-z0-9_-]*."),
  },
  {
    key: "repo",
    label: "GitHub repository (owner/name)",
    fallback: (values) => `starside-io/${values.name}`,
    check: (value) =>
      /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value) ? null : "The repository must be written owner/name.",
  },
  {
    key: "npm",
    label: "npm package",
    fallback: (values) => `@starside/${values.name}`,
    check: (value) =>
      /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(value)
        ? null
        : "The npm name must be a lowercase package name, with or without a scope.",
  },
  {
    key: "hue",
    label: "Accent hue (oklch, 0 to 360)",
    fallback: () => String(SEED.hue),
    check: (value) => {
      const number = Number(value);
      return /^\d+(\.\d+)?$/.test(String(value)) && number >= 0 && number <= 360
        ? null
        : "The hue must be a number from 0 to 360.";
    },
  },
  {
    key: "mark",
    label: "Logo component",
    fallback: (values) => `${values.Name}Mark`,
    check: (value) =>
      /^[A-Z][A-Za-z0-9]*$/.test(value)
        ? null
        : "The mark must be a component name: a capital letter, then letters and digits.",
  },
];

/** The checks that need more than one value. */
function checkTogether(values) {
  if (values.hostPort === values.devPort) return "The host port and the dev port must differ.";
  if (values.devPort === values.hostPort + 2) {
    return `The dev port cannot be the host port plus two: the demo scripts start their own host on ${values.hostPort + 2}.`;
  }
  return null;
}

async function collect(given, switches) {
  const interactive = Boolean(process.stdin.isTTY) && !switches.yes;
  const prompt = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const ask = (question) => new Promise((done) => prompt.question(question, (answer) => done(answer.trim())));
  const values = {};

  try {
    for (const field of FIELDS) {
      const fallback = field.fallback(values);
      if (given[field.key] !== undefined) {
        const problem = field.check(given[field.key]);
        if (problem) fail(problem);
        values[field.key] = given[field.key];
        continue;
      }
      if (!interactive) {
        if (fallback === undefined) fail("A name is needed. Pass --name <name>.");
        values[field.key] = fallback;
        continue;
      }
      for (;;) {
        const answer = await ask(fallback === undefined ? `${field.label}: ` : `${field.label} [${fallback}]: `);
        const value = answer === "" ? fallback : answer;
        const problem = value === undefined ? "A name is needed." : field.check(value);
        if (!problem) {
          values[field.key] = value;
          break;
        }
        process.stdout.write(`  ${problem}\n`);
      }
    }
  } finally {
    prompt?.close();
  }

  values.hostPort = Number(values.hostPort);
  values.devPort = Number(values.devPort);
  values.hue = String(Number(values.hue));
  values.demoPort = values.hostPort + 2;
  // The environment prefix: a hyphen is not valid in a variable name.
  values.ENV = values.name.toUpperCase().replace(/-/g, "_");
  const problem = checkTogether(values);
  if (problem) fail(problem);
  return values;
}

// ---------------------------------------------------------------------------
// The tree

const posix = (path) => path.split(sep).join("/");

/** Every file under the root that the rewrite may read, as root-relative paths. */
function listFiles(dir = ROOT, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = posix(relative(ROOT, full));
    if (SKIP_PATHS.has(rel)) continue;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      listFiles(full, found);
    } else if (entry.isFile()) {
      if (entry.name.endsWith(".tsbuildinfo") || entry.name === ".DS_Store") continue;
      found.push(rel);
    }
  }
  return found;
}

/** A file's text, or null for a binary file such as an icon. */
function readText(rel) {
  const buffer = readFileSync(join(ROOT, rel));
  if (buffer.includes(0)) return null;
  return buffer.toString("utf8");
}

// ---------------------------------------------------------------------------
// The replacement inventory

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Every seed token, in one pattern, so the tree is rewritten in a single pass
 * and a new value is never read back as a token. Where two tokens start at the
 * same place the earlier alternative wins, so the longer forms come first.
 *
 * The name tokens are unique in the seed by design, so they are replaced
 * wherever they appear. The module id is an ordinary word as well, so it is
 * replaced only in the forms an id takes: a quoted value, a tool or event
 * prefix ("sample.list"), an MCP name prefix ("sample_list") and the one
 * pattern a test builds from it. The ports are replaced where they stand
 * alone as numbers.
 */
function buildRules(values) {
  const id = escape(SEED.moduleId);
  return [
    { label: "bundle id", source: escape(SEED.bundleId), to: values.bundleId },
    { label: "repository", source: escape(SEED.repo), to: values.repo },
    { label: "npm package", source: escape(SEED.npm), to: values.npm },
    { label: "crate", source: escape(SEED.crate), to: values.crate },
    { label: "mark", source: escape(SEED.mark), to: values.mark },
    { label: "namespaced module id", source: `${escape(SEED.name)}\\.${id}(?![A-Za-z0-9_.])`, to: `${values.name}.${values.moduleId}` },
    { label: "env prefix", source: escape(SEED.ENV), to: values.ENV },
    { label: "display name", source: escape(SEED.Name), to: values.Name },
    { label: "name", source: escape(SEED.name), to: values.name },
    { label: "module id, tool or event prefix", source: `(?<![A-Za-z0-9])${id}\\.(?=[a-z*])`, to: `${values.moduleId}.` },
    { label: "module id, MCP prefix", source: `(?<![A-Za-z0-9])${id}_(?=[a-z*])`, to: `${values.moduleId}_` },
    { label: "module id, quoted value", source: `"${id}"`, to: `"${values.moduleId}"` },
    { label: "module id, test pattern", source: `(?<![A-Za-z0-9])${id}(?=\\[\\._\\])`, to: values.moduleId },
    { label: "host port", source: `(?<![A-Za-z0-9])${SEED.hostPort}(?![A-Za-z0-9])`, to: String(values.hostPort) },
    { label: "dev port", source: `(?<![A-Za-z0-9])${SEED.devPort}(?![A-Za-z0-9])`, to: String(values.devPort) },
    { label: "demo port", source: `(?<![A-Za-z0-9])${SEED.demoPort}(?![A-Za-z0-9])`, to: String(values.demoPort) },
  ];
}

/** Applies every rule in one pass. Returns the new text and a count per rule label. */
function applyRules(text, rules) {
  const pattern = new RegExp(rules.map((rule) => `(${rule.source})`).join("|"), "g");
  const counts = {};
  const out = text.replace(pattern, (match, ...groups) => {
    const index = groups.findIndex((group, at) => at < rules.length && group !== undefined);
    const rule = rules[index];
    counts[rule.label] = (counts[rule.label] ?? 0) + 1;
    return rule.to;
  });
  return { out, counts };
}

function merge(into, counts) {
  for (const [label, count] of Object.entries(counts)) into[label] = (into[label] ?? 0) + count;
}

/**
 * Replaces a literal. With an expected count, it says so when the tree no
 * longer matches it.
 */
function replaceLiteral(text, from, to, expected, where, warnings) {
  const parts = text.split(from);
  const found = parts.length - 1;
  if (expected !== null && found !== expected) {
    warnings.push(`${where}: expected ${expected} of ${JSON.stringify(from)}, found ${found}.`);
  }
  return { out: parts.join(to), found };
}

/**
 * Cargo.lock: the crate's own entry is renamed and moved to where cargo would
 * write it, since the file is sorted by name and cargo run with --locked
 * refuses a lock it would write differently.
 */
function rewriteCargoLock(text, values, warnings) {
  if (values.crate === SEED.crate) return { out: text, changed: 0 };
  const marker = "[[package]]\n";
  const first = text.indexOf(marker);
  if (first < 0) {
    warnings.push(`${CARGO_LOCK}: no [[package]] entries found.`);
    return { out: text, changed: 0 };
  }
  const head = text.slice(0, first);
  const blocks = text
    .slice(first)
    .split(marker)
    .filter((block) => block.length > 0)
    .map((block) => block.replace(/\n+$/, "\n"));
  const nameOf = (block) => /^name = "([^"]+)"/m.exec(block)?.[1] ?? "";

  const own = blocks.findIndex((block) => nameOf(block) === SEED.crate);
  if (own < 0) {
    warnings.push(`${CARGO_LOCK}: no entry named ${SEED.crate}.`);
    return { out: text, changed: 0 };
  }
  if (blocks.some((block) => nameOf(block) === values.crate)) {
    fail(`The crate name ${values.crate} is already a dependency in Cargo.lock. Pick another with --crate.`);
  }
  const [entry] = blocks.splice(own, 1);
  const renamed = entry.replace(`name = "${SEED.crate}"`, `name = "${values.crate}"`);
  let at = blocks.findIndex((block) => nameOf(block) > values.crate);
  if (at < 0) at = blocks.length;
  blocks.splice(at, 0, renamed);
  return { out: head + blocks.map((block) => marker + block).join("\n"), changed: 1 };
}

/** The part of docs/DEVELOPMENT.md that is about the seed itself is cut out. */
function stripSeedOnly(text) {
  return text.replace(/<!-- seed-only:start -->[\s\S]*?<!-- seed-only:end -->\n*/g, "");
}

function fillTemplate(text, values) {
  return text.replace(/\{\{([A-Za-z]+)\}\}/g, (match, key) => (key in values ? String(values[key]) : match));
}

/** Seed tokens that should be gone from a rewritten text. */
const SURVIVORS = new RegExp(`${escape(SEED.name)}|${escape(SEED.rootPackage)}|${escape(SEED.mark)}`, "gi");

// ---------------------------------------------------------------------------
// The run

function alreadyInitialized() {
  const rootPackagePath = join(ROOT, ROOT_PACKAGE);
  if (!existsSync(rootPackagePath)) fail(`No ${ROOT_PACKAGE} at ${ROOT}. Run this from the seed's checkout.`);
  const name = JSON.parse(readFileSync(rootPackagePath, "utf8")).name;
  if (name !== SEED.rootPackage) return `the root package is named ${name}, not ${SEED.rootPackage}`;
  if (!existsSync(join(ROOT, "skills", SEED.name))) return `skills/${SEED.name}/ is gone`;
  return null;
}

async function main() {
  const { given, switches } = parseArgs(process.argv.slice(2));
  if (switches.help) {
    process.stdout.write(USAGE);
    return;
  }

  const done = alreadyInitialized();
  if (done) {
    fail(`This tree has already been initialized (${done}). init runs once, on a fresh copy of the seed.`);
  }

  const values = await collect(given, switches);
  const rules = buildRules(values);
  const warnings = [];
  const totals = {};
  /** rel path -> { text, counts } for every file whose text changes. */
  const writes = new Map();
  const survivors = [];

  for (const rel of listFiles()) {
    const text = readText(rel);
    if (text === null) continue;
    let out = text;
    const counts = {};

    if (rel === PNPM_LOCK) {
      // Only workspace package names live here. The importer paths do not
      // change, so the lockfile stays valid for --frozen-lockfile.
      const scoped = replaceLiteral(out, `@${SEED.name}/`, `@${values.name}/`, null, rel, warnings);
      out = scoped.out;
      if (scoped.found > 0) counts["workspace package name"] = scoped.found;
    } else if (rel === CARGO_LOCK) {
      const lock = rewriteCargoLock(out, values, warnings);
      out = lock.out;
      if (lock.changed > 0) counts["crate entry, renamed and re-sorted"] = lock.changed;
    } else if (rel === README) {
      const templatePath = join(ROOT, README_TEMPLATE);
      if (!existsSync(templatePath)) fail(`${README_TEMPLATE} is missing.`);
      out = fillTemplate(readFileSync(templatePath, "utf8"), values);
      counts["replaced with the plugin README skeleton"] = 1;
    } else {
      if (rel === DEVELOPMENT) {
        const stripped = stripSeedOnly(out);
        if (stripped !== out) counts["seed-only section removed"] = 1;
        out = stripped;
      }
      if (rel === ROOT_PACKAGE) {
        const named = replaceLiteral(out, `"name": "${SEED.rootPackage}"`, `"name": "${values.name}"`, 1, rel, warnings);
        out = named.out;
        counts["root package name"] = named.found;
        const described = replaceLiteral(
          out,
          `"description": "${SEED.rootDescription}"`,
          `"description": "${values.Name}: a local-first plugin with one SQLite file, a local host and an MCP server."`,
          1,
          rel,
          warnings,
        );
        out = described.out;
        if (described.found > 0) counts["root package description"] = described.found;
      }
      const hue = HUE_FILES.find((file) => file.path === rel);
      if (hue) {
        const from = `${hue.before}${SEED.hue}${hue.after}`;
        const replaced = replaceLiteral(out, from, `${hue.before}${values.hue}${hue.after}`, hue.count, rel, warnings);
        out = replaced.out;
        if (replaced.found > 0 && values.hue !== String(SEED.hue)) counts["hue"] = replaced.found;
      }
      const applied = applyRules(out, rules);
      out = applied.out;
      merge(counts, applied.counts);
    }

    if (out !== text) {
      writes.set(rel, { text: out, counts });
      merge(totals, counts);
    }
    if (out.search(SURVIVORS) >= 0) survivors.push(rel);
  }

  for (const file of HUE_FILES) {
    if (!existsSync(join(ROOT, file.path))) warnings.push(`${file.path} is missing, so its hue was not set.`);
  }

  // Renames: anything named after the seed, and the test named after the module id.
  const renames = [];
  const walkNames = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = posix(relative(ROOT, full));
      if (SKIP_PATHS.has(rel) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
      // Children first, so a parent's rename does not move them out from under the walk.
      if (entry.isDirectory()) walkNames(full);
      const renamed = entry.name
        .split(SEED.Name).join(values.Name)
        .split(SEED.name).join(values.name);
      if (renamed !== entry.name) renames.push({ from: rel, to: posix(relative(ROOT, join(dir, renamed))) });
    }
  };
  walkNames(ROOT);
  if (values.moduleId !== SEED.moduleId && existsSync(join(ROOT, MODULE_TEST))) {
    renames.push({ from: MODULE_TEST, to: MODULE_TEST.replace(`${SEED.moduleId}.test.ts`, `${values.moduleId}.test.ts`) });
  }
  for (const { from, to } of renames) {
    if (existsSync(join(ROOT, to))) fail(`Cannot rename ${from}: ${to} already exists.`);
  }

  // Report.
  const say = (text = "") => process.stdout.write(`${text}\n`);
  say(switches.dryRun ? "Dry run. Nothing is written." : `Rewriting the seed as ${values.Name}.`);
  say();
  say("Values");
  const shown = [
    ["name", values.name],
    ["display name", values.Name],
    ["env prefix", `${values.ENV}_`],
    ["module id", values.moduleId],
    ["host port", values.hostPort],
    ["dev port", values.devPort],
    ["demo port", `${values.demoPort} (host port plus two)`],
    ["bundle id", values.bundleId],
    ["crate", values.crate],
    ["repository", values.repo],
    ["npm package", values.npm],
    ["hue", values.hue],
    ["mark", values.mark],
  ];
  for (const [label, value] of shown) say(`  ${label.padEnd(13)} ${value}`);
  say();
  say(`Files ${switches.dryRun ? "that would change" : "changed"}: ${writes.size}`);
  for (const [rel, { counts }] of [...writes].sort(([a], [b]) => a.localeCompare(b))) {
    const detail = Object.entries(counts)
      .map(([label, count]) => `${label} x${count}`)
      .join(", ");
    say(`  ${rel}  (${detail})`);
  }
  say();
  say(`Renames: ${renames.length}`);
  for (const { from, to } of renames) say(`  ${from} -> ${to}`);
  say();
  say("Replacements by kind");
  for (const [label, count] of Object.entries(totals).sort(([a], [b]) => a.localeCompare(b))) {
    say(`  ${label.padEnd(42)} ${count}`);
  }

  if (!switches.dryRun) {
    for (const [rel, { text }] of writes) writeFileSync(join(ROOT, rel), text);
    for (const { from, to } of renames) renameSync(join(ROOT, from), join(ROOT, to));
  }

  if (survivors.length > 0) {
    warnings.push(
      `A seed token is still in: ${survivors.join(", ")}. Read those by hand.`,
    );
  }
  if (warnings.length > 0) {
    say();
    say("Warnings");
    for (const warning of warnings) say(`  ${warning}`);
  }
  if (switches.dryRun) return;

  // A tree installed before the rename still links the old package scope.
  let installed = "not needed";
  if (existsSync(join(ROOT, "node_modules")) && !switches.noInstall) {
    say();
    say("Running pnpm install, so the workspace links follow the new package scope.");
    const result = spawnSync("pnpm", ["install"], { cwd: ROOT, stdio: "inherit" });
    installed = result.status === 0 ? "done" : "failed";
  }

  say();
  say("Left alone on purpose");
  say("  docs/SPEC.md, scripts/init.mjs and scripts/templates/ still name the seed.");
  say("  The mark's drawing is still the seed's sprout. Only the component was");
  say(`  renamed to ${values.mark}. Redraw it in packages/ui/src/app/components/logo.tsx,`);
  say("  packages/ui/public/favicon.svg, apps/desktop/loading/index.html, docs/logo.svg");
  say("  and docs/brand/app-icon.svg, then run the desktop package's icons script.");
  say("  The last three carry the accent as fixed hex colours, which the hue does not reach.");
  say();
  say("Next");
  let step = 0;
  const next = (text) => say(`  ${(step += 1)}. ${text}`);
  if (installed !== "done") {
    next(installed === "failed" ? "pnpm install failed. Run it again: pnpm install" : "pnpm install");
  }
  next("pnpm build");
  next("pnpm test");
  next("pnpm start serve");
  next("Write the module in packages/core, its screens in packages/ui, and the skill and commands.");
  next("Rewrite the descriptions in .claude-plugin/plugin.json, .claude-plugin/marketplace.json, module.json and README.md.");
  const stale = ["target", "resources", "gen"].filter((dir) => existsSync(join(ROOT, "apps/desktop/src-tauri", dir)));
  if (stale.length > 0) {
    say();
    say(`  apps/desktop/src-tauri/{${stale.join(",")}} hold build output made under the seed's names.`);
    say("  They are not rewritten. Delete them, or let pnpm desktop build over them.");
  }
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error));
});
