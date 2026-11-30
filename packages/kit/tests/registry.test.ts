import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  createModule,
  createRegistry,
  defineTool,
  fromMcpName,
  invokeTool,
  mcpName,
  ToolError,
  type ToolContext,
  type ToolKind,
} from "../src/index.js";
import { testPorts, type TestPorts } from "./test-ports.js";

describe("the registry", () => {
  let host: TestPorts;

  beforeEach(() => {
    host = testPorts({ greeting: "stored" });
  });

  const probe = (kind: ToolKind, handler: (ctx: ToolContext) => Promise<unknown>) =>
    createRegistry([
      defineTool({
        name: "probe.run",
        title: "Probe",
        kind,
        summary: "A test tool.",
        input: z.object({ count: z.number().optional() }).passthrough(),
        handler: (ctx) => handler(ctx),
        auditIds: () => ({
          itemIds: ["2b1f0c4e-1111-4222-8333-944455556666", "a title with spaces"],
          "a bad key": ["kept-nowhere"],
        }),
      }),
    ]);

  it("refuses an unknown tool and writes no audit line for it", async () => {
    const reg = probe("read", async () => ({}));
    await expect(invokeTool(reg, host.ports, "probe.nothing", {})).rejects.toMatchObject({
      code: "unknown_tool",
    });
    expect(host.audit).toEqual([]);
  });

  it("refuses invalid input before the handler runs, and audits the refusal", async () => {
    let ran = 0;
    const reg = probe("write", async () => {
      ran += 1;
      return {};
    });
    const error = await invokeTool(reg, host.ports, "probe.run", { count: "three" }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ToolError);
    expect(error).toMatchObject({ code: "invalid_input" });
    expect(ran).toBe(0);
    expect(host.audit).toEqual([
      { tool: "probe.run", kind: "write", at: expect.any(Date), detail: { refused: "invalid_input" } },
    ]);
  });

  it("audits a success with counts and flags, and keeps only ids in the audit ids", async () => {
    const reg = probe("read", async () => ({
      count: 2,
      done: true,
      title: "A walk by the canal",
      rows: [{ text: "one" }, { text: "two" }, { text: "three" }],
    }));
    await invokeTool(reg, host.ports, "probe.run", {});
    expect(host.audit).toEqual([
      {
        tool: "probe.run",
        kind: "read",
        at: expect.any(Date),
        ids: { itemIds: ["2b1f0c4e-1111-4222-8333-944455556666"] },
        detail: { count: 2, done: true, rowsCount: 3 },
      },
    ]);
  });

  it("passes a handler's ToolError through with its code, and audits the refusal", async () => {
    const reg = probe("needs-ok", async () => {
      throw new ToolError("refused", "The owner has not said yes.", { needs: "confirmedByUser" });
    });
    await expect(invokeTool(reg, host.ports, "probe.run", {})).rejects.toMatchObject({
      code: "refused",
      message: "The owner has not said yes.",
      detail: { needs: "confirmedByUser" },
    });
    expect(host.audit.at(-1)).toMatchObject({
      tool: "probe.run",
      kind: "needs-ok",
      detail: { refused: "refused" },
    });
  });

  it("audits an unexpected failure as failed and rethrows it untouched", async () => {
    const boom = new Error("The disk went away.");
    const reg = probe("write", async () => {
      throw boom;
    });
    await expect(invokeTool(reg, host.ports, "probe.run", {})).rejects.toBe(boom);
    expect(host.audit.at(-1)).toMatchObject({ detail: { refused: "failed" } });
  });

  it("emits queued events only after the handler returns, and drops them when it throws", async () => {
    let emittedDuringHandler = -1;
    const ok = probe("write", async (ctx) => {
      ctx.emit("probe.item.added", { itemId: "i1" });
      emittedDuringHandler = host.events.length;
      return {};
    });
    await invokeTool(ok, host.ports, "probe.run", {});
    expect(emittedDuringHandler).toBe(0);
    expect(host.events).toEqual([{ name: "probe.item.added", payload: { itemId: "i1" } }]);

    const failing = probe("write", async (ctx) => {
      ctx.emit("probe.item.added", { itemId: "i2" });
      throw new ToolError("conflict", "Taken.");
    });
    await expect(invokeTool(failing, host.ports, "probe.run", {})).rejects.toMatchObject({
      code: "conflict",
    });
    expect(host.events).toHaveLength(1);
  });

  it("hands the handler the silo, the config, the session, the actor and a fixed now", async () => {
    const now = new Date("2026-12-27T10:00:00.000Z");
    const reg = probe("read", async (ctx) => ({
      db: ctx.db,
      config: ctx.config,
      session: ctx.session,
      actor: ctx.actor,
      now: ctx.now,
    }));
    const result = await invokeTool(reg, host.ports, "probe.run", {}, {
      now,
      session: { id: "s1", folder: "/work/harbour" },
    });
    expect(result).toEqual({
      db: host.silo,
      config: { greeting: "stored" },
      session: { id: "s1", folder: "/work/harbour", agent: null },
      actor: "user",
      now,
    });
  });

  it("runs the stored config through parseConfig when one is given", async () => {
    const reg = probe("read", async (ctx) => ({ config: ctx.config }));
    const result = await invokeTool(reg, host.ports, "probe.run", {}, {
      parseConfig: (raw) => ({ ...(raw as object), parsed: true }),
    });
    expect(result).toEqual({ config: { greeting: "stored", parsed: true } });
  });

  it("runs a nested call through the registry, in the same session and at the same now", async () => {
    const now = new Date("2026-12-28T08:30:00.000Z");
    const reg = createRegistry([
      defineTool({
        name: "probe.outer",
        title: "Outer",
        kind: "write",
        summary: "Calls the inner tool.",
        input: z.object({}),
        handler: async (ctx) => ({ inner: await ctx.invoke("probe.inner", {}, { actor: "proposal:p1" }) }),
      }),
      defineTool({
        name: "probe.inner",
        title: "Inner",
        kind: "read",
        summary: "Says who called.",
        input: z.object({}),
        handler: async (ctx) => ({ actor: ctx.actor, now: ctx.now, session: ctx.session.id }),
      }),
    ]);
    const result = await invokeTool(reg, host.ports, "probe.outer", {}, { now, session: { id: "s9" } });
    expect(result).toEqual({ inner: { actor: "proposal:p1", now, session: "s9" } });
    expect(host.audit.map((line) => line.tool)).toEqual(["probe.inner", "probe.outer"]);
  });

  it("maps names to MCP and back", () => {
    const reg = probe("read", async () => ({}));
    expect(mcpName("probe.run")).toBe("probe_run");
    expect(mcpName("probe.fs.view")).toBe("probe_fs_view");
    expect(fromMcpName(reg, "probe_run")).toBe("probe.run");
    expect(fromMcpName(reg, "probe_nothing")).toBeUndefined();
  });

  it("refuses two tools with one name", () => {
    const [tool] = probe("read", async () => ({})).tools;
    expect(() => createRegistry([tool!, tool!])).toThrow(/Two tools/);
  });
});

describe("createModule", () => {
  const reg = createRegistry([
    defineTool({
      name: "probe.echo",
      title: "Echo",
      kind: "read",
      summary: "Answers the configured limit.",
      input: z.object({}),
      handler: async (ctx: ToolContext<unknown, { limit: number }>) => ({ limit: ctx.config.limit }),
    }),
  ]);

  it("lists the tools without their schemas and invokes through the registry", async () => {
    const host = testPorts({ limit: "7" });
    const api = createModule(reg, {
      parseConfig: (raw) => ({ limit: Number((raw as { limit: string }).limit) }),
    })(host.ports);

    expect(api.tools).toBe(reg.tools);
    expect(api.describe()).toEqual([
      { name: "probe.echo", title: "Echo", kind: "read", summary: "Answers the configured limit." },
    ]);
    await expect(api.invoke("probe.echo", {}, { session: { id: "s1" } })).resolves.toEqual({ limit: 7 });
    expect(host.audit).toHaveLength(1);
  });

  it("answers handled false for a delivery when the module has no listener", async () => {
    const api = createModule(reg)(testPorts().ports);
    await expect(api.deliver({ name: "host.session.ended", payload: {} })).resolves.toEqual({
      handled: false,
    });
  });

  it("hands a delivery to the module's listener with the ports", async () => {
    const host = testPorts();
    const seen: unknown[] = [];
    const api = createModule(reg, {
      deliver: async (ports, event, options) => {
        seen.push([ports === host.ports, event, options]);
        return { handled: true, detail: { touched: 1 } };
      },
    })(host.ports);
    const now = new Date("2026-12-29T09:00:00.000Z");
    await expect(
      api.deliver({ name: "host.session.ended", payload: { sessionId: "s1" } }, { now }),
    ).resolves.toEqual({ handled: true, detail: { touched: 1 } });
    expect(seen).toEqual([[true, { name: "host.session.ended", payload: { sessionId: "s1" } }, { now }]]);
  });
});
