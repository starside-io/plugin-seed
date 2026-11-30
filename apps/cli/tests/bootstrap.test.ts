import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { REPO_ROOT, runProcess, throwawayIo, withHost } from "./harness.js";

/**
 * The built checkout, as the plugin runs it: scripts/plugin-bootstrap.mjs in
 * `hook` mode hands over to dist/cli.js, and dist/cli.js runs as a bin.
 *
 * This reads build output, so it only runs on a checkout that is built
 * (`pnpm build` at the root). On one that is not, it is skipped rather than
 * left to start a build: the bootstrap would start one in the background.
 * Nothing here reaches the network: the update offer reads a cached answer.
 */

const SCRIPT = join(REPO_ROOT, "scripts", "plugin-bootstrap.mjs");
const CLI = join(REPO_ROOT, "apps", "cli", "dist", "cli.js");

/** The outputs the bootstrap itself looks for before it hands over. */
const BUILT = [
  "packages/kit/dist/index.js",
  "packages/core/dist/index.js",
  "packages/mini-host/dist/index.js",
  "packages/ui/dist/index.html",
  "apps/cli/dist/cli.js",
].every((file) => existsSync(join(REPO_ROOT, file)));

describe.skipIf(!BUILT || !existsSync(SCRIPT))("the built checkout", () => {
  it("has a CLI that starts with a shebang and answers help, tools and paths with no host running", async () => {
    expect(readFileSync(CLI, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);

    const io = throwawayIo();
    const help = await runProcess(process.execPath, [CLI, "help"], { cwd: io.dir, env: io.env });
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("serve");
    expect(help.stdout).toContain("mcp");

    const tools = await runProcess(process.execPath, [CLI, "tools"], { cwd: io.dir, env: io.env });
    for (const name of ["sample.list", "sample.add", "sample.clear"]) expect(tools.stdout).toContain(name);

    const paths = await runProcess(process.execPath, [CLI, "paths"], { cwd: io.dir, env: io.env });
    expect(paths.stdout).toContain(io.env["SEEDLING_DB_PATH"]);
    expect(paths.stdout).toContain(io.env["SEEDLING_HOST_DB_PATH"]);
  });

  it("hands session-start to the CLI and returns valid SessionStart hook JSON, or nothing", async () => {
    const io = throwawayIo();
    await withHost(io, async (host) => host.store.writeSetting("updates.check", true));
    const claude = io.env["CLAUDE_CONFIG_DIR"]!;
    mkdirSync(join(claude, "plugins"), { recursive: true });
    writeFileSync(
      join(claude, "plugins", "installed_plugins.json"),
      JSON.stringify({ plugins: { "seedling@seedling": [{ scope: "user", version: "0.0.1", installPath: "/x" }] } }),
    );
    writeFileSync(
      join(io.dir, "update-check.json"),
      JSON.stringify({
        checkedAt: new Date().toISOString(),
        latest: { version: "0.0.2", tag: "v0.0.2", url: "https://example.test/releases/tag/v0.0.2", publishedAt: null },
        error: null,
      }),
    );

    const stdin = JSON.stringify({
      session_id: "5c4b3a29-1807-4f6e-8d5c-4b3a29180716",
      transcript_path: join(io.dir, "t.jsonl"),
      cwd: io.dir,
      hook_event_name: "SessionStart",
      source: "startup",
    });
    const result = await runProcess(process.execPath, [SCRIPT, "hook", "session-start"], { cwd: io.dir, env: io.env, stdin });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(Object.keys(parsed)).toEqual(["hookSpecificOutput"]);
    expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(parsed.hookSpecificOutput.additionalContext).toContain("version 0.0.2 of the plugin is out");

    // Malformed stdin, and the two events that do nothing, through the same path: nothing, and still 0.
    expect(await runProcess(process.execPath, [SCRIPT, "hook", "session-start"], { cwd: io.dir, env: io.env, stdin: "nope" })).toMatchObject({
      code: 0,
      stdout: "",
    });
    for (const event of ["pre-compact", "session-end"]) {
      expect(await runProcess(process.execPath, [SCRIPT, "hook", event], { cwd: io.dir, env: io.env, stdin }), event).toMatchObject({
        code: 0,
        stdout: "",
      });
    }
  });
});
