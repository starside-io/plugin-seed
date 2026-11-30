---
name: seedling
description: Work with Seedling, a local-first plugin that keeps sample notes in one SQLite file on the user's machine. Use this skill whenever the user wants a note added to Seedling, asks what notes Seedling holds, or wants the notes cleared. Trigger on "add a note to Seedling", "note this in Seedling", "what notes are in Seedling", "list my Seedling notes", "clear the Seedling notes", and "open Seedling". Also use before any write to Seedling, because clearing needs the user's yes first.
---

# Seedling

A local-first plugin for one person. One SQLite file, no network (the plugin
update check is the one exception, and stays off until the owner turns it on
in Settings).

Everything below the next section is the part a plugin rewrites. The seed ships
three sample tools, one of each kind, so the whole path from an assistant to
the file can be exercised before any real tool exists. Replace this body with
the procedure for your own tools: when to call which, what needs the owner's
yes, and what never goes in.

## If the tools are missing

The procedure runs on the `sample_*` tools of the bundled MCP server. If they
are not available in a session, nothing in this skill should be simulated: do
not keep notes in a scratch file, and do not answer "what notes are there" as
though the file had been read. Say in one line that the tools are not there
(a fresh install builds itself in the background and the tools appear in the
next session, or after `/mcp` reconnects the server) and stop.

## The three tools

| Tool | MCP name | Kind | What it does |
| --- | --- | --- | --- |
| `sample.list` | `sample_list` | read | Returns the notes, newest first, and the total. Takes an optional `limit`. |
| `sample.add` | `sample_add` | write | Stores one note from `text` and returns it with its id and creation time. |
| `sample.clear` | `sample_clear` | needs-ok | Removes every note and returns how many were removed. Refused unless `confirmedByUser` is `true`. |

- **Read before you answer.** Asked what is stored, call `sample_list` and
  report what came back. An empty list means nothing is stored. Say that.
- **A write is the owner's words.** Call `sample_add` when the owner asked for
  a note to be kept, with the text they gave. Do not add notes on your own
  initiative.
- **Clearing needs a yes to exactly that.** Before `sample_clear`, say how many
  notes will go (from `sample_list`) and that it cannot be undone, and wait
  for the owner's yes in this conversation. Only then pass
  `confirmedByUser: true`. Never set it because the task was asked for.
- **A refusal is an answer.** When a tool returns `refused`, report the reason.
  Do not try to route around it.

## The window

To show the owner the app, call `app_open`, or run `/seedling:open`.
`app_install` downloads the desktop app, and only after the owner said yes.

## The data is real

There is no staging copy. The file the tools write is the owner's file. Never
clear it to tidy up after a test.
