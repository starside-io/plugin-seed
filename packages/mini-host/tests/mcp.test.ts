import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createModule, createRegistry, defineTool, type SessionInfo } from "@seedling/kit";

import type { MiniHost } from "../src/host.js";
import { CLOSING_INSTRUCTION, HOST_TOOL_NAMES, createMcpServer, inputJsonSchema, mcpName } from "../src/mcp.js";
import { sessionFromEnvironment } from "../src/session.js";
import { HOST_VERSION } from "../src/version.js";
import { auditText, noteCount, testModule, throwawayHost } from "./harness.js";

/**
 * The stdio server's protocol side, over an in-memory pair so each test gets
 * its own host. Everything goes over the protocol, through the same registry
 * /rpc uses, so the gates hold on this side too. tests/e2e-stdio.test.ts
 * drives the real process.
 */

const SESSION: SessionInfo = { id: "session-jane-1", folder: "/work/elmwood", agent: null };

const INSTRUCTIONS = ["A test module that keeps notes.", "sample_add stores one."];

async function connect(host: MiniHost, session: SessionInfo = SESSION) {
  const server = createMcpServer(host, { instructions: INSTRUCTIONS, session });
  const client = new Client({ name: "test-assistant", version: "0.0.1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();

  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { client, close: async () => void (await Promise.all([client.close(), server.close()])) };
}

/** The text payload of a tool result, parsed back. */
function payloadOf<T>(result: unknown): T {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  const text = content.find((entry) => entry.type === "text")?.text ?? "null";
  return JSON.parse(text) as T;
}

const manifest = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "module.json"), "utf8"),
) as { tools: Record<string, string[]> };

describe("the stdio server", () => {
  it("advertises exactly the tools of module.json, with dots mapped to underscores, plus the 3 host tools", async () => {
    const host = await throwawayHost();
    const { client, close } = await connect(host);
    try {
      const listed = await client.listTools();
      expect(HOST_TOOL_NAMES).toEqual(["app_status", "app_install", "app_open"]);

      const all = listed.tools.map((tool) => tool.name);
      expect([...all].sort()).toEqual(
        ["app_install", "app_open", "app_status", "sample_add", "sample_clear", "sample_list"].sort(),
      );
      // The module tools are the ones the manifest declares; the host's own are in no manifest.
      const names = all.filter((name) => !(HOST_TOOL_NAMES as readonly string[]).includes(name)).sort();
      const declared = Object.values(manifest.tools).flat().map(mcpName).sort();
      expect(names).toEqual(declared);
      expect(declared.some((name) => name.startsWith("app_"))).toBe(false);
      expect(names.some((name) => name.includes("."))).toBe(false);
      expect(mcpName("sample.fs_view")).toBe("sample_fs_view");

      // Every input schema is one object at the top, as clients and model APIs require.
      for (const tool of listed.tools) {
        expect(tool.inputSchema.type, tool.name).toBe("object");
        expect(tool.inputSchema, tool.name).not.toHaveProperty("anyOf");
        expect(tool.inputSchema, tool.name).not.toHaveProperty("oneOf");
        expect(tool.inputSchema, tool.name).not.toHaveProperty("$schema");
      }

      // The description is the summary plus one fixed note per kind.
      const list = listed.tools.find((tool) => tool.name === "sample_list");
      expect(Object.keys(list?.inputSchema.properties ?? {})).toContain("limit");
      expect(list?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(list?.description).toBe(
        "Lists the notes, newest first, with the total number held.\n\nReads. Writes nothing but an audit line.",
      );

      const add = listed.tools.find((tool) => tool.name === "sample_add");
      expect(add?.inputSchema.required).toEqual(["text"]);
      expect(add?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
      expect(add?.description).toContain("Writes, validated and audited.");

      const clear = listed.tools.find((tool) => tool.name === "sample_clear");
      expect(clear?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
      expect(clear?.description).toContain("confirmedByUser");
      expect(clear?.description).toContain("Never set that flag on your own judgement.");
    } finally {
      await close();
      await host.close();
    }
  });

  it("publishes a union on a discriminator as one flat object, and leaves the parsing to the registry", async () => {
    const shelve = defineTool({
      name: "sample.shelve",
      title: "Shelve",
      kind: "write",
      summary: "Moves or renames.",
      input: z.discriminatedUnion("action", [
        z.object({ action: z.literal("move"), to: z.string() }),
        z.object({ action: z.literal("rename"), name: z.string() }),
      ]),
      handler: async (_ctx, input) => ({ did: input.action }),
    });
    const schema = inputJsonSchema(shelve);
    expect(schema["type"]).toBe("object");
    expect(schema).not.toHaveProperty("anyOf");
    const properties = schema["properties"] as Record<string, { enum?: string[] }>;
    expect(properties["action"]?.enum).toEqual(["move", "rename"]);
    expect(Object.keys(properties).sort()).toEqual(["action", "name", "to"]);
    expect(schema["required"]).toEqual(["action"]);

    // Served over the protocol: a call that mixes branches reaches the registry and is refused there.
    const host = await throwawayHost({
      module: { ...testModule, activate: createModule(createRegistry([shelve])) },
    });
    const { client, close } = await connect(host);
    try {
      const moved = await client.callTool({ name: "sample_shelve", arguments: { action: "move", to: "attic" } });
      expect(payloadOf<{ did: string }>(moved)).toEqual({ did: "move" });
      const mixed = await client.callTool({ name: "sample_shelve", arguments: { action: "move", name: "attic" } });
      expect(mixed.isError).toBe(true);
      expect(JSON.stringify(mixed.content)).toContain("invalid_input");
    } finally {
      await close();
      await host.close();
    }
  });

  it("adds and lists over the protocol", async () => {
    const host = await throwawayHost();
    const { client, close } = await connect(host);
    try {
      const made = payloadOf<{ note: { id: string } }>(
        await client.callTool({ name: "sample_add", arguments: { text: "Prefers oat milk in coffee." } }),
      );
      const read = payloadOf<{ notes: Array<{ id: string; text: string }>; total: number }>(
        await client.callTool({ name: "sample_list", arguments: {} }),
      );
      expect(read).toMatchObject({ notes: [{ id: made.note.id, text: "Prefers oat milk in coffee." }], total: 1 });
    } finally {
      await close();
      await host.close();
    }
  });

  it("passes the session along to the handler", async () => {
    const seen: SessionInfo[] = [];
    const where = defineTool({
      name: "sample.where",
      title: "Where",
      kind: "read",
      summary: "Says where the caller is working.",
      input: z.object({}),
      handler: async (ctx) => {
        seen.push(ctx.session);
        return { session: ctx.session.id };
      },
    });
    const host = await throwawayHost({ module: { ...testModule, activate: createModule(createRegistry([where])) } });
    const { client, close } = await connect(host);
    try {
      const answer = payloadOf<{ session: string }>(await client.callTool({ name: "sample_where", arguments: {} }));
      expect(answer.session).toBe("session-jane-1");
      expect(seen).toEqual([SESSION]);
    } finally {
      await close();
      await host.close();
    }
  });

  it("keeps the gates: a needs-ok tool refuses over the protocol without the owner's yes", async () => {
    const host = await throwawayHost();
    const { client, close } = await connect(host);
    try {
      await client.callTool({ name: "sample_add", arguments: { text: "Lent the ladder to the neighbours on Elm Street." } });

      for (const args of [{}, { confirmedByUser: false }]) {
        const refused = await client.callTool({ name: "sample_clear", arguments: args });
        expect(refused.isError).toBe(true);
        expect(JSON.stringify(refused.content)).toContain("refused");
      }
      expect(noteCount(host)).toBe(1);

      const invalid = await client.callTool({ name: "sample_clear", arguments: { confirmedByUser: "yes" } });
      expect(invalid.isError).toBe(true);
      expect(JSON.stringify(invalid.content)).toContain("invalid_input");
      expect(noteCount(host)).toBe(1);

      const unknown = await client.callTool({ name: "sample_nope", arguments: {} });
      expect(unknown.isError).toBe(true);
    } finally {
      await close();
      await host.close();
    }
  });

  it("audits what an assistant did, in the host's own file, with no note text", async () => {
    const host = await throwawayHost();
    const { client, close } = await connect(host);
    try {
      await client.callTool({ name: "sample_add", arguments: { text: "The bike pump lives in the hall cupboard." } });
      await client.callTool({ name: "sample_list", arguments: {} });

      const tools = host.store.listAudit().map((entry) => entry.tool);
      expect(tools).toEqual(["sample.list", "sample.add"]);
      expect(auditText(host)).not.toMatch(/bike|pump|cupboard/);
    } finally {
      await close();
      await host.close();
    }
  });
});

describe("the session from the environment", () => {
  it("takes the folder from the working directory, and the id and agent from SEEDLING_ variables", () => {
    const session = sessionFromEnvironment(
      { SEEDLING_SESSION_ID: "session-jane-2", SEEDLING_AGENT: "reviewer" },
      "/nonexistent/elmwood",
    );
    expect(session).toEqual({
      id: "session-jane-2",
      folder: "/nonexistent/elmwood",
      agent: "reviewer",
    });
  });

  it("takes Claude Code's session id when SEEDLING_SESSION_ID is not set, and SEEDLING_SESSION_ID over it", () => {
    const claude = "7d3c1f2e-5a4b-4c6d-8e9f-0a1b2c3d4e5f";
    expect(sessionFromEnvironment({ CLAUDE_CODE_SESSION_ID: claude }, "/nonexistent/elmwood").id).toBe(claude);
    expect(
      sessionFromEnvironment({ CLAUDE_CODE_SESSION_ID: claude, SEEDLING_SESSION_ID: "session-sam-1" }, "/nonexistent/elmwood")
        .id,
    ).toBe("session-sam-1");
  });

  it("makes up a fresh session id per server when none is given, and names no agent", () => {
    const a = sessionFromEnvironment({}, "/nonexistent/elmwood");
    const b = sessionFromEnvironment({}, "/nonexistent/elmwood");
    expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.id).not.toBe(b.id);
    expect(a.agent).toBeNull();
  });
});

describe("the host's app tools", () => {
  /** A server whose app tools see a throwaway app folder, a stand in GitHub and no real `open`. */
  async function connectWithApp(host: MiniHost, app: NonNullable<Parameters<typeof createMcpServer>[1]>["app"]) {
    const server = createMcpServer(host, { instructions: INSTRUCTIONS, session: SESSION, ...(app ? { app } : {}) });
    const client = new Client({ name: "test-assistant", version: "0.0.1" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return { client, close: async () => void (await Promise.all([client.close(), server.close()])) };
  }

  function appFolder(): NodeJS.ProcessEnv {
    return { SEEDLING_APP_DIR: mkdtempSync(join(tmpdir(), "seedling-test-apps-")) };
  }

  function bundle(at: string, version: string) {
    mkdirSync(join(at, "Contents"), { recursive: true });
    writeFileSync(
      join(at, "Contents", "Info.plist"),
      `<plist><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`,
    );
  }

  it("are listed with their schemas, and the instructions name them", async () => {
    const host = await throwawayHost();
    const { client, close } = await connectWithApp(host, { env: appFolder() });
    try {
      const listed = await client.listTools();
      const install = listed.tools.find((tool) => tool.name === "app_install");
      expect(install?.inputSchema.required).toEqual(["confirmedByUser"]);
      expect(install?.annotations?.openWorldHint).toBe(true);
      expect(listed.tools.find((tool) => tool.name === "app_status")?.annotations?.readOnlyHint).toBe(true);
      // The caller's sentences come first, and the closing one is always kept.
      expect(client.getInstructions()).toBe(`${INSTRUCTIONS.join(" ")} ${CLOSING_INSTRUCTION}`);
      expect(CLOSING_INSTRUCTION).toContain("app_open");
      expect(CLOSING_INSTRUCTION).toContain("app_install");
      expect(client.getServerVersion()).toMatchObject({ name: "seedling", version: HOST_VERSION });
    } finally {
      await close();
      await host.close();
    }
  });

  it("app_status reads the app folder and reaches no network", async () => {
    const host = await throwawayHost();
    const env = appFolder();
    bundle(join(env["SEEDLING_APP_DIR"]!, "Seedling.app"), "0.0.0-older");
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    const { client, close } = await connectWithApp(host, { env, fetch, supported: true });
    try {
      const status = payloadOf<Record<string, unknown>>(await client.callTool({ name: "app_status", arguments: {} }));
      expect(status).toMatchObject({
        supported: true,
        version: "0.0.0-older",
        available: HOST_VERSION,
        behind: true,
        path: join(env["SEEDLING_APP_DIR"]!, "Seedling.app"),
      });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await close();
      await host.close();
    }
  });

  it("app_install refuses without confirmedByUser, and downloads nothing", async () => {
    const host = await throwawayHost();
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    const { client, close } = await connectWithApp(host, { env: appFolder(), fetch, supported: true });
    try {
      for (const args of [{}, { confirmedByUser: false }, { confirmedByUser: "yes" }]) {
        const result = (await client.callTool({ name: "app_install", arguments: args })) as { isError?: boolean };
        expect(result.isError).toBe(true);
        expect(payloadOf<{ message: string }>(result).message).toMatch(/^refused/);
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await close();
      await host.close();
    }
  });

  it("app_install with the owner's yes asks for this server's own release", async () => {
    const host = await throwawayHost();
    const fetch = vi.fn(async () => new Response("{}", { status: 404 })) as unknown as typeof globalThis.fetch &
      ReturnType<typeof vi.fn>;
    const { client, close } = await connectWithApp(host, { env: appFolder(), fetch, supported: true });
    try {
      const result = await client.callTool({ name: "app_install", arguments: { confirmedByUser: true } });
      expect(payloadOf<{ ok: boolean; message: string }>(result)).toMatchObject({ ok: false });
      expect(String(fetch.mock.calls[0]![0])).toBe(
        `https://api.github.com/repos/starside-io/plugin-seed/releases/tags/v${HOST_VERSION}`,
      );
    } finally {
      await close();
      await host.close();
    }
  });

  it("app_open opens an installed app, says when there is none, and writes no audit line", async () => {
    const host = await throwawayHost();
    const env = appFolder();
    const open = vi.fn(async () => undefined);
    const { client, close } = await connectWithApp(host, { env, open, supported: true });
    try {
      const missing = payloadOf<{ opened: boolean; message: string }>(await client.callTool({ name: "app_open", arguments: {} }));
      expect(missing.opened).toBe(false);
      expect(missing.message).toContain("app_install");
      expect(open).not.toHaveBeenCalled();

      bundle(join(env["SEEDLING_APP_DIR"]!, "Seedling.app"), HOST_VERSION);
      const opened = payloadOf<{ opened: boolean }>(await client.callTool({ name: "app_open", arguments: {} }));
      expect(opened.opened).toBe(true);
      expect(open).toHaveBeenCalledTimes(1);
      expect(host.store.listAudit()).toEqual([]);
    } finally {
      await close();
      await host.close();
    }
  });

  it("app_open on a machine the app is not built for points at the browser", async () => {
    const host = await throwawayHost();
    const open = vi.fn(async () => undefined);
    const { client, close } = await connectWithApp(host, { env: appFolder(), open, supported: false });
    try {
      const answer = payloadOf<{ opened: boolean; message: string }>(await client.callTool({ name: "app_open", arguments: {} }));
      expect(answer.opened).toBe(false);
      expect(answer.message).toContain("seedling serve");
      expect(open).not.toHaveBeenCalled();
    } finally {
      await close();
      await host.close();
    }
  });
});
