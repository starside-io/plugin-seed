import { dirname, join } from "node:path";

import { createLogger, fileSink, httpSink, type FetchLike, type Logger } from "@seedling/kit";

import { HOST_VERSION } from "./version.js";

/**
 * One logger per process, from the kit: structured JSON lines to host.log
 * beside host.db, always, and to a remote endpoint only once the owner turned
 * one on in Settings.
 *
 * A line holds an event name, a code, a tool name, a version and stack
 * frames. Never a request body, a tool input or a tool output: the kit's
 * logger has no field that could carry one.
 */

export const LOG_FILE_NAME = "host.log";

/** The host.db setting that holds the remote sink: `{ enabled, endpoint }`. Off by default. */
export const LOGS_SETTING = "logs.remote";

/** Which process is writing. */
export type LogSource = "host" | "mcp" | "cli";

export interface RemoteLogSettings {
  enabled: boolean;
  endpoint: string;
}

/** The log file, beside host.db. */
export function hostLogPath(hostDbPath: string): string {
  return join(dirname(hostDbPath), LOG_FILE_NAME);
}

/** What is stored under logs.remote, read leniently. Anything else reads as off. */
export function remoteLogSettings(stored: unknown): RemoteLogSettings {
  const value = (typeof stored === "object" && stored !== null ? stored : {}) as Record<string, unknown>;
  return {
    enabled: value["enabled"] === true,
    endpoint: typeof value["endpoint"] === "string" ? value["endpoint"] : "",
  };
}

/** An http or https URL, or null. */
export function httpEndpoint(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export interface HostLoggerOptions {
  source: LogSource;
  hostDbPath: string;
  /** Reads the stored logs.remote setting. Asked on every send, so a change applies at once. */
  readRemote: () => unknown;
  /** The remote sink's request, for a test. */
  fetch?: FetchLike;
}

export function createHostLogger(options: HostLoggerOptions): Logger {
  return createLogger({
    source: options.source,
    version: HOST_VERSION,
    sinks: [
      fileSink({ path: hostLogPath(options.hostDbPath) }),
      httpSink({
        // Null while the sink is off, which sends nothing.
        endpoint: () => {
          const remote = remoteLogSettings(options.readRemote());
          return remote.enabled ? httpEndpoint(remote.endpoint) : null;
        },
        ...(options.fetch ? { fetch: options.fetch } : {}),
      }),
    ],
  });
}

/**
 * Sends what would otherwise only reach stderr through the logger: an
 * exception nothing caught, and a rejection nothing handled. For a process
 * that stays up (serve, mcp). An uncaught exception still ends the process,
 * after the line is written. Returns a function that removes the listeners.
 */
export function logProcessErrors(logger: Logger, options: { exit?: (code: number) => void } = {}): () => void {
  const exit = options.exit ?? ((code: number) => process.exit(code));

  const onException = (error: unknown) => {
    logger.error("process.uncaught_exception", { error });
    void logger.flush().finally(() => exit(1));
  };
  const onRejection = (reason: unknown) => {
    logger.error("process.unhandled_rejection", { error: reason });
  };

  process.on("uncaughtException", onException);
  process.on("unhandledRejection", onRejection);
  return () => {
    process.removeListener("uncaughtException", onException);
    process.removeListener("unhandledRejection", onRejection);
  };
}
