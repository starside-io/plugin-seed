import { storage } from "@seedling/core";
import { checkForUpdates, readUpdatesEnabled, resolveHostDbPath } from "@seedling/mini-host";

/**
 * The Claude Code plugin hooks. hooks/hooks.json runs them through
 * scripts/plugin-bootstrap.mjs, which hands over to `seedling hook <event>`.
 *
 *   session-start  on startup only, and only once the owner turned the update
 *                  check on, one line when a newer plugin release is out.
 *                  Otherwise nothing.
 *   pre-compact    accepted, and does nothing.
 *   session-end    accepted, and does nothing.
 *
 * A plugin adds what its module needs at each of them: context for the
 * session at the start, a reminder before a compaction, a marker at the end.
 *
 * Every hook reads Claude Code's hook JSON on stdin (session_id,
 * transcript_path, cwd, hook_event_name). Output is built in full and written
 * once at the end, so a failure part way writes nothing: any failure, a
 * malformed input or a slow file exits 0 with empty stdout. stdout carries the
 * hook payload and nothing else. No hook opens the silo or creates a file.
 */

export const HOOK_EVENTS = ["session-start", "pre-compact", "session-end"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/** The hook_event_name Claude Code sends for each. */
const EVENT_NAMES: Record<HookEvent, string> = {
  "session-start": "SessionStart",
  "pre-compact": "PreCompact",
  "session-end": "SessionEnd",
};

/**
 * Inside the timeouts hooks/hooks.json gives (10 seconds for SessionStart,
 * 5 for the other two), with room for Node to start and the bootstrap to hand
 * over. Past this the hook gives up and says nothing.
 */
export const HOOK_DEADLINE_MS: Record<HookEvent, number> = {
  "session-start": 7000,
  "pre-compact": 3000,
  "session-end": 3000,
};

export interface HookInput {
  session_id?: unknown;
  transcript_path?: unknown;
  cwd?: unknown;
  hook_event_name?: unknown;
  [key: string]: unknown;
}

export interface HookIo {
  env: NodeJS.ProcessEnv;
  cwd: string;
  out(text: string): void;
  /** The update check's request, for a test. Defaults to the global fetch. */
  fetch?: typeof fetch;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** The hook JSON, or null when it is not a JSON object or names another event. */
export function parseHookInput(text: string, event: HookEvent): HookInput | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const input = parsed as HookInput;
  const name = str(input.hook_event_name);
  if (name !== null && name !== EVENT_NAMES[event]) return null;
  return input;
}

async function sessionStart(io: HookIo, input: HookInput): Promise<string> {
  const update = await updateOffer(io, input);
  return update === null ? "" : hookContext(update);
}

/**
 * Silent unless the owner turned the check on and a newer release than the
 * installed plugin is out. The answer is cached beside host.db for a day, so
 * most sessions never reach the network, and a slow GitHub costs at most the
 * fetch timeout, inside the hook's deadline.
 *
 * Once per session: the offer is made only when Claude Code says the session
 * started (source "startup", or no source at all), not on resume, clear or
 * compact.
 */
async function updateOffer(io: HookIo, input: HookInput): Promise<string | null> {
  const source = str(input["source"]);
  if (source !== null && source !== "startup") return null;
  try {
    const hostDbPath = resolveHostDbPath(io.env, storage.resolveDbPath(io.env));
    // Off reads nothing more: not Claude Code's records, not the network.
    if (!readUpdatesEnabled(hostDbPath)) return null;
    const status = await checkForUpdates({
      enabled: true,
      hostDbPath,
      env: io.env,
      ...(io.fetch ? { fetch: io.fetch } : {}),
    });
    if (!status.updateAvailable || !status.installed || !status.latest) return null;
    return `Seedling: version ${status.latest.version} of the plugin is out (${status.installed.version} is installed). Release notes: ${status.latest.url}. When it fits the conversation, offer once to update it: run \`${status.command}\`, or press Install in the Seedling app's Settings, then restart Claude Code to load it. Do not push if the owner is busy with something else.`;
  } catch {
    return null;
  }
}

/** The SessionStart output shape Claude Code reads: additionalContext under hookSpecificOutput. */
export function hookContext(text: string): string {
  return `${JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } })}\n`;
}

function isHookEvent(value: string | undefined): value is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(value ?? "");
}

/**
 * Runs one hook. Always 0: a hook never fails the session. The payload is
 * written once, whole, or not at all.
 */
export async function runHook(event: string | undefined, stdin: string, io: HookIo): Promise<number> {
  if (!isHookEvent(event)) return 0;
  const input = parseHookInput(stdin, event);
  if (input === null) return 0;

  const work = (async () => {
    switch (event) {
      case "session-start":
        return sessionStart(io, input);
      case "pre-compact":
      case "session-end":
        return "";
    }
  })();

  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(""), HOOK_DEADLINE_MS[event]);
  });
  try {
    const output = await Promise.race([work.catch(() => ""), deadline]);
    if (output.length > 0) io.out(output);
  } catch {
    // Nothing reaches the user from a hook that failed.
  } finally {
    clearTimeout(timer);
  }
  return 0;
}

/** Reads all of stdin, or what arrived before the cap. An interactive terminal reads as empty. */
export function readStdin(capMs = 2000): Promise<string> {
  if (process.stdin.isTTY) return Promise.resolve("");
  return new Promise((resolve) => {
    let data = "";
    const done = () => {
      clearTimeout(timer);
      process.stdin.removeAllListeners("data");
      process.stdin.removeAllListeners("end");
      process.stdin.pause();
      resolve(data);
    };
    const timer = setTimeout(done, capMs);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      data += chunk;
    });
    process.stdin.on("end", done);
    process.stdin.on("error", done);
  });
}
