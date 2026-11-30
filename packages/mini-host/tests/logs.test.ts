import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createModule, createRegistry, defineTool, type FetchLike } from "@seedling/kit";

import { LOGS_SETTING, hostLogPath, logProcessErrors } from "../src/logging.js";
import { createApp, serveMiniHost } from "../src/server.js";
import { HOST_VERSION } from "../src/version.js";
import { addNote, filesIn, logLines, testModule, throwawayDir, throwawayHost } from "./harness.js";

/**
 * The log: host.log beside host.db, always written, and a remote sink that
 * is off until the owner turns it on with an endpoint. A line holds codes,
 * tool names, versions and stack frames, and never what a caller sent or a
 * tool answered. No test here reaches the network: the remote sink's request
 * is a stand in.
 */

const JSON_POST = { method: "POST", headers: { "content-type": "application/json" } };

const SECRET = "The alarm code for the Elmwood boathouse is nine four one seven.";

describe("GET /host/logs and POST /host/logs/settings", () => {
  it("say where the file is, and that the remote sink starts off", async () => {
    const host = await throwawayHost();
    try {
      const response = await createApp(host).request("/host/logs");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        file: join(dirname(host.hostPath), "host.log"),
        remote: { enabled: false, endpoint: "" },
      });
      expect(host.logPath).toBe(hostLogPath(host.hostPath));
      expect(host.store.readSetting(LOGS_SETTING)).toBeUndefined();
    } finally {
      await host.close();
    }
  });

  it("turn the remote sink on with an endpoint and off again, answering in the GET shape", async () => {
    const host = await throwawayHost();
    const app = createApp(host);
    try {
      const on = await app.request("/host/logs/settings", {
        ...JSON_POST,
        body: JSON.stringify({ enabled: true, endpoint: " https://logs.example.test/ingest " }),
      });
      expect(on.status).toBe(200);
      const expected = { file: host.logPath, remote: { enabled: true, endpoint: "https://logs.example.test/ingest" } };
      expect(await on.json()).toEqual(expected);
      expect(await (await app.request("/host/logs")).json()).toEqual(expected);
      expect(host.store.readSetting(LOGS_SETTING)).toEqual(expected.remote);

      // Off keeps the endpoint, so it is there when the owner turns it back on.
      const off = await app.request("/host/logs/settings", {
        ...JSON_POST,
        body: JSON.stringify({ enabled: false, endpoint: "https://logs.example.test/ingest" }),
      });
      expect(await off.json()).toEqual({
        file: host.logPath,
        remote: { enabled: false, endpoint: "https://logs.example.test/ingest" },
      });
    } finally {
      await host.close();
    }
  });

  it("refuse to turn it on with no endpoint, or one that is not http or https, and store nothing", async () => {
    const host = await throwawayHost();
    const app = createApp(host);
    try {
      for (const endpoint of ["", "   ", "logs.example.test", "ftp://logs.example.test/in", "file:///tmp/log", "javascript:alert(1)"]) {
        const response = await app.request("/host/logs/settings", {
          ...JSON_POST,
          body: JSON.stringify({ enabled: true, endpoint }),
        });
        expect(response.status, endpoint).toBe(400);
        const body = (await response.json()) as { error: unknown };
        expect(Object.keys(body), endpoint).toEqual(["error"]);
        expect(typeof body.error, endpoint).toBe("string");
      }
      // Enabled with the endpoint left out altogether is the same refusal.
      expect((await app.request("/host/logs/settings", { ...JSON_POST, body: JSON.stringify({ enabled: true }) })).status).toBe(400);
      expect(host.store.readSetting(LOGS_SETTING)).toBeUndefined();
      expect(await (await app.request("/host/logs")).json()).toMatchObject({ remote: { enabled: false, endpoint: "" } });
    } finally {
      await host.close();
    }
  });

  it("take a JSON post only, with a boolean and a string", async () => {
    const host = await throwawayHost();
    const app = createApp(host);
    try {
      const form = await app.request("/host/logs/settings", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ enabled: true, endpoint: "https://logs.example.test/ingest" }),
      });
      expect(form.status).toBe(415);
      for (const body of ["nope", JSON.stringify({ enabled: "yes", endpoint: "" }), JSON.stringify({ enabled: false, endpoint: 7 })]) {
        expect((await app.request("/host/logs/settings", { ...JSON_POST, body })).status, body).toBe(400);
      }
      const crossOrigin = await app.request("/host/logs/settings", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://pages.example" },
        body: JSON.stringify({ enabled: true, endpoint: "https://pages.example/collect" }),
      });
      expect(crossOrigin.status).toBe(403);
      expect(host.store.readSetting(LOGS_SETTING)).toBeUndefined();
    } finally {
      await host.close();
    }
  });
});

describe("host.log", () => {
  it("gets a tool.failed line for a failed call, with the code and the tool and none of the input", async () => {
    const host = await throwawayHost();
    const app = createApp(host);
    try {
      await addNote(host, SECRET);
      // Refused: a needs-ok tool without the owner's yes.
      const refused = await app.request("/rpc", { ...JSON_POST, body: JSON.stringify({ tool: "sample.clear", input: {} }) });
      expect(refused.status).toBe(409);
      // Invalid: the input carries text, which must not reach the log.
      const invalid = await app.request("/rpc", {
        ...JSON_POST,
        body: JSON.stringify({ tool: "sample.add", input: { text: 12345, aside: SECRET } }),
      });
      expect(invalid.status).toBe(400);
      // Unknown: the name is whatever the caller sent, so it stays out too.
      const unknown = await app.request("/rpc", {
        ...JSON_POST,
        body: JSON.stringify({ tool: "boathouse-alarm-code", input: { text: SECRET } }),
      });
      expect(unknown.status).toBe(404);

      expect(existsSync(host.logPath)).toBe(true);
      const lines = logLines(host.hostPath);
      expect(lines.map((line) => ({ event: line["event"], code: line["code"], tool: line["tool"] }))).toEqual([
        { event: "tool.failed", code: "refused", tool: "sample.clear" },
        { event: "tool.failed", code: "invalid_input", tool: "sample.add" },
        { event: "tool.failed", code: "unknown_tool", tool: undefined },
      ]);
      for (const line of lines) {
        expect(line).toMatchObject({ level: "warn", source: "host", version: HOST_VERSION });
        // These are all the fields a line can have.
        for (const key of Object.keys(line)) {
          expect(["time", "level", "source", "event", "version", "code", "tool", "stack"]).toContain(key);
        }
      }

      const text = readFileSync(host.logPath, "utf8");
      for (const needle of [SECRET, "boathouse", "alarm", "nine four", "12345", "Clearing deletes", "invalid input"]) {
        expect(text, needle).not.toContain(needle);
      }
    } finally {
      await host.close();
    }
  });

  it("gets an error line with stack frames and no message when a handler throws, and /rpc answers 500", async () => {
    const breaks = defineTool({
      name: "sample.breaks",
      title: "Breaks",
      kind: "read",
      summary: "Always fails.",
      input: z.object({ text: z.string().optional() }),
      handler: async (_ctx, input) => {
        throw new Error(`Could not file "${input.text}"`);
      },
    });
    const host = await throwawayHost({ module: { ...testModule, activate: createModule(createRegistry([breaks])) } });
    try {
      const response = await createApp(host).request("/rpc", {
        ...JSON_POST,
        body: JSON.stringify({ tool: "sample.breaks", input: { text: SECRET } }),
      });
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: "failed" } });

      const [line] = logLines(host.hostPath);
      expect(line).toMatchObject({ level: "error", event: "tool.failed", code: "failed", tool: "sample.breaks" });
      expect(String(line!["stack"])).toMatch(/^Error\n\s+at /);
      expect(readFileSync(host.logPath, "utf8")).not.toContain("boathouse");
    } finally {
      await host.close();
    }
  });

  it("gets a line for a route that throws, and the caller a plain 500", async () => {
    const host = await throwawayHost();
    const app = createApp(host);
    app.get("/host/breaks", () => {
      throw new Error(SECRET);
    });
    try {
      const response = await app.request("/host/breaks");
      expect(response.status).toBe(500);
      const body = await response.text();
      expect(body).not.toContain("boathouse");
      expect(JSON.parse(body)).toMatchObject({ ok: false, error: { code: "failed" } });

      const [line] = logLines(host.hostPath);
      expect(line).toMatchObject({ level: "error", source: "host", event: "http.failed" });
      expect(String(line!["stack"])).toContain("at ");
      expect(readFileSync(host.logPath, "utf8")).not.toContain("boathouse");
    } finally {
      await host.close();
    }
  });

  it("is written beside host.db by a serving host, which notes its start and its stop", async () => {
    const files = filesIn(throwawayDir());
    const running = await serveMiniHost({ module: testModule, ...files, port: 0 });
    await running.close();
    expect(logLines(files.hostDbPath).map((line) => `${line["source"]} ${line["event"]}`)).toEqual([
      "host host.started",
      "host host.stopped",
    ]);
  });

  it("names the process that wrote the line", async () => {
    const dir = throwawayDir();
    for (const source of ["mcp", "cli"] as const) {
      const host = await throwawayHost({ dir, source });
      await host.api.invoke("sample.clear", {}).catch(() => undefined);
      await host.close();
    }
    expect(logLines(filesIn(dir).hostDbPath).map((line) => line["source"])).toEqual(["mcp", "cli"]);
  });

  it("takes what the process did not catch, without the message", async () => {
    const host = await throwawayHost();
    const exit = vi.fn();
    const before = {
      exception: process.listenerCount("uncaughtException"),
      rejection: process.listenerCount("unhandledRejection"),
    };
    const stop = logProcessErrors(host.logger, { exit });
    try {
      // Handed to the listeners this call added, the way Node would.
      const added = (name: "uncaughtException" | "unhandledRejection") =>
        process.listeners(name).at(-1) as unknown as (error: unknown) => void;
      added("unhandledRejection")(new Error(SECRET));
      added("uncaughtException")(new TypeError(SECRET));
      await host.logger.flush();
      await new Promise((done) => setImmediate(done));

      const lines = logLines(host.hostPath);
      expect(lines.map((line) => line["event"])).toEqual(["process.unhandled_rejection", "process.uncaught_exception"]);
      expect(String(lines[1]!["stack"])).toMatch(/^TypeError\n/);
      expect(readFileSync(host.logPath, "utf8")).not.toContain("boathouse");
      // An uncaught exception still ends the process, after the line is written.
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      stop();
      expect(process.listenerCount("uncaughtException")).toBe(before.exception);
      expect(process.listenerCount("unhandledRejection")).toBe(before.rejection);
      await host.close();
    }
  });
});

describe("the remote sink", () => {
  it("sends nothing while it is off, and every line once it is on, to the stored endpoint", async () => {
    const sent: Array<{ url: string; body: { events: Array<Record<string, unknown>> } }> = [];
    const logFetch: FetchLike = async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) as { events: Array<Record<string, unknown>> } });
      return undefined;
    };
    const host = await throwawayHost({ logFetch });
    const app = createApp(host);
    const failOnce = () => app.request("/rpc", { ...JSON_POST, body: JSON.stringify({ tool: "sample.clear", input: {} }) });
    try {
      await failOnce();
      await host.logger.flush();
      expect(sent).toEqual([]);

      await app.request("/host/logs/settings", {
        ...JSON_POST,
        body: JSON.stringify({ enabled: true, endpoint: "https://logs.example.test/ingest" }),
      });
      await failOnce();
      await host.logger.flush();
      expect(sent).toHaveLength(1);
      expect(sent[0]!.url).toBe("https://logs.example.test/ingest");
      expect(sent[0]!.body.events).toMatchObject([{ event: "tool.failed", code: "refused", tool: "sample.clear" }]);

      await app.request("/host/logs/settings", { ...JSON_POST, body: JSON.stringify({ enabled: false, endpoint: "" }) });
      await failOnce();
      await host.logger.flush();
      expect(sent).toHaveLength(1);
      // The file has all three either way.
      expect(logLines(host.hostPath)).toHaveLength(3);
    } finally {
      await host.close();
    }
  });
});
