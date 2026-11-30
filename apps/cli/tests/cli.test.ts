import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";

import { CLOSING_INSTRUCTION, HOST_VERSION, hostLockPath, liveHostLock, serveMiniHost } from "@seedling/mini-host";

import { USAGE, run, uiDir } from "../src/main.js";
import { MCP_INSTRUCTIONS, hostModule } from "../src/module.js";
import {
  APP_ROOT,
  REPO_ROOT,
  freePort,
  spawnCli,
  stopChildren,
  stopPid,
  throwawayIo,
  waitFor,
  withHost,
  type Captured,
} from "./harness.js";

/**
 * The binary, command by command, against a throwaway pair of files. Most
 * commands run in this process through run(); serve, restart and mcp run as
 * real processes, because they keep one up. Every name is invented.
 */

afterEach(async () => {
  await stopChildren();
});

async function addNotes(io: Captured, texts: string[]): Promise<void> {
  await withHost(io, async (host) => {
    for (const text of texts) await host.api.invoke("sample.add", { text });
  });
}

describe("seedling help", () => {
  it("prints the usage, naming every command, with no dashes of the wrong kind", async () => {
    const io = throwawayIo();
    expect(await run(["help"], io)).toBe(0);
    for (const command of ["serve", "restart", "mcp", "status", "tools", "paths", "export", "import", "verify", "app", "hook", "help"]) {
      expect(io.stdout, command).toContain(`  ${command}`);
    }
    expect(USAGE).not.toMatch(/[\u2013\u2014]/);
    // No command at all is the same as help.
    const bare = throwawayIo();
    expect(await run([], bare)).toBe(0);
    expect(bare.stdout).toBe(USAGE);

    const unknown = throwawayIo();
    expect(await run(["nope"], unknown)).toBe(2);
    expect(unknown.stderr).toContain('Unknown command "nope"');
  });
});

describe("seedling tools and paths", () => {
  it("lists the three tools, one line each, and opens no file to do it", async () => {
    const io = throwawayIo();
    expect(await run(["tools"], io)).toBe(0);
    const lines = io.stdout.trim().split("\n");
    expect(lines.map((line) => line.split(/\s+/).slice(0, 2).join(" "))).toEqual([
      "read sample.list",
      "write sample.add",
      "needs-ok sample.clear",
    ]);
    expect(readdirSync(io.dir)).toEqual([]);
  });

  it("prints where the silo, host.db and the log are, and creates none of them", async () => {
    const io = throwawayIo();
    expect(await run(["paths"], io)).toBe(0);
    expect(io.stdout).toContain(join(io.dir, "seedling.db"));
    expect(io.stdout).toContain(join(io.dir, "host.db"));
    expect(io.stdout).toContain(join(io.dir, "host.log"));
    expect(readdirSync(io.dir)).toEqual([]);

    // host.db sits beside the silo unless told otherwise.
    const beside = throwawayIo();
    beside.env = { ...beside.env, SEEDLING_DB_PATH: join(beside.dir, "elsewhere", "notes.db"), SEEDLING_HOST_DB_PATH: "" };
    await run(["paths"], beside);
    expect(beside.stdout).toContain(join(beside.dir, "elsewhere", "host.db"));
  });
});

describe("seedling status", () => {
  it("says where the files are and that no host is running", async () => {
    const io = throwawayIo();
    expect(await run(["status"], io)).toBe(0);
    expect(io.stdout).toContain(`silo        ${join(io.dir, "seedling.db")}`);
    expect(io.stdout).toContain(`host.db     ${join(io.dir, "host.db")}`);
    expect(io.stdout).toContain(`log         ${join(io.dir, "host.log")}`);
    expect(io.stdout).toContain("host        not running");
    expect(io.stdout).toContain("to review   0");
    expect(io.stdout).toContain("tools       3");
    expect(io.stdout).toContain(`version     ${HOST_VERSION}`);
  });
});

describe("seedling export, import and verify", () => {
  it("exports the notes as JSON and adds them to another silo through the write tool", async () => {
    const io = throwawayIo();
    await addNotes(io, ["The spare key hangs by the back door in Elmwood.", "Prefers oat milk in coffee."]);

    expect(await run(["export", "notes.json"], io)).toBe(0);
    const file = JSON.parse(readFileSync(join(io.dir, "notes.json"), "utf8")) as { notes: Array<{ text: string }> };
    expect(file).toMatchObject({ version: 1, module: "sample" });
    expect(file.notes.map((note) => note.text)).toEqual([
      "Prefers oat milk in coffee.",
      "The spare key hangs by the back door in Elmwood.",
    ]);
    expect(io.stdout).toContain("2 of 2 notes");

    const other = throwawayIo();
    expect(await run(["import", join(io.dir, "notes.json")], other)).toBe(0);
    expect(other.stdout).toContain("Added 2 notes");
    await withHost(other, async (host) => {
      const listed = (await host.api.invoke("sample.list", {})) as { notes: Array<{ text: string }>; total: number };
      // The same order as the export: oldest in first.
      expect(listed.notes.map((note) => note.text)).toEqual(file.notes.map((note) => note.text));
      // Through the registry, so each one is audited.
      expect(host.store.listAudit().filter((entry) => entry.tool === "sample.add")).toHaveLength(2);
    });
  });

  it("refuses a file that is not an export, and says how to call each", async () => {
    const io = throwawayIo();
    writeFileSync(join(io.dir, "other.json"), JSON.stringify({ version: 1, module: "orchard", notes: [] }));
    expect(await run(["import", "other.json"], io)).toBe(1);
    expect(io.stderr).toContain("is not an export of this module");
    expect(await run(["import", "missing.json"], io)).toBe(1);
    expect(existsSync(join(io.dir, "seedling.db"))).toBe(false);

    expect(await run(["import"], io)).toBe(2);
    expect(await run(["export"], io)).toBe(2);
    expect(io.stderr).toContain("Usage: seedling export <file.json>");
  });

  it("verifies that the silo opens and its migrations are current", async () => {
    const io = throwawayIo();
    expect(await run(["verify"], io)).toBe(0);
    expect(io.stdout).toContain("migrations  1 applied, 1 of them just now");
    expect(io.stdout).toContain("The silo opens and its migrations are current.");

    const again = throwawayIo(io.dir);
    expect(await run(["verify"], again)).toBe(0);
    expect(again.stdout).toContain("migrations  1 applied\n");

    const broken = throwawayIo();
    writeFileSync(join(broken.dir, "seedling.db"), "this is not a database, it is a sentence about a garden shed");
    expect(await run(["verify"], broken)).toBe(1);
    expect(broken.stderr).toContain("could not be opened");
  });
});

describe("seedling serve and restart", () => {
  it("serves /health and an /rpc round trip on a port the OS chose, and stops on SIGTERM", async () => {
    const io = throwawayIo();
    const port = await freePort();
    const child = spawnCli(["serve", "--port", String(port)], io.env);
    const banner = await waitFor(child, /Seedling is up on/);
    expect(banner).toContain(`http://127.0.0.1:${port}`);
    const url = `http://127.0.0.1:${port}`;

    const health = await fetch(`${url}/health`);
    expect(health.status).toBe(200);
    const text = await health.text();
    expect(text).toContain('"ok":true');
    expect(JSON.parse(text)).toMatchObject({
      ok: true,
      // The env paths, verbatim.
      silo: io.env["SEEDLING_DB_PATH"],
      hostDb: io.env["SEEDLING_HOST_DB_PATH"],
      tools: 3,
      // The listener is the process that was spawned: no extra child.
      pid: child.pid,
      fingerprint: hostModule.surfaceFingerprint(),
      version: HOST_VERSION,
    });

    const rpc = async (tool: string, input: unknown) => {
      const response = await fetch(`${url}/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tool, input }),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    expect((await rpc("sample.list", {})).body).toEqual({ ok: true, tool: "sample.list", result: { notes: [], total: 0 } });
    expect((await rpc("sample.add", { text: "Sam Rivera waters the ferns on Fridays." })).status).toBe(200);
    expect((await rpc("sample.list", {})).body).toMatchObject({ result: { total: 1 } });
    expect((await rpc("sample.clear", {})).status).toBe(409);

    // The module's config and the log, as Settings reads them.
    expect(await (await fetch(`${url}/host/config`)).json()).toEqual({ config: { listLimit: 50 } });
    expect(await (await fetch(`${url}/host/logs`)).json()).toEqual({
      file: join(io.dir, "host.log"),
      remote: { enabled: false, endpoint: "" },
    });
    expect(existsSync(join(io.dir, "host.log"))).toBe(true);

    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    child.kill("SIGTERM");
    expect(await exited).toBe(0);
    expect(existsSync(hostLockPath(join(io.dir, "host.db")))).toBe(false);
  });

  it("refuses a second host over the same files, naming the first", async () => {
    const io = throwawayIo();
    const first = await serveMiniHost({ module: hostModule, env: io.env, port: 0 });
    try {
      expect(await run(["serve", "--port", "0"], io)).toBe(3);
      expect(io.stderr).toContain(`pid ${process.pid}`);
      expect(io.stderr).toContain(first.url);
    } finally {
      await first.close();
    }
  });

  it("restarts a running host the way it was started", async () => {
    const io = throwawayIo();
    const port = await freePort();
    const child = spawnCli(["serve", "--port", String(port)], io.env);
    await waitFor(child, /Seedling is up on/);
    const lockPath = hostLockPath(join(io.dir, "host.db"));
    expect(await liveHostLock(lockPath)).toMatchObject({ pid: child.pid, port, owner: "cli" });

    const status = throwawayIo(io.dir);
    await run(["status"], status);
    expect(status.stdout).toContain(`running on http://127.0.0.1:${port} (pid ${child.pid})`);

    const restart = throwawayIo(io.dir);
    expect(await run(["restart"], restart)).toBe(0);
    const live = await liveHostLock(lockPath);
    try {
      expect(live).not.toBeNull();
      expect(live!.pid).not.toBe(child.pid);
      expect(live!.port).toBe(port);
      expect(restart.stdout).toContain(`Restarted on http://127.0.0.1:${port} (pid ${live!.pid})`);
    } finally {
      if (live) await stopPid(live.pid);
    }
  });

  it("with nothing running, restart has nothing to do", async () => {
    const io = throwawayIo();
    expect(await run(["restart"], io)).toBe(0);
    expect(io.stdout).toContain("No host is running");
  });

  it("leaves a host the desktop app started to the desktop app", async () => {
    const io = throwawayIo();
    const port = await freePort();
    // This process stands in for the desktop shell: it is alive, so the host stays up.
    const child = spawnCli(["serve", "--port", String(port)], { ...io.env, SEEDLING_PARENT_PID: String(process.pid) });
    await waitFor(child, /Seedling is up on/);
    expect(await run(["restart"], io)).toBe(0);
    expect(io.stdout).toContain("belongs to the desktop app");
    expect(await liveHostLock(hostLockPath(join(io.dir, "host.db")))).toMatchObject({ pid: child.pid, owner: "desktop" });
  });

  it("finds the UI from SEEDLING_UI_DIR, else the workspace build", () => {
    expect(uiDir({ SEEDLING_UI_DIR: "/tmp/example/ui" })).toBe("/tmp/example/ui");
    expect(uiDir({})).toBe(join(REPO_ROOT, "packages", "ui", "dist"));
  });
});

describe("seedling mcp", () => {
  it("answers initialize and lists exactly the six tools over stdio", async () => {
    const io = throwawayIo();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "src/cli.ts", "mcp"],
      cwd: APP_ROOT,
      env: io.env as Record<string, string>,
      stderr: "pipe",
    });
    const client = new Client({ name: "test-assistant", version: "0.0.1" });
    const errors: Error[] = [];
    client.onerror = (error) => errors.push(error);
    await client.connect(transport);
    try {
      expect(client.getServerVersion()).toEqual({ name: "seedling", version: HOST_VERSION });
      expect(client.getInstructions()).toBe(`${MCP_INSTRUCTIONS.join(" ")} ${CLOSING_INSTRUCTION}`);

      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect([...names].sort()).toEqual(
        ["app_install", "app_open", "app_status", "sample_add", "sample_clear", "sample_list"].sort(),
      );

      const added = await client.callTool({ name: "sample_add", arguments: { text: "Jane Doe keeps bees in Elmwood." } });
      expect(added.isError).toBeFalsy();
    } finally {
      await client.close();
    }
    // A line on stdout that is not protocol would have surfaced here.
    expect(errors).toEqual([]);
    // The stdio server takes no host lock.
    expect(existsSync(hostLockPath(join(io.dir, "host.db")))).toBe(false);
  });
});

describe("seedling app", () => {
  function withApp(io: Captured, version: string | null): string {
    const apps = join(io.dir, "Applications");
    if (version !== null) {
      mkdirSync(join(apps, "Seedling.app", "Contents"), { recursive: true });
      writeFileSync(
        join(apps, "Seedling.app", "Contents", "Info.plist"),
        `<plist><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`,
      );
    }
    io.env = { ...io.env, SEEDLING_APP_DIR: apps };
    return join(apps, "Seedling.app");
  }

  it("status says where the app is and which version an install would bring, and opens no silo", async () => {
    const io = throwawayIo();
    const path = withApp(io, "0.0.0-older");
    expect(await run(["app", "status"], io)).toBe(0);
    expect(io.stdout).toContain(`app        0.0.0-older at ${path}`);
    expect(io.stdout).toMatch(/available  (\d+\.\d+\.\d+|none: )/);
    expect(existsSync(io.env["SEEDLING_DB_PATH"]!)).toBe(false);

    const missing = throwawayIo();
    withApp(missing, null);
    expect(await run(["app"], missing)).toBe(0);
    expect(missing.stdout).toContain("app        not installed");
  });

  it("open refuses when there is no app, and an unknown action is a usage error", async () => {
    const io = throwawayIo();
    withApp(io, null);
    expect(await run(["app", "open"], io)).toBe(1);
    expect(io.stdout).toContain("Seedling.app is not installed. Run: seedling app install");
    expect(await run(["app", "nope"], io)).toBe(2);
    expect(io.stderr).toContain('Unknown app action "nope"');
  });
});

describe("the files these tests write", () => {
  it("are all in throwaway directories", () => {
    const io = throwawayIo();
    for (const name of ["SEEDLING_DB_PATH", "SEEDLING_HOST_DB_PATH", "SEEDLING_UI_DIR", "SEEDLING_APP_DIR", "CLAUDE_CONFIG_DIR"]) {
      expect(io.env[name]?.startsWith(tmpdir()), name).toBe(true);
      expect(process.env[name]?.startsWith(tmpdir()), name).toBe(true);
    }
  });
});
