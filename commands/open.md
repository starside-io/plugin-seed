---
description: Open Seedling, in its desktop app or in the browser
argument-hint: [screen to open directly, such as settings]
allowed-tools:
  - Read
  - Bash
  - mcp__seedling__app_status
  - mcp__seedling__app_open
  - mcp__seedling__app_install
  - mcp__plugin_seedling_seedling__app_status
  - mcp__plugin_seedling_seedling__app_open
  - mcp__plugin_seedling_seedling__app_install
---

Open Seedling for the owner, in Seedling.app or in the browser. With
`$ARGUMENTS`, open that screen directly.

The bundled MCP server has three tools for the desktop app: `app_status`,
`app_open` and `app_install`. When they are listed in this session, use them.
When they are not, the CLI does the same:
`node "${CLAUDE_PLUGIN_ROOT}/apps/cli/dist/cli.js"`, called `seedling` below,
with `seedling app status`, `seedling app open` and `seedling app install`.

## The desktop app first

Without `$ARGUMENTS` (the app opens on its first screen), call `app_status`.

- **The app is installed:** `app_open`. It starts its own host, or reuses one
  already running on the same code. Report that it opened, and stop. If the
  available version is newer than the installed one, offer once to update it
  with `app_install`.
- **Not installed, on an Apple Silicon Mac:** say in one line that the desktop
  app is a download from the Seedling release on GitHub, checked against its
  published SHA-256, and ask whether to install it. On yes: `app_install` with
  `confirmedByUser: true`, then `app_open`. On no, use the browser below.
- **Not available** (any other machine), or the install failed: the browser.

Never install the app without the owner's yes in this conversation: it is a
download, and the only one this command makes. Never set `confirmedByUser`
because this command was run. With `$ARGUMENTS`, skip the app and use the
browser, which can open a screen directly.

## The browser

1. Check whether a host is already up before starting a second one:
   `curl -s http://127.0.0.1:4339/health` (or the port in `SEEDLING_PORT`). If
   it answers, reuse it.
2. Otherwise start it from the plugin checkout, in the background so it
   outlives this turn:
   `node "${CLAUDE_PLUGIN_ROOT}/apps/cli/dist/cli.js" serve`.
   If that file, or `packages/ui/dist/index.html`, is missing, the checkout
   has not built yet: run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/plugin-bootstrap.mjs" build` first (a
   minute or two; it builds the UI too). `serve` listens on 127.0.0.1 only,
   on 4339 unless `SEEDLING_PORT` says otherwise, serves the built UI from
   `packages/ui/dist` (or `SEEDLING_UI_DIR`), and refuses while another host
   runs, naming it.
3. Check the UI is there: `curl -s -H 'accept: text/html' http://127.0.0.1:4339/`
   returns the page. If it returns the plain line saying the UI is not built,
   the running host predates the build: run the bootstrap build, then
   `node "${CLAUDE_PLUGIN_ROOT}/apps/cli/dist/cli.js" restart`.
4. Open the page with the platform's opener (`open` on macOS, `xdg-open` on
   Linux, `start` on Windows):
   - no arguments: `http://127.0.0.1:4339/`, the first screen
   - `settings`: `http://127.0.0.1:4339/settings`
   - anything else: open the first screen and say there is no screen by that
     name.
5. Report the URL opened, both file paths and the tool count, which
   `/health` returns.
6. To stop it, stop the process this command started, by its handle. To
   restart a host left running on older code:
   `node "${CLAUDE_PLUGIN_ROOT}/apps/cli/dist/cli.js" restart`.

## Port and process rules

- The port is 4339, or `SEEDLING_PORT`. Never 3000, and never a guess. The dev
  UI (Vite) is on 4340 and proxies to a host started separately.
- To free a port, kill **only** the process LISTENing on it:
  `lsof -ti:PORT -sTCP:LISTEN | xargs kill`. Plain `lsof -ti:PORT` returns
  every PID with any connection to that port, browser tabs included.
- Confirm what is about to be killed first:
  `lsof -iTCP:PORT -sTCP:LISTEN -n -P`. If it is not the Seedling host, do not
  kill it, say what is there.
- One host at a time. It is the single writer to `seedling.db`, and it holds
  `host.lock` to say so.
