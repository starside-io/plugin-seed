import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One logger for the host, the MCP server and the CLI. It writes structured
 * JSON lines to its sinks: a rotating local file always, a remote endpoint
 * only when the owner turned one on.
 *
 * A log event never carries module content. That is held in three ways. The
 * input type has no free text field: an event name, a code, a tool name and
 * an error. The event name, code and tool must look like identifiers, so a
 * sentence passed by mistake is dropped. And the stack is rebuilt from the
 * frames of the error alone, without its message, because a message may quote
 * what a caller sent. Each frame's path is cut down to one relative to its
 * package, so the home folder is never written either.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

/** One line in the log. These are all the fields there are. */
export interface LogEvent {
  /** ISO 8601 instant. */
  time: string;
  level: LogLevel;
  /** Which process wrote it: "host", "mcp", "cli". */
  source: string;
  /** What happened, as a dotted identifier: "tool.failed". */
  event: string;
  /** The version of the code that wrote it. */
  version: string;
  /** An error code, such as a ToolError code. */
  code?: string;
  /** A registered tool name. */
  tool?: string;
  /** The error's class name and stack frames, without its message. */
  stack?: string;
}

/** What a caller may add to an event. Nothing here holds free text. */
export interface LogFields {
  code?: string;
  tool?: string;
  /** Only the class name and the stack frames are kept. */
  error?: unknown;
}

/** Where events go. A sink that throws or rejects never reaches the caller. */
export interface LogSink {
  name: string;
  send(events: readonly LogEvent[]): void | Promise<void>;
}

export interface Logger {
  log(level: LogLevel, event: string, fields?: LogFields): void;
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /** Resolves once every sink has finished what it was handed so far. */
  flush(): Promise<void>;
}

export interface LoggerOptions {
  source: string;
  version: string;
  sinks: readonly LogSink[];
  /** Pinned by tests. */
  now?: () => Date;
}

/** An identifier: no spaces, no prose. */
const TOKEN = /^[A-Za-z0-9_.:/@+-]{1,128}$/;
const MAX_FRAMES = 30;

function token(value: unknown): string | undefined {
  return typeof value === "string" && TOKEN.test(value) ? value : undefined;
}

/** Forward slashes only, so one set of rules reads paths from every platform. */
const slashed = (path: string): string => path.replace(/\\/g, "/");

/**
 * The folders a frame's path is made relative to: the checkout this file sits
 * in (three levels above `packages/kit/src` or `packages/kit/dist`) and the
 * folder the process was started from.
 */
function knownRoots(): string[] {
  const roots: string[] = [];
  try {
    roots.push(slashed(fileURLToPath(new URL("../../..", import.meta.url))));
  } catch {
    // Not loaded from a file. The other rules still apply.
  }
  try {
    roots.push(slashed(process.cwd()));
  } catch {
    // The working folder is gone.
  }
  // The checkout is tried first, so a frame reads "packages/kit/src/..." and
  // not a path relative to whichever package the process happened to start in.
  return roots.map((root) => (root.endsWith("/") ? root : `${root}/`)).filter((root) => root.length > 1);
}

function homeFolder(): string | undefined {
  try {
    const home = slashed(homedir()).replace(/\/+$/, "");
    return home.length > 1 ? home : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A path as it may leave the machine: relative to the innermost
 * `node_modules`, else to a known root, else with the home folder written as
 * `~`. The file name and its package-relative folders are kept.
 */
function trimPath(path: string, roots: readonly string[], home: string | undefined): string {
  let value = slashed(path);
  if (value.startsWith("file://")) {
    try {
      value = slashed(fileURLToPath(value));
    } catch {
      value = value.slice("file://".length);
    }
  }
  const modules = value.lastIndexOf("/node_modules/");
  if (modules >= 0) return value.slice(modules + "/node_modules/".length);
  for (const root of roots) {
    if (value.startsWith(root)) return value.slice(root.length);
  }
  if (home && (value === home || value.startsWith(`${home}/`))) return `~${value.slice(home.length)}`;
  return value;
}

/** Any home folder still spelled out, whoever it belongs to. */
const HOME_SHAPED = /(?:[A-Za-z]:)?\/(?:Users|home)\/[^/\s:()]+/g;

/**
 * One stack frame with its path trimmed. A stack carries absolute paths, and
 * those name the home folder, so they are cut down before a line is written:
 * a remote sink would otherwise send them off the machine. The function name,
 * the file with its package-relative path, and the line and column stay.
 */
function trimFrame(line: string, roots: readonly string[], home: string | undefined): string {
  const frame = /^(\s+at\s+)(.*)$/.exec(line);
  if (!frame) return line;
  const lead = frame[1]!;
  const body = frame[2]!;

  // "callee (location)" or a bare location.
  const open = body.endsWith(")") ? body.lastIndexOf(" (") : -1;
  const callee = open >= 0 ? body.slice(0, open + 2) : "";
  const location = open >= 0 ? body.slice(open + 2, -1) : body;
  const close = open >= 0 ? ")" : "";

  const position = /(:\d+(?::\d+)?)$/.exec(location);
  const path = position ? location.slice(0, position.index) : location;
  let trimmed = `${lead}${callee}${trimPath(path, roots, home)}${position ? position[1] : ""}${close}`;

  // Whatever the shape above missed: no home folder leaves in any form.
  trimmed = slashed(trimmed);
  if (home) trimmed = trimmed.split(home).join("~");
  return trimmed.replace(HOME_SHAPED, "~");
}

/**
 * The class name and the frames of an error, without its message and without
 * absolute paths. Undefined for anything that is not an Error with a stack.
 */
export function stackOf(error: unknown): string | undefined {
  if (!(error instanceof Error) || typeof error.stack !== "string") return undefined;

  // The stack opens with "Name: message", and a message may run over several
  // lines. Cut it off as a whole before looking for frames.
  const message = typeof error.message === "string" ? error.message : "";
  const at = message.length > 0 ? error.stack.indexOf(message) : -1;
  const rest = at >= 0 ? error.stack.slice(at + message.length) : error.stack;

  const roots = knownRoots();
  const home = homeFolder();
  const frames = rest
    .split("\n")
    .filter((line) => /^\s+at\s/.test(line))
    .slice(0, MAX_FRAMES)
    .map((line) => trimFrame(line, roots, home));
  return [token(error.name) ?? "Error", ...frames].join("\n");
}

export function createLogger(options: LoggerOptions): Logger {
  const source = token(options.source) ?? "unknown";
  const version = token(options.version) ?? "unknown";
  const now = options.now ?? (() => new Date());
  const pending = new Set<Promise<void>>();

  const log = (level: LogLevel, event: string, fields: LogFields = {}): void => {
    const code = token(fields.code);
    const tool = token(fields.tool);
    const stack = stackOf(fields.error);
    const entry: LogEvent = {
      time: now().toISOString(),
      level,
      source,
      event: token(event) ?? "invalid_event",
      version,
      ...(code ? { code } : {}),
      ...(tool ? { tool } : {}),
      ...(stack ? { stack } : {}),
    };

    for (const sink of options.sinks) {
      try {
        const sent = sink.send([entry]);
        if (sent instanceof Promise) {
          const settled: Promise<void> = sent
            .catch(() => undefined)
            .finally(() => {
              pending.delete(settled);
            });
          pending.add(settled);
        }
      } catch {
        // A sink that fails loses its own line and nothing else.
      }
    }
  };

  return {
    log,
    debug: (event, fields) => log("debug", event, fields),
    info: (event, fields) => log("info", event, fields),
    warn: (event, fields) => log("warn", event, fields),
    error: (event, fields) => log("error", event, fields),
    flush: async () => {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}

export interface FileSinkOptions {
  /** The log file. The caller decides where: the host puts it beside host.db. */
  path: string;
  /** Rotate before the file would grow past this. One megabyte by default. */
  maxBytes?: number;
  /** How many rotated files to keep: `<path>.1` is the newest. Three by default. */
  keep?: number;
}

/**
 * The built-in sink: one JSON object per line, appended to a local file that
 * is rotated by size. Always on, always local.
 */
export function fileSink(options: FileSinkOptions): LogSink {
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  const keep = Math.max(0, Math.floor(options.keep ?? 3));
  const { path } = options;

  const rotate = (): void => {
    if (keep === 0) {
      rmSync(path, { force: true });
      return;
    }
    // The oldest kept file is overwritten, and each other one moves up by one.
    for (let index = keep; index >= 1; index -= 1) {
      const from = index === 1 ? path : `${path}.${index - 1}`;
      if (existsSync(from)) renameSync(from, `${path}.${index}`);
    }
  };

  return {
    name: "file",
    send: (events) => {
      if (events.length === 0) return;
      const lines = `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
      mkdirSync(dirname(path), { recursive: true });
      const size = existsSync(path) ? statSync(path).size : 0;
      if (size > 0 && size + Buffer.byteLength(lines) > maxBytes) rotate();
      appendFileSync(path, lines, "utf8");
    },
  };
}

/** The part of `fetch` the HTTP sink uses, so a test can pass its own. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<unknown>;

export interface HttpSinkOptions {
  /**
   * Where to POST. A function is asked on every send, so the host can pass
   * one that reads the owner's setting and answers null while it is off.
   */
  endpoint: string | (() => string | null | undefined);
  /** Defaults to the global `fetch`. */
  fetch?: FetchLike;
  /** Four seconds by default. */
  timeoutMs?: number;
  /** Defaults to "http". */
  name?: string;
}

function httpUrl(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A remote sink for any endpoint that takes JSON: one POST per batch with the
 * body `{ "events": [...] }`. A failure of any kind (no endpoint, a refused
 * connection, a timeout, an error status) is swallowed. Losing a remote line
 * is fine, because the local file has it.
 */
export function httpSink(options: HttpSinkOptions): LogSink {
  const timeoutMs = options.timeoutMs ?? 4000;

  return {
    name: options.name ?? "http",
    send: async (events) => {
      if (events.length === 0) return;
      try {
        const endpoint = httpUrl(
          typeof options.endpoint === "function" ? options.endpoint() : options.endpoint,
        );
        if (!endpoint) return;
        const send: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
        await send(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ events }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        // Never thrown into the caller.
      }
    },
  };
}
