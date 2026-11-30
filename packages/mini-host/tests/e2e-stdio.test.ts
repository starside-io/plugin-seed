import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";

import { hostLockPath } from "../src/host-lock.js";
import { hostLogPath } from "../src/logging.js";
import { HOST_TOOL_NAMES } from "../src/mcp.js";
import { HOST_VERSION } from "../src/version.js";
import { PACKAGE_ROOT } from "./fixtures/children.js";
import { envFor, filesIn, logLines, throwawayDir } from "./harness.js";

/**
 * An assistant can add, list and clear with no UI. The real server runs in
 * its own process, spoken to over its stdin and stdout by the SDK's client,
 * exactly as an MCP client starts it. Any line on stdout that is not
 * protocol breaks the client, so a clean run also proves stdout carries
 * nothing else.
 */

type Content = { content?: Array<{ type: string; text?: string }>; isError?: boolean };

function textOf(result: unknown): string {
  return ((result as Content).content ?? []).find((entry) => entry.type === "text")?.text ?? "";
}

function payloadOf<T>(result: unknown): T {
  return JSON.parse(textOf(result)) as T;
}

const TEXT = "Hosted the winter dinner for Jane Doe and John Doe. The oven died, so we ordered pizza.";

describe("an assistant over stdio, with no UI", () => {
  it("adds, lists, is refused a clear, clears with a yes, and neither the audit nor the log holds note text", async () => {
    const dir = throwawayDir();
    const files = filesIn(dir);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "tests/fixtures/mcp-child.ts"],
      cwd: PACKAGE_ROOT,
      env: { ...(envFor(dir) as Record<string, string>), SEEDLING_SESSION_ID: "session-e2e-1" },
      stderr: "pipe",
    });
    const client = new Client({ name: "test-assistant", version: "0.0.1" });
    const errors: Error[] = [];
    client.onerror = (error) => errors.push(error);

    await client.connect(transport);
    try {
      expect(client.getServerVersion()).toMatchObject({ name: "seedling", version: HOST_VERSION });
      expect(client.getInstructions()).toContain("sample_add");
      expect(client.getInstructions()).toContain("app_open");

      // The module's tools, plus the app_* tools the server adds itself.
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual(
        ["sample_add", "sample_clear", "sample_list", ...HOST_TOOL_NAMES].sort(),
      );

      // What the owner states goes straight in.
      const made = payloadOf<{ note: { id: string; text: string } }>(
        await client.callTool({ name: "sample_add", arguments: { text: TEXT } }),
      );
      expect(made.note.text).toBe(TEXT);

      const read = payloadOf<{ notes: Array<{ id: string }>; total: number }>(
        await client.callTool({ name: "sample_list", arguments: {} }),
      );
      expect(read).toMatchObject({ notes: [{ id: made.note.id }], total: 1 });

      // Clear, without the owner's yes: refused, and the note stays.
      const refused = await client.callTool({ name: "sample_clear", arguments: {} });
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toMatch(/^refused/);
      expect(payloadOf<{ total: number }>(await client.callTool({ name: "sample_list", arguments: {} })).total).toBe(1);

      // An input the schema does not take, and a tool that is not there.
      const invalid = await client.callTool({ name: "sample_add", arguments: { text: "" } });
      expect(invalid.isError).toBe(true);
      expect(textOf(invalid)).toMatch(/^invalid_input/);
      expect((await client.callTool({ name: "sample_nope", arguments: {} })).isError).toBe(true);

      // The owner was asked and said yes.
      const cleared = payloadOf<{ removed: number }>(
        await client.callTool({ name: "sample_clear", arguments: { confirmedByUser: true } }),
      );
      expect(cleared.removed).toBe(1);
      expect(payloadOf<unknown>(await client.callTool({ name: "sample_list", arguments: {} }))).toEqual({
        notes: [],
        total: 0,
      });
    } finally {
      await client.close();
    }

    expect(errors).toEqual([]);
    // The stdio server takes no host lock.
    expect(existsSync(hostLockPath(files.hostDbPath))).toBe(false);

    // The audit log, read straight from host.db: ids, counts and refusal codes.
    const hostDb = new DatabaseSync(files.hostDbPath, { readOnly: true });
    try {
      const rows = hostDb.prepare(`SELECT * FROM "audit" ORDER BY "id"`).all() as Array<Record<string, unknown>>;
      expect(rows.map((row) => row["tool"])).toEqual([
        "sample.add",
        "sample.list",
        "sample.clear",
        "sample.list",
        "sample.add",
        "sample.clear",
        "sample.list",
      ]);
      const text = JSON.stringify(rows);
      for (const needle of [TEXT, "winter", "oven", "pizza", "Jane Doe"]) {
        expect(text, needle).not.toContain(needle);
      }
      // A refusal is the half worth reading back.
      expect(JSON.parse(String(rows[2]!["detail"]))).toEqual({ refused: "refused" });
    } finally {
      hostDb.close();
    }

    // The failed calls went to host.log, written by the mcp process, with codes and no text.
    const failed = logLines(files.hostDbPath).filter((line) => line["event"] === "tool.failed");
    expect(failed.map((line) => `${line["source"]} ${line["code"]} ${line["tool"] ?? ""}`.trim())).toEqual([
      "mcp refused sample.clear",
      "mcp invalid_input sample.add",
    ]);
    const log = readFileSync(hostLogPath(files.hostDbPath), "utf8");
    for (const needle of ["winter", "oven", "pizza", "Jane Doe", "Clearing deletes"]) {
      expect(log, needle).not.toContain(needle);
    }
  });
});
