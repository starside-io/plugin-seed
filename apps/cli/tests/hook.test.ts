import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runHook } from "../src/hook.js";
import { run } from "../src/main.js";
import { APP_ROOT, runProcess, stopChildren, throwawayIo, withHost, type Captured } from "./harness.js";

/**
 * The plugin hooks, on throwaway files. Most cases run runHook in this
 * process; one runs the CLI as a real process with the hook JSON on stdin, as
 * Claude Code does. Nothing here reaches GitHub: the update offer reads a
 * cached answer written by the test, and the fetch it is handed fails the
 * test if it is called.
 */

afterEach(async () => {
  await stopChildren();
});

function input(event: string, io: Captured, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    session_id: "3f6c2a1e-0b7d-4e5f-9a8b-1c2d3e4f5a6b",
    transcript_path: join(io.dir, "transcripts", "3f6c2a1e.jsonl"),
    cwd: io.dir,
    hook_event_name: event,
    ...extra,
  });
}

async function hook(event: string, stdin: string, io: Captured): Promise<{ code: number; stdout: string }> {
  io.stdout = "";
  const code = await runHook(event, stdin, io);
  return { code, stdout: io.stdout };
}

function contextOf(stdout: string): string {
  const parsed = JSON.parse(stdout) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  expect(Object.keys(parsed)).toEqual(["hookSpecificOutput"]);
  expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
  return parsed.hookSpecificOutput.additionalContext;
}

/** Claude Code's record of the plugin, in the throwaway CLAUDE_CONFIG_DIR. */
function withPlugin(io: Captured, version: string): void {
  const claude = io.env["CLAUDE_CONFIG_DIR"]!;
  mkdirSync(join(claude, "plugins"), { recursive: true });
  writeFileSync(
    join(claude, "plugins", "installed_plugins.json"),
    JSON.stringify({ plugins: { "seedling@seedling": [{ scope: "user", version, installPath: "/x" }] } }),
  );
  io.fetch = (async () => {
    throw new Error("the hook reached the network");
  }) as typeof fetch;
}

/** The update check's cached answer beside host.db, written as fresh. */
function cachedRelease(io: Captured, tag: string): void {
  writeFileSync(
    join(io.dir, "update-check.json"),
    JSON.stringify({
      checkedAt: new Date().toISOString(),
      latest: {
        version: tag.replace(/^v/, ""),
        tag,
        url: `https://example.test/releases/tag/${tag}`,
        publishedAt: null,
      },
      error: null,
    }),
  );
}

describe("seedling hook, with no files yet", () => {
  it("says nothing for any event and creates no file", async () => {
    const io = throwawayIo();
    for (const [event, name] of [
      ["session-start", "SessionStart"],
      ["pre-compact", "PreCompact"],
      ["session-end", "SessionEnd"],
    ] as const) {
      expect(await hook(event, input(name, io), io), event).toEqual({ code: 0, stdout: "" });
    }
    expect(readdirSync(io.dir)).toEqual([]);
  });
});

describe("seedling hook session-start, the update offer", () => {
  it("says nothing about updates while the check is off, whatever the cache holds", async () => {
    const io = throwawayIo();
    await withHost(io, async () => undefined);
    withPlugin(io, "0.0.1");
    cachedRelease(io, "v0.0.2");
    expect(await hook("session-start", input("SessionStart", io, { source: "startup" }), io)).toEqual({ code: 0, stdout: "" });
  });

  it("offers a newer release in one line once the owner turned the check on, at startup only", async () => {
    const io = throwawayIo();
    await withHost(io, async (host) => host.store.writeSetting("updates.check", true));
    withPlugin(io, "0.0.1");
    cachedRelease(io, "v0.0.2");

    const context = contextOf((await hook("session-start", input("SessionStart", io, { source: "startup" }), io)).stdout);
    expect(context).toMatch(/^Seedling: version 0\.0\.2 of the plugin is out \(0\.0\.1 is installed\)/);
    expect(context).toContain("claude plugin marketplace update seedling && claude plugin update seedling@seedling");
    expect(context.split("\n")).toHaveLength(1);
    expect(context).not.toMatch(/[\u2013\u2014]/);

    // No source at all reads as a startup.
    expect(contextOf((await hook("session-start", input("SessionStart", io), io)).stdout)).toBe(context);
    for (const source of ["resume", "clear", "compact"]) {
      expect((await hook("session-start", input("SessionStart", io, { source }), io)).stdout, source).toBe("");
    }
  });

  it("offers nothing when the installed plugin is current, or the plugin is not installed", async () => {
    const io = throwawayIo();
    await withHost(io, async (host) => host.store.writeSetting("updates.check", true));
    cachedRelease(io, "v0.0.2");
    expect((await hook("session-start", input("SessionStart", io, { source: "startup" }), io)).stdout).toBe("");
    withPlugin(io, "0.0.2");
    expect((await hook("session-start", input("SessionStart", io, { source: "startup" }), io)).stdout).toBe("");
  });
});

describe("seedling hook pre-compact and session-end", () => {
  it("are accepted, print nothing and write nothing", async () => {
    const io = throwawayIo();
    await withHost(io, async (host) => host.store.writeSetting("updates.check", true));
    withPlugin(io, "0.0.1");
    cachedRelease(io, "v0.0.2");
    const before = readdirSync(io.dir).sort();
    expect(await hook("pre-compact", input("PreCompact", io), io)).toEqual({ code: 0, stdout: "" });
    expect(await hook("session-end", input("SessionEnd", io, { reason: "exit" }), io)).toEqual({ code: 0, stdout: "" });
    expect(readdirSync(io.dir).sort()).toEqual(before);
    await withHost(io, async (host) => {
      expect(host.store.listAudit()).toEqual([]);
      expect(host.store.listEvents()).toEqual([]);
    });
  });
});

describe("seedling hook, on bad input and broken files", () => {
  it("exits 0 with nothing on stdout for malformed stdin, another event's JSON, or an unknown event", async () => {
    const io = throwawayIo();
    await withHost(io, async (host) => host.store.writeSetting("updates.check", true));
    withPlugin(io, "0.0.1");
    cachedRelease(io, "v0.0.2");
    for (const stdin of ["", "{ not json", "[]", '"text"', input("SessionEnd", io)]) {
      expect(await hook("session-start", stdin, io), stdin).toEqual({ code: 0, stdout: "" });
    }
    expect(await hook("after-lunch", input("SessionStart", io), io)).toEqual({ code: 0, stdout: "" });
    expect(await runHook(undefined, input("SessionStart", io), io)).toBe(0);
  });

  it("exits 0 with nothing on stdout when host.db is not a database", async () => {
    const io = throwawayIo();
    writeFileSync(join(io.dir, "host.db"), "a sentence about a garden shed, not a database");
    withPlugin(io, "0.0.1");
    cachedRelease(io, "v0.0.2");
    expect(await hook("session-start", input("SessionStart", io, { source: "startup" }), io)).toEqual({ code: 0, stdout: "" });
    expect(existsSync(join(io.dir, "seedling.db"))).toBe(false);
  });

  it("goes through the CLI's hook command, which reads stdin from its Io", async () => {
    const io = throwawayIo();
    await withHost(io, async (host) => host.store.writeSetting("updates.check", true));
    withPlugin(io, "0.0.1");
    cachedRelease(io, "v0.0.2");
    io.stdout = "";
    io.stdin = async () => input("SessionStart", io, { source: "startup" });
    expect(await run(["hook", "session-start"], io)).toBe(0);
    expect(contextOf(io.stdout)).toContain("version 0.0.2");

    const none = throwawayIo();
    expect(await run(["hook", "session-start"], none)).toBe(0);
    expect(await run(["hook"], none)).toBe(0);
    expect(none.stdout).toBe("");
  });
});

describe("seedling hook, as Claude Code runs it", () => {
  it("reads the hook JSON on stdin and prints only the payload", async () => {
    const io = throwawayIo();
    await withHost(io, async (host) => host.store.writeSetting("updates.check", true));
    withPlugin(io, "0.0.1");
    cachedRelease(io, "v0.0.2");
    const result = await runProcess(process.execPath, ["--import", "tsx", "src/cli.ts", "hook", "session-start"], {
      cwd: APP_ROOT,
      env: io.env,
      stdin: input("SessionStart", io, { source: "startup" }),
    });
    expect(result.code).toBe(0);
    expect(result.stdout.endsWith("\n")).toBe(true);
    expect(contextOf(result.stdout.trim())).toContain("version 0.0.2 of the plugin is out");
  });

  it("exits 0 silently on malformed stdin, for every event", async () => {
    const io = throwawayIo();
    for (const event of ["session-start", "pre-compact", "session-end"]) {
      const result = await runProcess(process.execPath, ["--import", "tsx", "src/cli.ts", "hook", event], {
        cwd: APP_ROOT,
        env: io.env,
        stdin: "{ not json",
      });
      expect(result, event).toMatchObject({ code: 0, stdout: "" });
    }
  });
});
