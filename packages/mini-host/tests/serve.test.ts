import { networkInterfaces } from "node:os";
import { describe, expect, it } from "vitest";

import { DEFAULT_PORT, NO_UI_TEXT, resolvePort, serveMiniHost } from "../src/server.js";
import { filesIn, testModule, throwawayDir } from "./harness.js";

/**
 * The host answers on loopback and nowhere else. A single user app has no
 * auth, so an interface it listens on is an interface the silo is readable
 * from.
 */

function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address;
    }
  }
  return null;
}

/** No UI directory from the environment: this test says where the UI is, or that there is none. */
const NO_UI_ENV: NodeJS.ProcessEnv = { ...process.env, SEEDLING_UI_DIR: "" };

describe("serveMiniHost", () => {
  it("listens on 127.0.0.1 and nowhere else", async () => {
    const running = await serveMiniHost({ module: testModule, ...filesIn(throwawayDir()), port: 0 });

    try {
      expect(running.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

      const local = await fetch(`http://127.0.0.1:${running.port}/health`);
      expect(local.status).toBe(200);

      // From the machine's own network address, nothing answers.
      const lan = lanAddress();
      if (lan) {
        await expect(
          fetch(`http://${lan}:${running.port}/health`, { signal: AbortSignal.timeout(1500) }),
        ).rejects.toThrow();
      }
    } finally {
      await running.close();
    }
  });

  it("starts with no UI built and says so on /", async () => {
    const running = await serveMiniHost({ module: testModule, ...filesIn(throwawayDir()), port: 0, env: NO_UI_ENV });
    try {
      const response = await fetch(`${running.url}/`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toMatch(/^text\/plain/);
      expect(await response.text()).toBe(NO_UI_TEXT);
    } finally {
      await running.close();
    }
  });

  it("opens the files the module's own path resolver names when no path is given", async () => {
    const dir = throwawayDir();
    const files = filesIn(dir);
    const running = await serveMiniHost({
      module: testModule,
      port: 0,
      env: { ...NO_UI_ENV, SEEDLING_DB_PATH: files.dbPath, SEEDLING_HOST_DB_PATH: "" },
    });
    try {
      const health = (await (await fetch(`${running.url}/health`)).json()) as { silo: string; hostDb: string };
      expect(health.silo).toBe(files.dbPath);
      // host.db sits beside the silo unless told otherwise.
      expect(health.hostDb).toBe(files.hostDbPath);
    } finally {
      await running.close();
    }
  });

  it("defaults to its own port unless SEEDLING_PORT says otherwise", () => {
    expect(DEFAULT_PORT).toBe(4339);
    expect(resolvePort({})).toBe(4339);
    expect(resolvePort({ SEEDLING_PORT: "4555" })).toBe(4555);
    expect(resolvePort({ SEEDLING_PORT: "nope" })).toBe(4339);
    expect(resolvePort({ SEEDLING_PORT: "4555" }, 0)).toBe(0);
  });
});
