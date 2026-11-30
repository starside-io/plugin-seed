<p align="center">
  <img src="docs/logo.svg" alt="{{Name}}" width="160" />
</p>

# {{Name}}

[![License](https://img.shields.io/badge/license-Apache%202.0-blue)](LICENSE)

**Replace this line with one sentence that says what {{Name}} is for.**

Built by [starside.io](https://starside.io). Replace this paragraph with two or
three sentences: what {{Name}} keeps, who it is for, and what an assistant can
do with it. It is local-first: one SQLite file on your machine, a local host on
127.0.0.1, and typed tools any AI assistant can call over MCP.

---

### Why *{{Name}}*?

Replace this section. Say where the name comes from and what problem the plugin
takes away, in plain sentences.

{{Name}} keeps its data in one SQLite file on your machine. Nothing is sent
anywhere. It works on its own as a desktop app, and any AI assistant can read
and write the same file through MCP, with everything a model concludes waiting
for your yes before it is kept.

## Features

| | |
| --- | --- |
| **One file, on your machine** | Everything lives in `{{name}}.db`. No account, no sync, no server. |
| **Typed tools** | Each tool is a `read`, a `write` or a `needs-ok`. Input is validated and every call is audited. |
| **Review** | What you say is stored at once. What a model concludes waits for your yes. |
| **A desktop app** | The same UI in its own window, with nothing to start first. |
| **Updates you agree to** | The update check is off until you turn it on, and installing happens on a click. |
| **Replace this row** | List what the plugin itself does, one row per feature. |

## Use cases

| You want to | {{Name}} gives you |
| --- | --- |
| Replace this row | One line per thing a person would come to {{Name}} for |

## Use it from an AI assistant

{{Name}} is a Claude Code plugin and an MCP server.

Install it as a plugin:

```bash
claude plugin marketplace add {{repo}}
```

```
/plugin install {{name}}@{{name}}
```

Or point any MCP client at the server:

```json
{ "command": "npx", "args": ["-y", "{{npm}}", "mcp"] }
```

The assistant gets the `{{moduleId}}_*` tools, and three more for the desktop
app: `app_status`, `app_open` and `app_install`. A tool that deletes or
overwrites refuses until you have said yes to exactly that.

| Command | Does |
| --- | --- |
| `/{{name}}:open` | Opens {{Name}}, in its desktop app or in the browser |

Replace the table with the plugin's own commands as you add them.

## Installation

### 1. Prerequisites

```bash
# Node 22.5 or later, and pnpm
corepack enable
```

For the desktop app you also need Rust and the Tauri CLI:

```bash
# macOS
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
cargo install tauri-cli
```

### 2. The plugin

```bash
git clone https://github.com/{{repo}}.git
cd {{name}}
pnpm install
pnpm build
```

### 3. The desktop app (optional)

```bash
pnpm desktop
```

This builds `{{Name}}.app` under `apps/desktop/src-tauri/target/release/bundle/macos/`.
Move it to Applications and open it like any other app. On an Apple Silicon Mac
the plugin can also download the build attached to its release: say yes when
`/{{name}}:open` offers it, or run `{{name}} app install`.

## Quick start

```bash
# Start {{Name}} in the browser at http://127.0.0.1:{{hostPort}}
pnpm start serve

# Or open the desktop app you built
open apps/desktop/src-tauri/target/release/bundle/macos/{{Name}}.app

# See where your file lives and whether a host is running
pnpm start status
```

Then:

1. **Replace these steps.** Walk a new owner through the first three things to
   do, each with the screen or the command that does it.

## Before you rely on it

1. **One person, one machine.** There are no accounts and no sync. Copy the
   file yourself if you want it elsewhere.
2. **The desktop app is built and tested on macOS.** The browser version runs
   wherever Node does.
3. **Nothing leaves your machine by itself.** The module never reaches the
   network. The host does in three cases only, each yours to start:
   - **The update check.** Off until you turn it on in Settings. When on, one
     request a day to GitHub's releases API for `{{repo}}`, carrying nothing
     from your file.
   - **The desktop app download.** Only when you ask for it: the Settings
     button, `/{{name}}:open` after a yes, or `{{name}} app install`. It
     fetches the build attached to the release and checks its SHA-256.
   - **A remote log sink.** Off until you turn it on in Settings and give it an
     endpoint. When on, error codes, tool names, versions and stack traces are
     posted there. What you store is never in a log line.
4. **Releases are signed ad hoc.** macOS warns the first time you open a
   downloaded build.
5. **Keep backups.** `pnpm start export <file>` writes what the plugin holds to
   a file.

## Documentation

| | |
| --- | --- |
| [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) | Running it, the CLI, tests, releases, the update check, installing from a checkout |
| [`docs/DESIGN.md`](docs/DESIGN.md) | The design system: tokens, components, copy rules |

## Contributing

[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) covers the conventions a change is
held to. Commits use [gitmoji](https://gitmoji.dev) with
[conventional commits](https://www.conventionalcommits.org), for example
`✨ feat(ui): add the first screen`. Test data is always invented.

## License

Apache 2.0. See [LICENSE](LICENSE).

---

Made with ❤ by [starside.io](https://starside.io)
