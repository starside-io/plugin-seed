#!/usr/bin/env node
// Packs Seedling as one npm package, @starside/seedling.
//
//   node scripts/pack-npm.mjs            build, assemble .npm-package/, npm pack it
//   node scripts/pack-npm.mjs --no-build assemble from the dist folders as they are
//
// The workspace packages are not on npm, so they travel inside this one as
// bundled dependencies: node_modules/@seedling/{kit,core,mini-host} with their
// compiled dist. Everything they import from npm is an ordinary dependency of
// the package, installed beside it, so it resolves for whatever machine
// installs it.
//
// What else it carries: the CLI (dist/, the `seedling` bin), the built UI
// (ui/, which `seedling serve` hands out) and module.json (the host contract).
// Whatever the module reads at runtime, its migrations included, has to sit
// inside its own dist folder, because dist is all that is copied.
//
// Nothing runs at install: the silo is plain node:sqlite, so there is no
// client to generate. A plugin whose module needs a generated client adds a
// postinstall step here (see docs/SPEC.md section 13).
//
// Publishing is a separate, deliberate step: `npm publish .npm-package`.

import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".npm-package");

const NAME = "@starside/seedling";
const CLI_DIR = "apps/cli";
const UI_DIR = "packages/ui";

/** The workspace packages the CLI needs at runtime, bundled inside the package. */
const BUNDLED = [
  { name: "@seedling/kit", dir: "packages/kit" },
  { name: "@seedling/core", dir: "packages/core" },
  { name: "@seedling/mini-host", dir: "packages/mini-host" },
];

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function run(command, args, cwd = root) {
  process.stdout.write(`> ${command} ${args.join(" ")}\n`);
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

if (!process.argv.includes("--no-build")) {
  run("pnpm", ["build"]);
}

const rootPkg = readJson(join(root, "package.json"));

for (const path of [
  `${CLI_DIR}/dist/cli.js`,
  `${UI_DIR}/dist/index.html`,
  ...BUNDLED.map((bundled) => `${bundled.dir}/dist/index.js`),
]) {
  if (!existsSync(join(root, path))) throw new Error(`Missing ${path}. Build first.`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// The CLI, runnable as a bin. tsc keeps the shebang of src/cli.ts; it is
// added only if a build ever drops it.
cpSync(join(root, CLI_DIR, "dist"), join(out, "dist"), { recursive: true });
const cli = join(out, "dist/cli.js");
const cliSource = readFileSync(cli, "utf8");
if (!cliSource.startsWith("#!")) writeFileSync(cli, `#!/usr/bin/env node\n${cliSource}`);
chmodSync(cli, 0o755);

// The UI the host serves; the CLI finds it at ../ui.
cpSync(join(root, UI_DIR, "dist"), join(out, "ui"), { recursive: true });

// The host contract.
const files = ["dist", "ui", "node_modules/@seedling", "LICENSE", "README.md"];
if (existsSync(join(root, "module.json"))) {
  cpSync(join(root, "module.json"), join(out, "module.json"));
  files.push("module.json");
}

// The workspace packages, with their npm dependencies lifted to the top so npm
// installs them beside the package rather than inside each bundled copy.
const dependencies = {};
for (const bundled of BUNDLED) {
  const pkg = readJson(join(root, bundled.dir, "package.json"));
  for (const [dep, version] of Object.entries(pkg.dependencies ?? {})) {
    if (!String(version).startsWith("workspace:")) dependencies[dep] = version;
  }
  const target = join(out, "node_modules", bundled.name);
  mkdirSync(target, { recursive: true });
  cpSync(join(root, bundled.dir, "dist"), join(target, "dist"), { recursive: true });
  const { scripts, devDependencies, dependencies: _deps, files: _files, private: _private, ...kept } = pkg;
  writeFileSync(join(target, "package.json"), `${JSON.stringify({ ...kept, dependencies: {} }, null, 2)}\n`);
}
// The CLI's own npm dependencies.
for (const [dep, version] of Object.entries(readJson(join(root, CLI_DIR, "package.json")).dependencies ?? {})) {
  if (!String(version).startsWith("workspace:")) dependencies[dep] = version;
}

// npm only packs a bundled dependency that is also listed as a dependency.
// The bundled copy is what installs; the version is never fetched.
for (const bundled of BUNDLED) {
  dependencies[bundled.name] = readJson(join(root, bundled.dir, "package.json")).version;
}

const sortedDependencies = Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)));

const manifest = {
  name: NAME,
  version: rootPkg.version,
  description:
    "Seedling: a local-first plugin with one SQLite file. The host, the UI and the MCP server in one package. Run `seedling serve` for the app, `seedling mcp` for an assistant.",
  license: "Apache-2.0",
  author: "starside.io (https://starside.io)",
  homepage: "https://starside.io",
  repository: { type: "git", url: "git+https://github.com/starside-io/plugin-seed.git" },
  keywords: ["local-first", "sqlite", "mcp"],
  type: "module",
  engines: { node: ">=22.5" },
  bin: { seedling: "dist/cli.js" },
  files,
  dependencies: sortedDependencies,
  bundleDependencies: BUNDLED.map((bundled) => bundled.name),
};
writeFileSync(join(out, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);

// No manifest in the package may still point into the workspace.
const manifests = [join(out, "package.json"), ...BUNDLED.map((bundled) => join(out, "node_modules", bundled.name, "package.json"))];
for (const path of manifests) {
  if (readFileSync(path, "utf8").includes("workspace:")) throw new Error(`${path} still has a workspace: reference.`);
}

cpSync(join(root, "LICENSE"), join(out, "LICENSE"));
writeFileSync(
  join(out, "README.md"),
  `# Seedling

A local-first plugin for one person and the assistants that work for them. One
SQLite file on your machine, no network unless you turn on the plugin update
check.

\`\`\`bash
npx @starside/seedling serve     # the app, at http://127.0.0.1:4339
npx @starside/seedling mcp       # the MCP server, on stdio
npx @starside/seedling status    # where the files are and what is in them
\`\`\`

As an MCP server for any client:

\`\`\`json
{ "command": "npx", "args": ["-y", "@starside/seedling", "mcp"] }
\`\`\`

The silo lives in \`~/Library/Application Support/seedling\` on macOS and
\`\${XDG_DATA_HOME:-~/.local/share}/seedling\` on Linux. \`SEEDLING_DB_PATH\` and
\`SEEDLING_HOST_DB_PATH\` point it elsewhere.

Needs Node 22.5 or later. Everything else, including the Claude Code plugin,
is in the repository.

Built by [starside.io](https://starside.io). Apache 2.0.
`,
);

run("npm", ["pack", "--pack-destination", out], out);
const tarball = readdirSync(out).find((entry) => entry.endsWith(".tgz"));
process.stdout.write(`\nPacked ${NAME}@${rootPkg.version} into ${join(out, tarball ?? "")}\n`);
