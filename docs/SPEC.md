# plugin-seed: build spec

The spec for `starside-io/plugin-seed`, the starting point for every plugin in the
Fellowship and Reverie family. It lists what both repos share, which copy to take
where they differ, and what must stay out.

Sources: `starside-io/fellowship` at 0.0.8 and `starside-io/reverie` at 0.0.1.
Reverie was lifted from Fellowship and then tightened, so where the two differ
Reverie is usually the one to copy. The exceptions are called out.

## 1. What the template is

One repo that is, at the same time:

- a module with typed tools over one SQLite file (the silo)
- a local host on 127.0.0.1 that serves `/rpc`, `/health`, `/host/*` and the UI
- a stdio MCP server exposing the module tools plus three host tools
- a Claude Code plugin and its own single-plugin marketplace
- a React UI with a side rail, light and dark themes and a Settings screen
- a Tauri desktop app that bundles Node, the host and the UI behind a splash
- an opt-in update check and an owner-started desktop app download

The template ships one sample tool of each kind (`read`, `write`, `needs-ok`), one
sample screen and Settings, so a fresh clone builds, tests, serves and packages
before any domain code exists.

## 2. Placeholders

Every value below is replaced once when a plugin is created. A `scripts/init.mjs`
that asks for them and rewrites the tree is the first thing to build.

| Placeholder | Fellowship | Reverie | Used in |
| --- | --- | --- | --- |
| `{{name}}` | `fellowship` | `reverie` | root package, CLI bin, MCP server name, plugin name, marketplace name, data directory, `PLUGIN_NAME` |
| `{{Name}}` | `Fellowship` | `Reverie` | `productName`, `{{Name}}.app`, UI title, README |
| `{{NAME}}_` | `FELLOWSHIP_` | `REVERIE_` | env var prefix |
| `{{moduleId}}` | `people` | `memory` | `module.json` id, tool namespace (`people.search`) |
| `{{hostPort}}` | 4319 | 4329 | host default, Tauri `PREFERRED_PORT`, Vite proxy, `commands/open.md` |
| `{{devPort}}` | 4320 | 4330 | Vite dev server |
| `{{bundleId}}` | `dev.fellowship.desktop` | `dev.reverie.desktop` | `tauri.conf.json`, rebuild hook |
| `{{crate}}` | `fellowship-desktop` | `reverie-desktop` | `Cargo.toml`, process name in the rebuild hook |
| `{{repo}}` | `starside-io/fellowship` | `starside-io/reverie` | update check, app download, release script, `plugin.json`, README |
| `{{npm}}` | `@starside/fellowship` | `@starside/reverie` | `scripts/pack-npm.mjs` |
| `{{hue}}` | crimson | forest, oklch hue 155 | accent in `tokens.css` |
| `{{mark}}` | `HearthMark` | `HourglassMark` | logo component, favicon, splash, `docs/logo.svg`, `docs/brand/app-icon.svg` |

Derived from those: package scope `@{{name}}/*`, silo file `{{name}}.db`, data
directory `~/Library/Application Support/{{name}}/` (Linux
`$XDG_DATA_HOME/{{name}}`), localStorage key `{{name}}.theme`, user agent
`{{name}}-update-check`, release asset `{{Name}}-<version>-macos-arm64.zip`, plugin
id `{{name}}@{{name}}`, test temp prefix `{{name}}-test-`.

Ports go up by ten per plugin. The next free pair is 4339 and 4340.

## 3. Layout

```
.claude-plugin/        plugin.json, marketplace.json
.githooks/             post-commit, rebuild-app.sh
.mcp.json
hooks/hooks.json
commands/open.md       plus one command per domain verb
skills/{{name}}/SKILL.md
module.json
config.schema.json
scripts/               plugin-bootstrap.mjs, release-app.mjs, pack-npm.mjs, smoke-npm.mjs, init.mjs
docs/                  DEVELOPMENT.md, DESIGN.md, SPEC.md, logo.svg, brand/app-icon.svg
packages/kit/          tool registry, ports, ToolError, fingerprint (new, see 4)
packages/core/         the module: schemas, tools, domain, storage
packages/mini-host/    host, MCP, host.db, lock, updates, desktop app install
packages/ui/           React SPA
apps/cli/              CLI, published as the `{{name}}` bin
apps/desktop/          Tauri shell
LICENSE  README.md  package.json  pnpm-workspace.yaml  tsconfig.base.json
```

Toolchain, identical in both repos:

- Node `>=22` (22.5 or later in practice, for `node:sqlite`), `pnpm@10.32.1`,
  TypeScript 5.9.3 strict, Vitest 5.1.1, zod 3.25.76, zod-to-json-schema 3.25.2,
  tsx. Exact pinned versions, no ranges.
- Root scripts: `build`, `test`, `typecheck` (each `pnpm -r`), `desktop`,
  `release:app`, `pack:npm`, `smoke:npm`, and from Fellowship `dev`, `start`, `mcp`.
- `pnpm-workspace.yaml`: `packages/*`, `apps/*`, `onlyBuiltDependencies` with
  `esbuild` (add the Prisma entries only if the plugin uses Prisma).
- `tsconfig.base.json`: ES2023, NodeNext, `strict`, `noImplicitOverride`,
  `verbatimModuleSyntax`, `isolatedModules`, declarations and source maps. Each
  package has `tsconfig.json` (typecheck, includes tests) and `tsconfig.build.json`
  (`rootDir: src`, emits `dist`).
- Every package: `"type": "module"`, `exports` to `./dist`, `files: ["dist"]`,
  `"license": "Apache-2.0"`, scripts `build`, `typecheck`, `test`.
- No linter or formatter config in either repo. Keep it that way or add one in the
  template once, not per plugin.

Dependency direction, enforced by a `tests/boundaries.test.ts` allowlist in each
package: `kit <- core <- mini-host <- apps/cli <- apps/desktop`. The UI imports
nothing internal and talks HTTP only.

## 4. The kit (the one piece of new work)

Neither repo has a domain-free package. The registry, ports and fingerprint live in
`core`, and `mini-host` imports `core` directly. For a template, extract
`packages/kit` so `mini-host` depends on the kit and receives the module through
`activate`. Contents, all already written:

- `registry.ts`: `ToolKind = "read" | "write" | "needs-ok"`,
  `defineTool({ name, title, kind, summary, input, handler, auditIds? })`,
  `createRegistry` (rejects duplicate names), `mcpName` (dots to underscores),
  `invokeTool` (zod parse, run, audit every outcome including refusals, emit queued
  events only after the handler commits). Take Reverie's copy and drop
  `CALL_NUMBER_PATTERN`, `DomainError` and the incognito refusal.
- `ToolError` codes: `unknown_tool`, `invalid_input`, `not_found`, `refused`,
  `conflict`, `unavailable`, `not_implemented`.
- `ToolContext`: `{ ports, db, config, now, session, actor, emit, invoke }`.
- `ports.ts`: `HostPorts` with required `storage`, `review`, `bus`, `audit`,
  `settings`, `refs` and optional `models`, `connectors`, `privacy`. Rename
  Fellowship's `personId` on proposals to a neutral `subjectId`.
- `activate(ports) -> { tools, describe(), invoke(name, input, { session }), deliver(event) }`.
- `fingerprint.ts`: `surfaceFingerprint()`, a sha256 over each tool's name, kind and
  JSON schema plus the migration checksums, cut to 16 characters. `/health` reports
  it and the desktop app uses it to decide whether a running host can be reused.

### Logging and error reporting (new, in the kit)

"Errors" above means the typed `ToolError` a tool returns. Reporting is separate,
and neither repo has it: today there is the `audit` table (one row per tool call,
counts only) and the desktop app's raw `host.log`.

- One logger in the kit, used by the host, the MCP server and the CLI. Structured
  JSON lines (`time`, `level`, `source`, `event`, `code`, `tool`, `version`,
  `stack`), written to a rotating file beside `host.db`. Always on, always local.
- Unhandled errors and failed tool calls go through the same logger, so ordinary
  error handling and later shipping are one mechanism.
- A sink interface, `{ name, send(events) }`. The file is the built-in sink. Remote
  sinks are small adapters: a generic HTTP endpoint first, Sentry and OpenTelemetry
  as later options.
- A remote sink is off by default and turned on in Settings with an endpoint, under
  the setting key `logs.remote`, the same pattern as `updates.check`.
- A log event never carries module content: codes, tool names, versions and stack
  traces only. A test in the kit asserts that tool input and output never reach
  the logger.
- This is a third case where the host reaches the network. The README privacy note
  and the Settings header must name it once a plugin ships it.

`module.json` keeps this shape, with every value supplied by the plugin:

```json
{
  "id": "{{moduleId}}", "namespacedId": "{{name}}.{{moduleId}}", "name": "{{Name}}",
  "version": "0.0.1", "description": "", "schemaVersion": 1,
  "permissions": { "network": "none", "files": "none", "connectors": [] },
  "ports": { "required": ["storage","review","bus","audit","settings","refs"], "optional": ["models","connectors","privacy"] },
  "silo": { "tables": [], "search": [] },
  "tools": { "read": [], "write": [], "needsOk": [] },
  "events": { "emits": [], "listens": [] },
  "config": "./config.schema.json"
}
```

Two manifests on purpose: `module.json` describes the module to a host,
`plugin.json` describes the plugin to Claude Code. `tests/gates/manifest.test.ts`
asserts the tool lists in `module.json` match the registry. Keep that test.

## 5. Host

Take Reverie's `packages/mini-host`.

- Hono with `@hono/node-server`. Bound to `127.0.0.1`. Port from `--port`,
  `{{NAME}}_PORT`, else `{{hostPort}}`.
- `ownerGuard()` on every route (Reverie only, keep it): loopback `Host` header
  required, non-GET with a foreign `Origin` or cross-site `Sec-Fetch-Site` gets 403,
  `POST /rpc` without `application/json` gets 415.
- `GET /health` -> `{ ok, silo, hostDb, tools, pid, fingerprint }`.
- `GET /rpc/tools`, `POST /rpc { tool, input }` ->
  `{ ok: true, tool, result }` or `{ ok: false, tool, error: { code, message, detail } }`.
  Status map: 404 unknown or not found, 400 invalid input, 409 refused or conflict,
  503 unavailable, 501 not implemented, 500 otherwise.
- `/host/*`: `audit`, `events`, `config` (GET and POST), `review` and
  `review/:id/:decision`, `updates`, `updates/check`, `updates/settings`,
  `updates/install`, `app`, `app/install`. The review decision route calls the
  module's decide tool by name, so make that name a host option.
- UI: `/assets/*` immutable, `/favicon.svg`, and `index.html` for any other GET that
  accepts HTML. UI directory from `{{NAME}}_UI_DIR`, else the packaged or workspace
  build. A plain text note when no build exists.
- `host.db` beside the silo, plain `node:sqlite`, WAL, `busy_timeout=5000`,
  `foreign_keys ON`, version in `user_version`. Tables: `proposal`,
  `proposal_claim`, `audit`, `setting`, `value`, `event`. Settings are JSON values
  under string keys (`updates.check`, `module.config`).
- `host.lock` beside `host.db`, taken only by `serve`: pid, port, url, fingerprint,
  owner (`desktop` or `cli`), and the argv and env needed for `restart`.
  `{{NAME}}_PARENT_PID` makes the host exit with the desktop app.
- Env vars: `{{NAME}}_PORT`, `_DB_PATH`, `_HOST_DB_PATH`, `_UI_DIR`, `_APP_DIR`,
  `_PARENT_PID`, `_SESSION_ID`, `_AGENT`. Session id falls back to
  `CLAUDE_CODE_SESSION_ID`, then a random UUID.
- Version: one constant read from the host's own `package.json`.

## 6. MCP

Take Reverie's `mcp.ts`: the low-level `Server`, so the registry stays the only
parser, with `zodToJsonSchema` and a flattened top-level object schema.

- Tool description is the summary plus a fixed note per kind. `readOnlyHint` for
  `read`, `destructiveHint` for `needs-ok`.
- Three host tools beside the module tools: `app_status`, `app_open`,
  `app_install` (requires `confirmedByUser: true`).
- `instructions` is an array of sentences. The plugin writes its own, and the
  template keeps the closing one: to open the window call `app_open`, and
  `app_install` downloads the desktop app only after the owner said yes.
- The stdio server takes no host lock. Several can share the files through WAL.
  stdout carries the protocol only.

## 7. Claude Code plugin

- `.claude-plugin/plugin.json`: `name`, `description`, `version`, `author`,
  `license: "Apache-2.0"`, `keywords`, `homepage: "https://starside.io"`,
  `repository`.
- `.claude-plugin/marketplace.json`: `name: "{{name}}"`, `owner`, one plugin with
  `source: "./"`, `category: "productivity"`. No version here.
- `.mcp.json`:

  ```json
  { "mcpServers": { "{{name}}": { "command": "node",
    "args": ["${CLAUDE_PLUGIN_ROOT}/scripts/plugin-bootstrap.mjs", "mcp"],
    "env": { "{{NAME}}_DB_PATH": "${{{NAME}}_DB_PATH:-}" } } } }
  ```

- `hooks/hooks.json`: every hook runs
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/plugin-bootstrap.mjs" hook <event> 2>/dev/null || true`.
  Reverie wires `SessionStart` (timeout 10), `PreCompact` and `SessionEnd`
  (timeout 5). Fellowship wires `SessionStart` only. Ship `SessionStart` and leave
  the other two as documented options.
- `scripts/plugin-bootstrap.mjs`, zero dependencies, modes `mcp | hook <event> | build`.
  It checks a list of expected `dist` outputs, and when they are missing runs
  `corepack pnpm install --frozen-lockfile` then `pnpm build` behind a
  `.plugin-build.lock` directory (stale after 15 minutes), logging to
  `.plugin-build.log`. In hook mode an unbuilt plugin starts the build detached and
  tells the session it is building. It always exits 0.
- `commands/open.md` is generic: app status, install with consent, open, else the
  browser path. Other commands are domain. Frontmatter: `description`,
  `argument-hint`, `allowed-tools`.
- `skills/{{name}}/SKILL.md`: frontmatter `name` and `description` with trigger
  phrases, plus an "If the tools are missing" section.

## 8. Updates and releases

The rule both repos hold to: the host reaches the network in two cases only, both
started by the owner. State it in the README privacy note and in Settings.

- Update check, `updates.ts`: setting `updates.check`, off by default. When on, at
  most once a day it asks `https://api.github.com/repos/{{repo}}/releases/latest`
  (4 second timeout, retry after an hour on failure, result cached in
  `update-check.json` beside `host.db`). Drafts and prereleases are never offered.
  Installed version comes from `installed_plugins.json` under `CLAUDE_CONFIG_DIR`
  or `~/.claude`.
- Install on click only: `claude plugin marketplace update {{name}}` then
  `claude plugin update {{name}}@{{name}} --scope <scope>`, then prune old cached
  versions, then bring an installed desktop app to the same version.
- SessionStart offer: one line, on `startup` only, only when the setting is on and
  an update exists.
- Desktop app download, `desktop-app.ts`: asset
  `{{Name}}-<version>-macos-arm64.zip` plus `.sha256` from the release tagged
  `v<version>`, hash verified, unpacked with `ditto`, old app swapped only after the
  new one checks out, installed to `~/Applications` or `{{NAME}}_APP_DIR`. Apple
  Silicon only.
- `scripts/release-app.mjs`: refuses unless on Apple Silicon, version from
  `plugin.json`, tag `v<version>` on HEAD, clean tree, GitHub release exists. Waits
  for a running rebuild, builds if stale, ad hoc signs, zips, writes the hash,
  uploads with `gh release upload --clobber`.
- Cutting a release: bump the version in lockstep (root and every package
  `package.json`, `plugin.json`, `module.json`, `tauri.conf.json`, `Cargo.toml` and
  its lock entry), commit as `🔖 chore(release): <version>`, tag, push commit and
  tag, publish the GitHub release, run `pnpm release:app`. A `scripts/bump.mjs`
  that does the lockstep edit belongs in the template, since both repos do it by
  hand.
- npm: `scripts/pack-npm.mjs` assembles `.npm-package/` as `{{npm}}` with the
  workspace packages bundled, and `scripts/smoke-npm.mjs` installs and exercises the
  tarball. Publishing stays manual.

## 9. Desktop shell

Identical in both apart from names. Take Reverie's `apps/desktop`.

- `tauri.conf.json`: `productName`, `identifier`, `version`,
  `build.frontendDist: "../loading"`, `app.windows: []` (the window is built in
  Rust), bundle target `app`, `externalBin: ["binaries/node"]`, resources
  `server/` and `ui/`. `capabilities/default.json` grants no Tauri commands.
- `main.rs`: preferred port `{{hostPort}}`, 45 second startup budget, splash shown
  for at least 1400 ms. It reuses a running host whose `/health` fingerprint
  matches, reports a blocked start when a different one answers, otherwise starts
  the bundled Node sidecar (`server/dist/cli.js serve --port N`) on the preferred
  port or an OS-chosen one. Window `main`, 1280 by 840, minimum 900 by 600. On exit
  it stops only the child it started. Fellowship instead stops a mismatched host;
  the template takes Reverie's behavior.
- Splash, `loading/index.html`: one self-contained file, inline CSS with `--page`,
  `--ink`, `--muted` for light and dark from `prefers-color-scheme`, the inline
  mark, the name and a rise animation with reduced-motion support. Only the mark
  and name change per plugin.
- `scripts/bundle.mjs`: build everything but the desktop package, write the
  fingerprint, `pnpm deploy --prod` the CLI into `resources/server`, fail on any
  symlink, copy the UI build and the Node binary.
- Scripts: `app`, `dev`, `check`, `icons` (`cargo tauri icon` from
  `docs/brand/app-icon.svg`).

## 10. UI and UX

Take Reverie's shell for the font fix and the rail, and Fellowship's wider set of
primitives.

- Stack: Vite 8, React 19, Tailwind 4 through `@tailwindcss/vite`, `tw-animate-css`,
  `radix-ui`, `class-variance-authority`, `clsx`, `tailwind-merge`, `lucide-react`.
  Alias `@/` to `src`. Dev server on `{{devPort}}` proxying `/rpc`, `/host` and
  `/health` to the host.
- `styles/tokens.css`: shadcn token names in `@theme inline` (`background`,
  `foreground`, `card`, `popover`, `primary`, `secondary`, `muted`, `accent`,
  `destructive`, `border`, `input`, `ring`, `sidebar-*`) plus `thread`, `positive`,
  `negative`, `warning`. Light on `:root`, dark on `.dark`, all oklch. Sand
  neutrals in light, charcoal in dark. `--radius: 0.625rem`. Only `{{hue}}` changes
  per plugin.
- Font: the system sans stack, named outright in `--font-sans`. Fellowship still has
  `--font-sans: var(--font-sans)`, which drops the app to a serif. Do not copy that
  line.
- `app/theme.tsx`: `.dark` class on `<html>`, stored under `{{name}}.theme`, system
  preference as the fallback.
- `lib/router.ts`: History API router (`parseRoute`, `hrefOf`, `navigate`,
  `useRoute`, `useLinkHandler`). No router library.
- `client.ts` and `lib/use-rpc.ts`: `rpc(tool, input)`, `RpcError` with the tool
  codes plus `failed` and `unreachable`, `useRpc` for reads, `useWrite` for writes,
  and a global `invalidate()` that refetches every read after a write. No query
  library.
- Shell: a `w-56` rail with the mark and name, the screen links with Settings among
  them, and a foot holding the update line, "Local only, 127.0.0.1" and the theme
  toggle. Main area `max-w-6xl p-6 lg:p-8`. Unknown routes say "Nothing at {path}".
- Components to ship: the `ui/` primitives (alert, button, card, checkbox, dialog,
  input, label, popover, scroll-area, select, separator, skeleton, table, tabs,
  textarea, tooltip), `ds/` (section-card, stat-card, stat-row, empty-state,
  kbd-chip), `page-header`, `states` (`Loading`, `Spinner`, `Failure`, `Thin`),
  `confirm` (`ConfirmDialog`), `updates`, `logo`, and Fellowship's Cmd+K `palette`
  as an option.
- Settings screen, in this order:
  1. Header: "Everything here is local. Nothing in this app reaches the network by
     itself, apart from the update check below once you turn it on."
  2. Plugin settings, supplied by the plugin.
  3. Updates: the opt-in checkbox, "Check now", "Install <version>", and the manual
     command.
  4. Desktop app: installed version and the download button, hidden where
     unsupported.
  5. The files: silo path, host path and tool count from `/health`. Fellowship has
     this, Reverie does not. Add it to the template.
  6. Logs: where the local log file is, and the opt-in remote sink with its
     endpoint and a plain statement of what is sent.
- UX rules shared by both:
  - Plain full sentences. No em-dashes or en-dashes anywhere.
  - Say what goes over the network, at the place where it happens.
  - Errors say what happened. Thin data reads "not enough yet", not a number.
  - What the owner says is stored at once. What a model concludes waits in Review.
    Destructive tools need `confirmedByUser: true`.
  - No status pills. Reverie shows the review count as a plain number in the rail;
    Fellowship uses count badges and a README status badge. The template takes
    Reverie's approach.
- No first-run screen exists in either UI. First run is the splash plus the
  SessionStart offer of `/{{name}}:setup`.

## 11. License

- `LICENSE`: the full Apache 2.0 text. `"license": "Apache-2.0"` in every
  `package.json`, in `plugin.json`, in `Cargo.toml` and in the npm package.
- README: a license badge and a closing "License" section.
- Neither repo has a `NOTICE` file, a third-party license list, or anything about
  licenses in Settings. If the template should show licenses in Settings, that is
  new work: generate the list at build time and add a sixth Settings section.

## 12. Repo hygiene

- `.githooks/post-commit`: when a commit touches `apps/`, `packages/`,
  `module.json`, `package.json`, `pnpm-lock.yaml` or `pnpm-workspace.yaml` (not
  docs or tests), it starts `.githooks/rebuild-app.sh` in the background. Enabled
  with `git config core.hooksPath .githooks`.
- `rebuild-app.sh`: lock and pending files under `.git/`, log at
  `.git/rebuild-app.log`, runs `pnpm desktop`, then quits the running app by bundle
  id, restarts the host and reopens the app. Find the app with
  `pgrep -x {{crate}}` as Reverie does. Fellowship's `pgrep -f` matches too much.
- `.gitignore`: `node_modules/`, `dist/`, `*.tsbuildinfo`, `*.db*`, `*.sqlite`,
  `.env*` with `!.env.example`, `.DS_Store`, `.plugin-build.lock/`,
  `.plugin-build.log`, `.npm-package/`, `.release/`, and in `apps/desktop` the
  `binaries`, `resources`, `target`, `gen` and `fingerprint` paths.
- No CI in either repo.
- Commits: gitmoji plus Conventional Commits, `✨ feat(ui): add the recall inspector`.
- Tests: Vitest per package, `tests/**/*.test.ts`. A `tests/setup.ts` points every
  path env var at an `mkdtemp` folder so no test can reach a real silo. Generic
  suites to carry over: `boundaries`, `gates/manifest`, `fingerprint`, `rpc`, `mcp`,
  `serve`, `ui-serve`, `host-db`, `host-lock`, `concurrency`, `updates`,
  `desktop-app`, `e2e-stdio`, and in the UI `client`, `router` and a fake host that
  stubs `fetch` per tool. Test data is always invented.
- README, same section order in both: centered logo, title, badges, bold tagline,
  "Built by starside.io" intro, "Why *Name*?", Features, Use cases, "Use it from an
  AI assistant", Installation (prerequisites, the plugin, the desktop app), Quick
  start, "Before you rely on it", Documentation, Contributing, License, footer.
- `docs/DEVELOPMENT.md`: network stance, running it, one host at a time, the
  desktop app, the CLI, tests, layout, design rules, how a plugin install runs, the
  npm package, releases and the update check, installing from a checkout.
  `docs/DESIGN.md` from Fellowship, minus its stale Next.js paths.
- CLI, `apps/cli`: `serve [--port]`, `restart`, `mcp`, `status`, `tools`,
  `paths`, `app status|install|open`, `hook <event>`, `help`. `export`, `import` and
  `verify` are worth keeping as a pattern with plugin-supplied content.
- Untracked `.claude/` kit for demos: `launch.json` with a demo host on its own
  port and every path env var pointed at `.claude/demo-silo`, `demo-seed.mjs`
  (seeds through the host API, never raw SQL), `demo-shots.mjs` (light and dark
  screenshots), `screenshots/`, `linkedin-posts.md`. Ship the two scripts as
  `scripts/demo-seed.example.mjs` and `scripts/demo-shots.example.mjs`.

## 13. What stays out

- Schemas, domain logic, storage schema and migrations, search, embeddings, and
  every tool except the three samples.
- Connectors and adapters: `connector-chat-export`, `connector-transcripts`,
  `adapter-markdown`, `adapter-memory-tool`, `graph`.
- Host routes and ports tied to one domain: media and avatars, drafting, models,
  embedding hooks, rescoring, the Fellowship link.
- Every screen except the sample screen and Settings, and the domain components
  beside them.
- Commands other than `open`, the skill body, `docs/SPEC.md`, the marks and brand
  folder, eval sets, demo silos, screenshots and post drafts.
- Prisma. Both plugins use it for the silo, but it is the storage choice of the
  module, not of the scaffold. Ship the sample module on `node:sqlite` like
  `host.db`, and document the four Prisma touch points for plugins that want it:
  `onlyBuiltDependencies`, the `db:*` scripts, `db:generate` in the bootstrap, the
  engine check in `bundle.mjs`.

## 14. Build order

1. Copy Reverie, delete everything in section 13, replace names with placeholders.
2. Extract `packages/kit` and make `mini-host` module-agnostic.
3. Write the sample module, sample screen and the "files" section in Settings.
4. Add Fellowship's missing primitives, `DESIGN.md` and the `dev`, `start`, `mcp`
   root scripts.
5. Write `scripts/init.mjs` and `scripts/bump.mjs`.
6. Prove it: init a throwaway plugin, then `pnpm build`, `pnpm test`, `serve`, the
   stdio MCP handshake, `pnpm desktop`, and a plugin install from the checkout.

## 15. Open decisions

- Template repo with an init script, or a `create-starside-plugin` generator.
- Whether Fellowship and Reverie are later moved onto the kit, or only new plugins
  use it.
- A licenses section in Settings and a `NOTICE` file (section 11).
- Adding CI and a linter once, in the template.
- Signing: releases are ad hoc signed today, so macOS warns on first open.
