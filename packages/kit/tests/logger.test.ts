import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  createLogger,
  createRegistry,
  defineTool,
  fileSink,
  httpSink,
  invokeTool,
  stackOf,
  ToolError,
  type FetchLike,
  type LogEvent,
  type LogSink,
} from "../src/index.js";
import { testPorts } from "./test-ports.js";

const fresh = () => mkdtempSync(join(tmpdir(), "seedling-test-"));

function capture(): { sink: LogSink; events: LogEvent[] } {
  const events: LogEvent[] = [];
  return { sink: { name: "capture", send: (batch) => void events.push(...batch) }, events };
}

const fixedNow = () => new Date("2026-12-30T12:00:00.000Z");

describe("createLogger", () => {
  it("writes the named fields and nothing else", () => {
    const { sink, events } = capture();
    const logger = createLogger({ source: "host", version: "0.0.1", sinks: [sink], now: fixedNow });
    logger.info("host.started");
    logger.error("tool.failed", { code: "refused", tool: "probe.run" });

    expect(events).toEqual([
      { time: "2026-12-30T12:00:00.000Z", level: "info", source: "host", event: "host.started", version: "0.0.1" },
      {
        time: "2026-12-30T12:00:00.000Z",
        level: "error",
        source: "host",
        event: "tool.failed",
        version: "0.0.1",
        code: "refused",
        tool: "probe.run",
      },
    ]);
  });

  it("drops a field a caller smuggles past the type, and any value that is not an identifier", () => {
    const { sink, events } = capture();
    const logger = createLogger({ source: "host", version: "0.0.1", sinks: [sink], now: fixedNow });
    const smuggled = { code: "a sentence with spaces", tool: "also not a name", input: "LEAK", message: "LEAK" };
    logger.warn("an event name that is really a sentence", smuggled);

    expect(events).toEqual([
      { time: "2026-12-30T12:00:00.000Z", level: "warn", source: "host", event: "invalid_event", version: "0.0.1" },
    ]);
  });

  it("keeps the frames of an error and leaves its message out", () => {
    const error = new ToolError("not_found", "No note reads PINEAPPLE-LETTER\n    at a line that looks like a frame");
    const stack = stackOf(error);
    expect(stack).toMatch(/^ToolError\n\s+at /);
    expect(stack).toContain("logger.test");
    expect(stack).not.toContain("PINEAPPLE");
    expect(stack).not.toContain("looks like a frame");
    expect(stackOf("a string")).toBeUndefined();
    expect(stackOf(undefined)).toBeUndefined();
  });

  it("trims every frame to a package-relative path, keeping the function, file, line and column", () => {
    const home = homedir();
    const error = new Error("Nothing to see.");
    error.stack = [
      "Error: Nothing to see.",
      `    at addNote (${home}/Projects/thing/node_modules/.pnpm/zod@3.25.76/node_modules/zod/lib/types.js:12:34)`,
      `    at async Promise.all (index 0)`,
      `    at file://${home}/Projects/thing/node_modules/@scope/pkg/dist/run.js:5:6`,
      `    at ${home}/Notes and drafts/tool.js:7:8`,
      `    at new Store (/home/sam.rivera/elsewhere/store.js:1:2)`,
      `    at run (C:\\Users\\sam.rivera\\work\\node_modules\\pkg\\index.js:3:4)`,
      `    at open (C:\\Users\\sam.rivera\\work\\src\\open.js:9:10)`,
      "    at node:internal/process/task_queues:105:5",
    ].join("\n");

    expect(stackOf(error)!.split("\n")).toEqual([
      "Error",
      "    at addNote (zod/lib/types.js:12:34)",
      "    at async Promise.all (index 0)",
      "    at @scope/pkg/dist/run.js:5:6",
      "    at ~/Notes and drafts/tool.js:7:8",
      "    at new Store (~/elsewhere/store.js:1:2)",
      "    at run (pkg/index.js:3:4)",
      "    at open (~/work/src/open.js:9:10)",
      "    at node:internal/process/task_queues:105:5",
    ]);
  });

  it("writes a real stack relative to the checkout, with no home folder in any event", async () => {
    const { sink, events } = capture();
    const file = join(fresh(), "host.log");
    const posted: string[] = [];
    const logger = createLogger({
      source: "host",
      version: "0.0.1",
      sinks: [
        sink,
        fileSink({ path: file }),
        httpSink({ endpoint: "https://logs.example.test/ingest", fetch: async (_url, init) => void posted.push(init.body) }),
      ],
    });
    logger.error("tool.failed", { code: "failed", error: new Error("Raised in the test file.") });
    logger.error("tool.failed", { code: "refused", error: new ToolError("refused", "Raised in the kit.") });
    await logger.flush();

    expect(events).toHaveLength(2);
    expect(events[0]!.stack).toMatch(/\n\s+at .*packages\/kit\/tests\/logger\.test\.ts:\d+:\d+/);
    const everything = [JSON.stringify(events), readFileSync(file, "utf8"), ...posted].join("\n");
    expect(posted).toHaveLength(2);
    expect(homedir().length).toBeGreaterThan(1);
    expect(everything).not.toContain(homedir());
    expect(everything).not.toContain("os.homedir()");
    expect(everything).not.toMatch(/\/(Users|home)\/[^/"\\]+\//);
    expect(everything).not.toContain("file://");
  });

  it("keeps going when one sink throws and another rejects", async () => {
    const { sink, events } = capture();
    const throwing: LogSink = {
      name: "throwing",
      send: () => {
        throw new Error("This sink is broken.");
      },
    };
    const rejecting: LogSink = { name: "rejecting", send: () => Promise.reject(new Error("So is this one.")) };
    const logger = createLogger({ source: "cli", version: "0.0.1", sinks: [throwing, rejecting, sink] });

    expect(() => logger.info("cli.started")).not.toThrow();
    expect(() => logger.info("cli.stopped")).not.toThrow();
    await expect(logger.flush()).resolves.toBeUndefined();
    expect(events.map((event) => event.event)).toEqual(["cli.started", "cli.stopped"]);
  });

  it("flush waits for a slow sink", async () => {
    let delivered = 0;
    const slow: LogSink = {
      name: "slow",
      send: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        delivered += 1;
      },
    };
    const logger = createLogger({ source: "mcp", version: "0.0.1", sinks: [slow] });
    logger.info("mcp.started");
    expect(delivered).toBe(0);
    await logger.flush();
    expect(delivered).toBe(1);
  });
});

describe("fileSink", () => {
  const event = (index: number): LogEvent => ({
    time: "2026-12-30T12:00:00.000Z",
    level: "info",
    source: "host",
    event: `tick.${String(index).padStart(3, "0")}`,
    version: "0.0.1",
  });

  it("creates the folder and appends one JSON object per line", () => {
    const path = join(fresh(), "logs", "host.log");
    const sink = fileSink({ path });
    void sink.send([event(1), event(2)]);
    void sink.send([event(3)]);

    const lines = readFileSync(path, "utf8").trimEnd().split("\n");
    expect(lines.map((line) => (JSON.parse(line) as LogEvent).event)).toEqual(["tick.001", "tick.002", "tick.003"]);
  });

  it("rotates by size and keeps only the number of old files asked for", () => {
    const dir = fresh();
    const path = join(dir, "host.log");
    const lineBytes = Buffer.byteLength(`${JSON.stringify(event(0))}\n`);
    // Room for exactly two lines a file.
    const sink = fileSink({ path, maxBytes: lineBytes * 2, keep: 2 });
    for (let index = 1; index <= 9; index += 1) void sink.send([event(index)]);

    expect(readdirSync(dir).sort()).toEqual(["host.log", "host.log.1", "host.log.2"]);
    const eventsIn = (file: string) =>
      readFileSync(join(dir, file), "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => (JSON.parse(line) as LogEvent).event);
    expect(eventsIn("host.log")).toEqual(["tick.009"]);
    expect(eventsIn("host.log.1")).toEqual(["tick.007", "tick.008"]);
    expect(eventsIn("host.log.2")).toEqual(["tick.005", "tick.006"]);
    for (const file of readdirSync(dir)) {
      expect(readFileSync(join(dir, file)).byteLength).toBeLessThanOrEqual(lineBytes * 2);
    }
  });

  it("keeps no old file when asked for none", () => {
    const dir = fresh();
    const path = join(dir, "host.log");
    const lineBytes = Buffer.byteLength(`${JSON.stringify(event(0))}\n`);
    const sink = fileSink({ path, maxBytes: lineBytes, keep: 0 });
    for (let index = 1; index <= 4; index += 1) void sink.send([event(index)]);
    expect(readdirSync(dir)).toEqual(["host.log"]);
    expect(readFileSync(path, "utf8")).toContain("tick.004");
  });

  it("does not stop the logger when the path cannot be written", () => {
    const dir = fresh();
    // A file where the sink expects a folder.
    const blocker = join(dir, "host.log");
    void fileSink({ path: blocker }).send([event(1)]);
    const { sink, events } = capture();
    const logger = createLogger({
      source: "host",
      version: "0.0.1",
      sinks: [fileSink({ path: join(blocker, "nested", "host.log") }), sink],
    });
    expect(() => logger.info("host.started")).not.toThrow();
    expect(events).toHaveLength(1);
    expect(existsSync(join(blocker, "nested"))).toBe(false);
  });
});

describe("httpSink", () => {
  const event: LogEvent = {
    time: "2026-12-30T12:00:00.000Z",
    level: "error",
    source: "host",
    event: "tool.failed",
    version: "0.0.1",
    code: "failed",
    tool: "probe.run",
  };

  it("posts the batch as JSON with a four second timeout", async () => {
    const calls: Array<{ url: string; init: Parameters<FetchLike>[1] }> = [];
    const sink = httpSink({
      endpoint: "https://logs.example.test/ingest",
      fetch: async (url, init) => {
        calls.push({ url, init });
        return { ok: true };
      },
    });
    await sink.send([event, event]);

    expect(sink.name).toBe("http");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://logs.example.test/ingest");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.parse(calls[0]!.init.body)).toEqual({ events: [event, event] });
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("gives up after the timeout without throwing", async () => {
    let aborted = false;
    const sink = httpSink({
      endpoint: "https://logs.example.test/ingest",
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("The request was aborted."));
          });
        }),
    });
    await expect(sink.send([event])).resolves.toBeUndefined();
    expect(aborted).toBe(true);
  });

  it("swallows a failed request, through the sink and through the logger", async () => {
    const failing: FetchLike = async () => {
      throw new Error("The connection was refused.");
    };
    const sink = httpSink({ endpoint: "https://logs.example.test/ingest", fetch: failing });
    await expect(sink.send([event])).resolves.toBeUndefined();

    const logger = createLogger({ source: "host", version: "0.0.1", sinks: [sink] });
    expect(() => logger.error("tool.failed", { code: "failed" })).not.toThrow();
    await expect(logger.flush()).resolves.toBeUndefined();
  });

  it("asks a function endpoint on every send, and sends nothing while it answers null", async () => {
    const urls: string[] = [];
    let endpoint: string | null = null;
    const sink = httpSink({
      endpoint: () => endpoint,
      fetch: async (url) => {
        urls.push(url);
      },
    });
    await sink.send([event]);
    endpoint = "http://127.0.0.1:9/ingest";
    await sink.send([event]);
    endpoint = "not a url";
    await sink.send([event]);
    endpoint = "file:///etc/hosts";
    await sink.send([event]);
    expect(urls).toEqual(["http://127.0.0.1:9/ingest"]);
  });
});

/**
 * A log event never carries module content. This calls tools with distinctive
 * strings in the input, in the output and in the error message, through every
 * outcome, and looks for them in everything the sinks received.
 */
describe("tool input and output never reach the logger", () => {
  const INPUT_MARK = "QUARTZ-HERON-INPUT-7731";
  const OUTPUT_MARK = "VELVET-OTTER-OUTPUT-4482";
  const MESSAGE_MARK = "AMBER-FINCH-MESSAGE-9056";
  const NAME_MARK = "probe.COPPER-WREN-NAME-1203";

  const registry = createRegistry([
    defineTool({
      name: "probe.echo",
      title: "Echo",
      kind: "write",
      summary: "Answers with a distinctive string.",
      input: z.object({ text: z.string(), mode: z.enum(["ok", "refuse", "crash"]) }),
      handler: async (ctx, input) => {
        ctx.emit("probe.echoed", { text: input.text });
        if (input.mode === "refuse") {
          throw new ToolError("refused", `Refused: ${input.text} ${MESSAGE_MARK}`, { text: input.text });
        }
        if (input.mode === "crash") throw new Error(`Crashed on ${input.text} ${MESSAGE_MARK}\n    at ${OUTPUT_MARK}`);
        return { text: OUTPUT_MARK, echoed: input.text };
      },
      auditIds: (input) => ({ itemIds: [input.text] }),
    }),
  ]);

  it("across a success, a refusal, a crash, invalid input and an unknown tool", async () => {
    const { sink, events } = capture();
    const dir = fresh();
    const file = join(dir, "host.log");
    const posted: string[] = [];
    const logger = createLogger({
      source: "host",
      version: "0.0.1",
      sinks: [
        sink,
        fileSink({ path: file }),
        httpSink({
          endpoint: "https://logs.example.test/ingest",
          fetch: async (_url, init) => void posted.push(init.body),
        }),
      ],
    });
    const host = testPorts();
    const call = (name: string, input: unknown) =>
      invokeTool(registry, host.ports, name, input, { logger }).catch((error: unknown) => error);

    await expect(call("probe.echo", { text: INPUT_MARK, mode: "ok" })).resolves.toMatchObject({ text: OUTPUT_MARK });
    await expect(call("probe.echo", { text: INPUT_MARK, mode: "refuse" })).resolves.toMatchObject({ code: "refused" });
    await expect(call("probe.echo", { text: INPUT_MARK, mode: "crash" })).resolves.toBeInstanceOf(Error);
    await expect(call("probe.echo", { text: INPUT_MARK, mode: INPUT_MARK })).resolves.toMatchObject({
      code: "invalid_input",
    });
    await expect(call(NAME_MARK, { text: INPUT_MARK })).resolves.toMatchObject({ code: "unknown_tool" });
    await logger.flush();

    // The four failures were logged, with a code, and a stack made of frames.
    expect(events.map((event) => [event.level, event.event, event.code, event.tool])).toEqual([
      ["warn", "tool.failed", "refused", "probe.echo"],
      ["error", "tool.failed", "failed", "probe.echo"],
      ["warn", "tool.failed", "invalid_input", "probe.echo"],
      ["warn", "tool.failed", "unknown_tool", undefined],
    ]);
    for (const event of events) {
      expect(Object.keys(event).every((key) => ALLOWED_KEYS.has(key))).toBe(true);
      expect(event.stack).toMatch(/^(ToolError|Error)\n\s+at /);
    }

    const everything = [JSON.stringify(events), readFileSync(file, "utf8"), ...posted].join("\n");
    expect(posted).toHaveLength(4);
    for (const mark of [INPUT_MARK, OUTPUT_MARK, MESSAGE_MARK, NAME_MARK, "COPPER-WREN"]) {
      expect(everything, mark).not.toContain(mark);
    }
    expect(everything).not.toContain(homedir());

    // The audit holds none of it either.
    const audited = JSON.stringify(host.audit);
    expect(host.audit).toHaveLength(4);
    for (const mark of [OUTPUT_MARK, MESSAGE_MARK]) expect(audited, mark).not.toContain(mark);
  });

  const ALLOWED_KEYS = new Set(["time", "level", "source", "event", "version", "code", "tool", "stack"]);
});
