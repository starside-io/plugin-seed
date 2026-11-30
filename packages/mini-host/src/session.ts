import { randomUUID } from "node:crypto";

import type { SessionInfo } from "@seedling/kit";

/**
 * Where an assistant attached over stdio is working, read once when the
 * server starts. A module uses it to scope what a call reads and writes.
 *
 *   folder  the server's working directory, which is the session's
 *   id      SEEDLING_SESSION_ID, else CLAUDE_CODE_SESSION_ID, else a fresh
 *           id per server process: an MCP client starts one server per
 *           session, so one process is one session
 *   agent   SEEDLING_AGENT, else null. Naming an agent is left to the
 *           caller, so nothing is guessed from the client's name.
 */

export const SESSION_ID_ENV = "SEEDLING_SESSION_ID";
export const AGENT_ENV = "SEEDLING_AGENT";

/**
 * The session id Claude Code sets for the processes it starts: Bash and hook
 * commands, and stdio MCP servers. A hook reads the same id as `session_id`
 * on its stdin, which is what lines a call made over MCP up with the hooks of
 * the same session.
 *
 * It is not exact. An MCP server keeps the id it was spawned with, so after
 * /clear it still carries the old one. On a resumed session the server may
 * get the startup id rather than the resumed one. Outside Claude Code the
 * variable is absent and a fresh id is used.
 */
export const CLAUDE_SESSION_ID_ENV = "CLAUDE_CODE_SESSION_ID";

export function sessionFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): SessionInfo {
  return {
    id: env[SESSION_ID_ENV]?.trim() || env[CLAUDE_SESSION_ID_ENV]?.trim() || randomUUID(),
    folder: cwd,
    agent: env[AGENT_ENV]?.trim() || null,
  };
}
