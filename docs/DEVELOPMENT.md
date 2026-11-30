# Developing Seedling

How to run it, what the command line does, how the tests are laid out, how a
release is cut, what the update check does, and how to install the plugin from
a checkout. The design system is in [`DESIGN.md`](DESIGN.md).

<!-- seed-only:start -->
## This is the seed

This repository is plugin-seed, the template a plugin is made from. What the
seed must contain is in [`SPEC.md`](SPEC.md).

A fresh clone has to build, test and run before it is named, so every
per-plugin value is a concrete stand-in. `Seedling` is not a product: it is the
placeholder that `node scripts/init.mjs` replaces, once, with the plugin's own
name. The stand-ins, and the flag that sets each one:

| Value | Seed stand-in | `init.mjs` flag | Default when left out |
| --- | --- | --- | --- |
| Name | `seedling` | `--name` | none, it is asked for |
| Display name | `Seedling` | `--display-name` | the name with a capital, `night-owl` gives `NightOwl` |
| Environment prefix | `SEEDLING_` | derived | the name in capitals, hyphens as underscores |
| Module id | `sample` | `--module-id` | `sample` |
| Host port | `4339` | `--host-port` | `4339` |
| Dev server port | `4340` | `--dev-port` | `4340` |
| Demo host port | `4341` | derived | the host port plus two |
| Bundle id | `dev.seedling.desktop` | `--bundle-id` | `dev.<name>.desktop` |
| Rust crate | `seedling-desktop` | `--crate` | `<name>-desktop` |
| Repository | `starside-io/plugin-seed` | `--repo` | `starside-io/<name>` |
| npm package | `@starside/seedling` | `--npm` | `@starside/<name>` |
| Accent hue | oklch hue `250` | `--hue` | `250` |
| Logo component | `SeedMark` | `--mark` | `<Name>Mark` |
| Root package | `plugin-seed` | derived | the name |

Derived from the name: the package scope `@seedling/*`, the silo file
`seedling.db`, the data folder, the localStorage key `seedling.theme`, the
release asset `Seedling-<version>-macos-arm64.zip`, the plugin id
`seedling@seedling` and the skill folder `skills/seedling/`.

```bash
node scripts/init.mjs
```

It asks for each value in a terminal. `--yes` takes the defaults for whatever
was not given as a flag, and `--dry-run` lists every file it would change and
writes nothing. It has no dependencies, so it runs before or after
`pnpm install`. When the tree was installed first, it runs `pnpm install` again
at the end (unless `--no-install`), because the workspace links are named after
the package scope.

What it does: replaces the stand-ins across the tree in one pass, renames
`skills/seedling/`, rewrites the workspace names in `pnpm-lock.yaml` and the
crate's entry in `Cargo.lock`, sets the hue in `tokens.css` and `favicon.svg`,
replaces `README.md` with a plugin README skeleton from
`scripts/templates/README.md`, and removes this section. It leaves `SPEC.md`,
itself and its template alone. It does not redraw the mark: the sprout stays
until the plugin draws its own. It refuses to run a second time.

The module id is an ordinary word as well as an id, so it is replaced only
where it is an id: a quoted value, a tool or event prefix and an MCP name
prefix. The rest of this document describes the seed as a plugin named
Seedling, and reads correctly for the real plugin after `init`.
<!-- seed-only:end -->

## The network stance

The module declares `network: none` in `module.json` and never reaches the
network. The host makes exactly three kinds of request, each started by the
owner:

- **The update check.** Off until the owner turns it on in Settings. When on,
  one `GET https://api.github.com/repos/starside-io/plugin-seed/releases/latest`
  at most once a day (once an hour after a failure). Nothing the module stores
  is sent.
- **The desktop app download.** Only when the owner asks for it:
  `seedling app install`, the Settings button, `/seedling:open` after a yes, the
  `app_install` MCP tool with `confirmedByUser: true`, or the update button
  when an app is already installed.
- **A remote log sink.** Off until the owner turns it on in Settings and gives
  it an endpoint (the host.db setting `logs.remote`). When on, each log line is
  also posted there as JSON. A log line holds an event name, an error code, a
  tool name, a version and a stack trace with its paths cut down to
  package-relative ones. It never holds tool input, tool output or an error
  message.

The README's privacy note and the Settings screen name the same three. A
plugin that adds a fourth names it in both places.

## Running it

You need Node 22.5 or later (the silo and `host.db` use `node:sqlite`) and
pnpm 10.32.1, which `corepack enable` provides.

```bash
pnpm install
pnpm build
pnpm test
pnpm typecheck
```

`build`, `test` and `typecheck` each run across every workspace package.

```bash
pnpm start serve     # the host: the UI, POST /rpc and /host on http://127.0.0.1:4339
pnpm start status    # where the files are and whether a host is running
pnpm mcp             # the stdio MCP server, as an assistant would start it
pnpm dev             # the UI on the Vite dev server, http://localhost:4340
```

`pnpm start <command>` runs the command line from source through `tsx`. After
a build, `node apps/cli/dist/cli.js <command>` is the same thing compiled.
`pnpm dev` serves the UI alone and proxies `/rpc`, `/host` and `/health` to a
host on 4339, so start `pnpm start serve` beside it.

The files live in `~/Library/Application Support/seedling/` on macOS and
`${XDG_DATA_HOME:-~/.local/share}/seedling/` on Linux: the silo `seedling.db`,
and beside it `host.db`, `host.lock`, `host.log` and `update-check.json`.

| Variable | Sets |
| --- | --- |
| `SEEDLING_PORT` | The host's port, when `--port` is not given. Default 4339. |
| `SEEDLING_DB_PATH` | The silo file. |
| `SEEDLING_HOST_DB_PATH` | The host's own file. Default: `host.db` beside the silo. |
| `SEEDLING_UI_DIR` | The built UI to serve. Default: the packaged or workspace build. |
| `SEEDLING_APP_DIR` | Where the desktop app is installed. Default: `~/Applications`. |
| `SEEDLING_PARENT_PID` | Set by the desktop app: the host exits when that process does. |
| `SEEDLING_SESSION_ID` | The session a tool call is recorded under. Falls back to `CLAUDE_CODE_SESSION_ID`, then a random id. |
| `SEEDLING_AGENT` | The agent name a tool call is recorded under. |

## One host at a time

`seedling serve` takes `host.lock` beside `host.db`: its pid, port, url,
fingerprint, owner (`desktop` or `cli`) and the arguments and environment it
was started with. A second `serve` over the same files refuses, names the one
that is running and exits with status 3. `seedling restart` stops the running
host and starts it again the same way, on the code as it is now. It leaves a
host that belongs to the desktop app alone.

The stdio MCP server takes no lock. Several can share the files with a running
host, through SQLite's WAL mode.

The fingerprint is a hash over every tool's name, kind and input schema plus
the migration checksums. `/health` reports it, and the desktop app uses it to
decide whether a host that is already running is the same code.

## The desktop app

`apps/desktop` is a Tauri window over the same one process host that
`seedling serve` runs. It starts the host with a bundled Node runtime, shows a
splash until `/health` answers, then opens the UI on 127.0.0.1. On quit it
stops the host it started, by that process alone. A host already running the
same code on port 4339 is reused. One running other code is named in the
window and left alone. The window is granted no Tauri commands.

You need Rust 1.89 or later and the Tauri CLI (`cargo install tauri-cli`).

```bash
pnpm desktop:check   # assemble the bundle, then cargo check the shell
pnpm desktop         # build Seedling.app under apps/desktop/src-tauri/target/release/bundle/macos/
```

```bash
pnpm --filter @seedling/desktop dev     # the app from source, with cargo tauri dev
pnpm --filter @seedling/desktop icons   # the icon set, from docs/brand/app-icon.svg
```

`apps/desktop/scripts/bundle.mjs` builds every package but the desktop one,
writes the fingerprint, deploys the CLI with its production dependencies into
`src-tauri/resources/server`, fails on any symlink, and copies the UI build and
the Node binary. Built and checked on macOS.

`.githooks/post-commit` rebuilds the app in the background after a commit that
changes `apps/`, `packages/`, `module.json`, `package.json`, `pnpm-lock.yaml`
or `pnpm-workspace.yaml` (docs and tests excepted), then reopens the app if it
was open and restarts a running `seedling serve`. Turn it on once per checkout:

```bash
git config core.hooksPath .githooks
```

The log is `.git/rebuild-app.log`.

### The app from the plugin

The plugin never builds Seedling.app. `seedling app install` (and the Settings
button, `/seedling:open` after the owner says yes, and the `app_install` MCP
tool) downloads `Seedling-<version>-macos-arm64.zip` from the release tagged
`v<version>` for the running version, refuses it unless its SHA-256 matches the
published one, and puts it in `~/Applications`, or the folder
`SEEDLING_APP_DIR` names. The old app stays until the new one is unpacked and
checked. A plugin update from the update button brings an installed app to the
same version, and installs none where there was none. Apple Silicon only.

The MCP server adds three tools of its own beside the module's. They are not in
`module.json` and do not pass through the registry, so they leave no audit
line:

| Tool | Does |
| --- | --- |
| `app_status` | Whether Seedling.app is installed, where, its version, and the version an install would bring. Reads no network. |
| `app_install` | The download above. Refuses without `confirmedByUser: true`, which an assistant sets only after the owner said yes. |
| `app_open` | Opens the installed app. When there is none, or on a machine it is not built for, says so and what to do instead. |

## The CLI

`apps/cli` is the `seedling` binary. From a checkout, `pnpm start <command>`.

| Command | Does |
| --- | --- |
| `serve [--port <n>]` | Starts the host: the UI, `POST /rpc` and `/host`, on 127.0.0.1 only. Refuses while another host is running. |
| `restart` | Stops the running host and starts it the same way again, on the code as it is now. |
| `mcp` | Starts the stdio MCP server. stdout carries the protocol and nothing else. |
| `status` | The silo, `host.db` and log paths, whether a host is running, how many proposals wait in Review, the tool count and the version. |
| `tools` | Lists the tool surface, one line each: kind, name, title. Opens no file. |
| `paths` | Prints where the silo, `host.db` and the log are. Opens no file. |
| `export <file>` | Writes the notes to a JSON file, read through `sample.list`. |
| `import <file>` | Adds the notes in an exported file through `sample.add`, oldest first. Nothing is deleted. |
| `verify` | Brings the silo up to date, opens it, and checks that its migrations are the ones this build has. |
| `app status` | Whether the desktop app is installed, and the version an install would bring. |
| `app install` | Downloads the desktop app for this version. The only command that reaches the network. |
| `app open` | Opens the installed desktop app. |
| `hook <event>` | One Claude Code plugin hook: `session-start`, `pre-compact` or `session-end`. Reads the hook JSON on stdin and always exits 0. |
| `help` | Prints the usage. |

`export`, `import` and `verify` are kept small as a pattern. Each goes through
the registry or a storage function of the module, and none builds SQL of its
own. A plugin replaces the tools they call and the shape of the file.

## Tests

Vitest, per package, in `tests/**/*.test.ts`.

```bash
pnpm test                          # every package
pnpm --filter @seedling/kit test   # one package
```

- Each package has a `tests/setup.ts` that points every path environment
  variable at a fresh temporary folder, so no test can reach a real silo.
- Each package has a `tests/boundaries.test.ts` that holds its imports to an
  allowlist.
- `packages/kit`: the registry, the fingerprint, and the logger, with a test
  that tool input and output never reach a log line and one that no home
  folder does.
- `packages/core`: the sample tools, the config, the migrations, and
  `tests/gates/manifest.test.ts`, which holds `module.json` to the registry.
- `packages/mini-host`: `rpc`, `mcp`, `serve`, `ui-serve`, `guard`, `host-db`,
  `host-lock`, `concurrency`, `updates`, `desktop-app`, `logs` and `e2e-stdio`.
- `packages/ui`: `client`, `router`, the sample screen and Settings, against a
  fake host that stubs `fetch` per tool.
- `apps/cli`: every command, the hooks and the plugin bootstrap.

Test data is always invented.

## Layout

```
.claude-plugin/        plugin.json and marketplace.json
.githooks/             post-commit and rebuild-app.sh
.mcp.json              the bundled MCP server
hooks/hooks.json       SessionStart
commands/open.md       /seedling:open
skills/seedling/       SKILL.md
module.json            the host contract manifest
config.schema.json     the config the host stores
scripts/               plugin-bootstrap, release-app, pack-npm, smoke-npm, bump, the demo examples
docs/                  DEVELOPMENT.md, DESIGN.md, logo.svg, brand/app-icon.svg
packages/kit/          tool registry, ports, ToolError, fingerprint, logger
packages/core/         the module: tools, config, storage and migrations
packages/mini-host/    host, MCP server, host.db, host.lock, updates, desktop app install
packages/ui/           the React UI: shell, components, the sample screen and Settings
apps/cli/              the command line
apps/desktop/          the Tauri shell and the splash
```

Dependency direction: `kit <- core <- mini-host <- apps/cli <- apps/desktop`.
The mini-host depends on the kit only and receives the module from the CLI,
through `apps/cli/src/module.ts`. The UI imports no workspace package and
talks to the host over HTTP only.

Two manifests, on purpose. `module.json` describes the module to a host:
ports, silo, tools, events, permissions. `.claude-plugin/plugin.json` describes
the plugin to Claude Code. Neither stands in for the other, and they must keep
agreeing on the tool names.

`scripts/demo-seed.example.mjs` and `scripts/demo-shots.example.mjs` are
examples to copy into an untracked `.claude/` folder. The first builds a demo
silo through the host's own API on port 4341. The second takes light and dark
screenshots of it.

## Design rules

1. **Local only.** The host binds to 127.0.0.1 and refuses requests that do not
   come from the owner's machine.
2. **The network is the owner's choice.** The three cases above, each off until
   the owner turns it on or asks for it, and each named in Settings.
3. **The owner's yes is required.** What the owner says is stored at once. What
   a model concludes waits in Review. A `needs-ok` tool refuses without
   `confirmedByUser: true`.
4. **Every tool call is audited.** Counts and outcomes, never content.
5. **Logs never carry module content.** Codes, tool names, versions and stack
   traces only, with no home folder in a path.
6. **Exact pinned versions.** No ranges in any `package.json`.
7. **Plain copy.** Full sentences, no em-dashes or en-dashes, no status pills.
   Errors say what happened.

Conventions: TypeScript strict, ES modules. Each package has `tsconfig.json`
for typecheck and `tsconfig.build.json` for the build, both extending
`tsconfig.base.json`, and the scripts `build`, `typecheck` and `test`. Commits
use gitmoji with conventional commits: `<gitmoji> <type>(<scope>): <subject>`.

## How a plugin install runs

A plugin installed from the marketplace is a checkout with no `node_modules`
and no build output. `.mcp.json` and `hooks/hooks.json` therefore run
`scripts/plugin-bootstrap.mjs`, which has no dependencies:

| Mode | Does |
| --- | --- |
| `mcp` | Builds if needed, then runs `seedling mcp` on this process's stdin and stdout. |
| `hook <event>` | Built: hands stdin to `seedling hook <event>`. Not built: starts the build in the background and, at session start only, says so. |
| `build` | Builds now, in the foreground. |

"Built" means these exist: `packages/kit/dist/index.js`,
`packages/core/dist/index.js`, `packages/mini-host/dist/index.js`,
`packages/ui/dist/index.html` and `apps/cli/dist/cli.js`. A build is
`corepack pnpm install --frozen-lockfile` then `pnpm build`, behind the
`.plugin-build.lock` folder (taken to be stale after 15 minutes), logging to
`.plugin-build.log`. It always exits 0.

### The optional hooks

`hooks/hooks.json` wires `SessionStart` only, with a timeout of 10 seconds. At
session start the hook says one line when the update check is on and a newer
release is out, on `startup` only, and nothing otherwise.

`seedling hook pre-compact` and `seedling hook session-end` are accepted and do
nothing. A plugin that needs them adds a `PreCompact` or `SessionEnd` entry to
`hooks/hooks.json` with a timeout of 5 seconds, running the same bootstrap
command with the event name, and writes what the hook does in
`apps/cli/src/hook.ts`. The entries to paste are in
[`DESIGN.md`](DESIGN.md) under "Optional plugin hooks". A hook always exits 0,
never fails the session, and never reaches the network by itself.

## The npm package

`pnpm pack:npm` builds everything and packs one publishable package,
`@starside/seedling`, into `.npm-package/`. It is not published: that is a
separate, deliberate `npm publish .npm-package`.

```bash
npx @starside/seedling mcp       # the module tools, plus app_open, app_install and app_status, over stdio
npx @starside/seedling serve     # the UI and POST /rpc on 127.0.0.1:4339
npx @starside/seedling status
```

The package carries the `seedling` binary, the built UI, `module.json`, and
the workspace packages (kit, core with its migrations, mini-host) as bundled
dependencies. Their npm dependencies install beside it. Nothing runs at
install.

`pnpm smoke:npm` proves it from the tarball, outside the workspace, in one
temp folder with its own silo, `host.db` and npm cache. It installs the
tarball into a fresh project, runs `seedling help`, `seedling tools` and
`seedling paths`, starts `seedling serve` on a free port and reads `/health`,
`POST /rpc` and the UI, speaks MCP to `seedling mcp`, runs the binary through
`npx --offline`, then removes the folder. The first install fetches the
declared dependencies from the registry. Nothing else touches the network. It
is not part of `pnpm test`.

The Claude Code plugin does not use the npm package: it runs the bootstrap
from the checkout.

## Releases and the update check

The update check is off until the owner turns it on in Settings (the host.db
setting `updates.check`). When it is on, the host asks GitHub for the newest
release of `starside-io/plugin-seed` at most once a day, with a 4 second
timeout, caches the answer in `update-check.json` beside `host.db`, and
compares the release tag with the plugin version Claude Code recorded in
`~/.claude/plugins/installed_plugins.json` (or under `CLAUDE_CONFIG_DIR`). A
newer release shows one line and an Install button at the foot of the app's
rail and on the Settings screen, and the SessionStart hook offers it once per
session. Install runs `claude plugin marketplace update` and then
`claude plugin update`, removes the older copies Claude Code keeps in its
plugin cache, and brings an installed Seedling.app to the same version. The new
version loads when Claude Code restarts. GitHub's `releases/latest` never
answers with a prerelease or a draft, so neither is ever offered.

The routes behind it sit under `/host`, behind the owner guard like the rest:
`GET /host/updates`, and JSON posts to `/host/updates/check`,
`/host/updates/settings` and `/host/updates/install`.

### Cutting a release

One version, in every manifest, moved together by `scripts/bump.mjs`:

```bash
node scripts/bump.mjs 0.2.0      # or: patch, minor, major
```

`pnpm bump 0.2.0` is the same. `--dry-run` prints what would change and writes
nothing. It finds the workspace packages from `pnpm-workspace.yaml` and the
crate from `Cargo.toml`, refuses when the manifests do not already agree, and
edits:

| File | Field |
| --- | --- |
| `package.json` | `version`: what `scripts/pack-npm.mjs` stamps on the npm package |
| `packages/*/package.json`, `apps/*/package.json` | `version`. The one in `packages/mini-host` is the host's version: the MCP server reports it and an app install fetches it |
| `.claude-plugin/plugin.json` | `version`: what the release script and Claude Code read |
| `module.json` | `version` |
| `apps/desktop/src-tauri/tauri.conf.json` | `version`: the app's `CFBundleShortVersionString` |
| `apps/desktop/src-tauri/Cargo.toml` | `[package] version` |
| `apps/desktop/src-tauri/Cargo.lock` | the `seedling-desktop` entry's `version`. Left out, the release build rewrites it and the working tree is no longer the tagged code |

`.claude-plugin/marketplace.json` carries no version. The script runs no git
command. It prints the rest, which is, in order:

1. Commit the bump as `🔖 chore(release): <version>`. With the post-commit hook
   on, that starts rebuilding Seedling.app in the background.
2. Tag the commit `v<version>`, and push the commit and the tag.
3. Publish a GitHub release on that tag. Not a draft and not a prerelease: the
   update check only ever sees the latest published release.
4. Attach the desktop app:

```bash
pnpm release:app
```

It refuses to run off an Apple Silicon Mac, without a `v<version>` tag on
`HEAD`, with uncommitted changes, or before the GitHub release exists. It waits
for the post-commit build (`.git/rebuild-app.lock`), builds again with
`pnpm desktop` if the app is missing, older than the commit or not the tagged
version (or with `--build`), signs a copy of the bundle ad hoc, zips it with
`ditto` into `.release/`, and uploads `Seedling-<version>-macos-arm64.zip` and
its `.sha256` to the release.

## Install the plugin from a checkout

This repository is both a Claude Code plugin and a single plugin marketplace:

```bash
claude plugin marketplace add /path/to/seedling
```

```
/plugin install seedling@seedling
```

To list it in a marketplace file you already maintain, add this to its
`plugins` array, with `source` pointing at a checkout or a git URL:

```json
{
  "name": "seedling",
  "description": "What the plugin does, in one sentence.",
  "source": "/path/to/seedling",
  "category": "productivity"
}
```

A checkout installed this way is copied whole into Claude Code's plugin cache
on every update, `node_modules` and build output included, which is why an
update can take minutes and why older copies are removed after it.

## Using Prisma for the silo

The sample module keeps its silo on plain `node:sqlite`, like `host.db`, so
nothing is generated at install. A plugin that wants Prisma for its silo
touches four places:

1. `pnpm-workspace.yaml`: add the Prisma packages to `onlyBuiltDependencies`
   beside `esbuild`, so pnpm lets their install scripts run.
2. `package.json`: add the `db:*` scripts (`db:generate`, `db:migrate`,
   `db:check`) at the root, forwarding to the module package.
3. `scripts/plugin-bootstrap.mjs`: run `db:generate` between the install and
   the build, so a fresh plugin install has a client before it compiles.
4. `apps/desktop/scripts/bundle.mjs`: check that the query engine for the
   target machine landed in `resources/server`, and fail the bundle when it
   did not.

`scripts/pack-npm.mjs` then needs a `postinstall` that generates the client on
the machine the package lands on.
