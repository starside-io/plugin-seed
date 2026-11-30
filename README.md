<p align="center">
  <img src="docs/logo.svg" alt="plugin-seed" width="120" />
</p>

# plugin-seed

[![GitHub](https://img.shields.io/badge/GitHub-starside--io%2Fplugin--seed-181717?logo=github)](https://github.com/starside-io/plugin-seed)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)
[![Node](https://img.shields.io/badge/node-22%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![SQLite](https://img.shields.io/badge/powered%20by-SQLite-003B57?logo=sqlite)](https://sqlite.org)
[![MCP](https://img.shields.io/badge/works%20with-MCP-000000)](https://modelcontextprotocol.io)
[![Tauri](https://img.shields.io/badge/desktop-Tauri-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)

**The starting point for every local-first plugin in the family.**

Built by [starside.io](https://starside.io). A template repository holding what
[Fellowship](https://github.com/starside-io/fellowship) and
[Reverie](https://github.com/starside-io/reverie) have in common, so the next
plugin starts from a working app and only has to write what it is about.

---

### Why a seed?

Fellowship tracks the people in your life. Reverie keeps what you want
remembered. They are different products built the same way: one SQLite file on
your machine, a local host on 127.0.0.1, typed tools any AI assistant can call
over MCP, a desktop app, and an update check that stays off until you turn it on.

Reverie was made by copying Fellowship and removing the people. plugin-seed is
that work done once, so it never has to be done again.

## What it looks like

The seed as cloned, before any domain code: the sample screen and Settings. The
images follow your GitHub theme.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/notes-dark.png" />
    <img src="docs/screenshots/notes-light.png" alt="The sample Notes screen: a field to add a note, two counts and the list of kept notes" width="820" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/settings-dark.png" />
    <img src="docs/screenshots/settings-light.png" alt="The Settings screen: plugin settings, updates, the desktop app, the files and logs" width="820" />
  </picture>
</p>

## What a plugin gets

| | |
| --- | --- |
| **A module contract** | Tools defined once with `defineTool`, in three kinds: `read`, `write` and `needs-ok`. Input validated, every call audited. |
| **A local host** | `/rpc`, `/health` and `/host/*` on 127.0.0.1 only, with a guard that refuses anything not coming from the owner's machine. |
| **An MCP server** | The module's tools over stdio, plus `app_status`, `app_open` and `app_install`. |
| **A Claude Code plugin** | Plugin and marketplace manifests, hooks, an `open` command, and a bootstrap that builds the plugin on first use. |
| **A desktop app** | A Tauri shell that bundles Node, the host and the UI behind a splash screen. |
| **A UI shell** | Side rail, light and dark themes, shared components, loading and error states, and a Settings screen. |
| **Updates the owner agrees to** | The update check is off by default. Installing an update or the desktop app happens on a click, never by itself. |
| **Review** | What the owner says is stored at once. What a model concludes waits for a yes. |
| **Logs you can ship later** | A local structured log, with an optional remote sink that is off until configured. |
| **Releases** | One version across every manifest, a release script for the desktop app, and an npm package. |

## Built with it

Two plugins share this shape. They are the examples to read when the seed
leaves a question open.

| | |
| --- | --- |
| [**Fellowship**](https://github.com/starside-io/fellowship) | The people in your life, on your own machine: who they are, what they like, the moments you shared, and how close you are. |
| [**Reverie**](https://github.com/starside-io/reverie) | A memory library for one person and the assistants that work for them: what you want remembered, kept in one file you own. |

Both came first and the seed was extracted from them, so each still carries its
own copy of this plumbing. A plugin started today gets it from here.

## Layout

```
.claude-plugin/        plugin and marketplace manifests
.githooks/             rebuild the desktop app after a commit
commands/  hooks/  skills/
scripts/               bootstrap, release, npm packaging, init, bump
docs/                  SPEC.md, DEVELOPMENT.md, DESIGN.md
packages/kit/          tool registry, ports, errors, fingerprint, logger
packages/core/         the module: what the plugin is about
packages/mini-host/    host, MCP server, host.db, updates
packages/ui/           React UI
apps/cli/              command line
apps/desktop/          Tauri shell
```

A new plugin writes `packages/core`, its screens in `packages/ui`, and its
commands and skill. Everything else comes from the seed.

## Where it stands

Every package is built and tested. A fresh clone installs, builds, passes its
tests, serves the UI, answers over MCP and packages as a desktop app, under the
stand-in name `Seedling` with a sample module of three tools, one of each kind.
`Seedling` is not a product. It is the placeholder `scripts/init.mjs` replaces
with a plugin's own name.

## Starting a plugin from it

1. Create a repository from this template and clone it.
2. Install the dependencies:

   ```bash
   pnpm install
   ```

3. Name the plugin. `init` asks for the name, the module id, the ports, the
   bundle id, the repository, the npm package, the accent hue and the logo
   component's name, then rewrites the tree once:

   ```bash
   node scripts/init.mjs
   ```

   `--name lantern --yes` takes every default without asking, and `--dry-run`
   lists what would change and writes nothing.

4. Build, test and run it:

   ```bash
   pnpm build
   pnpm test
   pnpm start serve
   ```

5. Write the module in `packages/core`, its screens in `packages/ui`, and its
   commands and skill. Redraw the mark: `init` renames the logo component and
   leaves the seed's sprout in place.

`init` replaces this README with a plugin README skeleton. The values it
replaces, and their defaults, are listed in
[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).

A release moves one version through every manifest. `scripts/bump.mjs` does
that edit:

```bash
node scripts/bump.mjs 0.2.0
```

It also takes `patch`, `minor` or `major`, refuses when the manifests do not
agree, and prints the commit, tag and release commands to run next.

## What reaches the network

A plugin made from the seed keeps its data in one file on the owner's machine,
and its module never reaches the network. The host does in three cases only,
each started by the owner:

- **The update check.** Off until the owner turns it on in Settings. When on,
  one request a day to GitHub's releases API, carrying nothing the module
  stores.
- **The desktop app download.** Only when the owner asks for it, from Settings,
  the `open` command after a yes, or the command line. The download is checked
  against its published SHA-256.
- **A remote log sink.** Off until the owner turns it on in Settings and gives
  it an endpoint. When on, error codes, tool names, versions and stack traces
  are posted there. Tool input and output are never in a log line.

## Documentation

| | |
| --- | --- |
| [`docs/SPEC.md`](docs/SPEC.md) | The full build spec: what is shared, which copy to take, what stays out |
| [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) | The placeholder values, running it, the CLI, tests, releases, the update check |
| [`docs/DESIGN.md`](docs/DESIGN.md) | The design system: tokens, components, copy rules |

## Contributing

[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) covers the conventions a change is
held to. Commits use [gitmoji](https://gitmoji.dev) with
[conventional commits](https://www.conventionalcommits.org), for example
`✨ feat(kit): add the tool registry`. Test data is always invented.

## License

Apache 2.0. See [LICENSE](LICENSE).

---

Made with ❤ by [starside.io](https://starside.io)
