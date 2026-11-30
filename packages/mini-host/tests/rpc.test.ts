import { describe, expect, it } from "vitest";

import { createApp, serveMiniHost } from "../src/server.js";
import { HOST_VERSION } from "../src/version.js";
import { addNote, auditText, filesIn, noteCount, testModule, throwawayDir, throwawayHost } from "./harness.js";

/**
 * POST /rpc: the one way in, and the only one a UI has. Everything here goes
 * through the same registry the MCP server uses, so a refusal reads the same
 * from both and neither gets a privileged path.
 */

type Json = Record<string, unknown>;

async function post(app: ReturnType<typeof createApp>, body: unknown) {
  const response = await app.request("/rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Json };
}

const TEXT = "The spare key hangs by the back door of the cottage in Elmwood.";

describe("the HTTP surface", () => {
  it("answers /health with where the files are, as compact JSON", async () => {
    const host = await throwawayHost();
    try {
      const response = await createApp(host).request("/health");
      expect(response.status).toBe(200);
      const text = await response.text();
      // The desktop shell reads this without a JSON parser.
      expect(text).toContain('"ok":true');
      expect(text).toContain('"tools":3');
      expect(JSON.parse(text)).toEqual({
        ok: true,
        silo: host.siloPath,
        hostDb: host.hostPath,
        tools: 3,
        pid: process.pid,
        fingerprint: testModule.surfaceFingerprint(),
        version: HOST_VERSION,
      });
    } finally {
      await host.close();
    }
  });

  it("lists the tool surface for a client building a palette", async () => {
    const host = await throwawayHost();
    try {
      const response = await createApp(host).request("/rpc/tools");
      const body = (await response.json()) as { tools: Array<{ name: string; kind: string }> };
      expect(body.tools.map((tool) => `${tool.kind} ${tool.name}`)).toEqual([
        "read sample.list",
        "write sample.add",
        "needs-ok sample.clear",
      ]);
    } finally {
      await host.close();
    }
  });
});

describe("add and list over HTTP", () => {
  it("writes and reads back on a real socket", async () => {
    const running = await serveMiniHost({ module: testModule, ...filesIn(throwawayDir()), port: 0 });
    const call = async (tool: string, input: Json) => {
      const response = await fetch(`${running.url}/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tool, input }),
      });
      return { status: response.status, body: (await response.json()) as Json };
    };

    try {
      const empty = await call("sample.list", {});
      expect(empty.status).toBe(200);
      expect(empty.body).toEqual({ ok: true, tool: "sample.list", result: { notes: [], total: 0 } });

      const written = await call("sample.add", { text: TEXT });
      expect(written.status).toBe(200);
      const note = (written.body.result as { note: { id: string; text: string } }).note;
      expect(note.text).toBe(TEXT);

      const listed = await call("sample.list", {});
      expect(listed.body.result).toMatchObject({ notes: [{ id: note.id, text: TEXT }], total: 1 });

      // The audit line went to host.db, and holds no note text.
      expect(running.host.store.listAudit().map((entry) => entry.tool)).toEqual([
        "sample.list",
        "sample.add",
        "sample.list",
      ]);
      expect(auditText(running.host)).not.toContain("spare key");
    } finally {
      await running.close();
    }
  });
});

describe("a call over /rpc", () => {
  it("gives each refusal its own status code and keeps the message", async () => {
    const host = await throwawayHost();
    const app = createApp(host);
    try {
      await addNote(host, TEXT);

      const unknown = await post(app, { tool: "sample.nope", input: {} });
      expect(unknown.status).toBe(404);
      expect(unknown.body).toMatchObject({ ok: false, tool: "sample.nope", error: { code: "unknown_tool" } });

      const invalid = await post(app, { tool: "sample.add", input: { text: "" } });
      expect(invalid.status).toBe(400);
      expect(invalid.body).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      const issues = (invalid.body.error as { detail: { issues: Array<{ path: string[]; message: string }> } }).detail
        .issues;
      expect(issues[0]!.path).toEqual(["text"]);
      expect(typeof issues[0]!.message).toBe("string");

      // A needs-ok tool without the owner's yes is refused, and nothing goes.
      const unconfirmed = await post(app, { tool: "sample.clear", input: {} });
      expect(unconfirmed.status).toBe(409);
      expect(unconfirmed.body).toMatchObject({ ok: false, error: { code: "refused" } });
      expect(noteCount(host)).toBe(1);

      const confirmed = await post(app, { tool: "sample.clear", input: { confirmedByUser: true } });
      expect(confirmed.status).toBe(200);
      expect(confirmed.body).toMatchObject({ ok: true, result: { removed: 1 } });
      expect(noteCount(host)).toBe(0);

      const noTool = await post(app, { input: {} });
      expect(noTool.status).toBe(400);

      const notJson = await app.request("/rpc", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "not json",
      });
      expect(notJson.status).toBe(400);
    } finally {
      await host.close();
    }
  });

  it("maps every tool error code to its status, and anything else to 500", async () => {
    const { statusOf } = await import("../src/rpc.js");
    expect(
      ["unknown_tool", "not_found", "invalid_input", "refused", "conflict", "unavailable", "not_implemented", "failed"].map(
        statusOf,
      ),
    ).toEqual([404, 404, 400, 409, 409, 503, 501, 500]);
  });

  it("has no route that reaches the silo without a tool", async () => {
    const host = await throwawayHost();
    const app = createApp(host);
    try {
      for (const path of ["/notes", "/silo", "/db", "/query", "/sql", "/media"]) {
        const response = await app.request(path);
        expect(response.status, path).toBe(404);
      }
    } finally {
      await host.close();
    }
  });
});

describe("the review queue", () => {
  const propose = (host: Awaited<ReturnType<typeof throwawayHost>>) =>
    host.ports.review.propose({
      tool: "sample.add",
      subjectId: null,
      payload: { text: "Sam Rivera prefers the window seat." },
      summary: "A note about a seat",
    });

  it("with no decide tool, lists what was proposed and decides in host.db only", async () => {
    const host = await throwawayHost();
    const app = createApp(host);
    try {
      const { id } = await propose(host);

      const listed = await app.request("/host/review");
      expect((await listed.json()) as unknown).toMatchObject({
        proposals: [{ id, state: "pending", tool: "sample.add" }],
      });

      const confirmed = await app.request(`/host/review/${id}/confirm`, { method: "POST" });
      expect(confirmed.status).toBe(200);
      expect(await confirmed.json()).toEqual({ ok: true, id, state: "confirmed" });
      // Marked, and nothing ran: the host does not know how to apply a payload.
      expect(noteCount(host)).toBe(0);
      expect(host.store.listProposals("confirmed")).toHaveLength(1);

      // Decided once, so a second decision is a conflict.
      const again = await app.request(`/host/review/${id}/reject`, { method: "POST" });
      expect(again.status).toBe(409);

      const other = await propose(host);
      const rejected = await app.request(`/host/review/${other.id}/reject`, { method: "POST" });
      expect(await rejected.json()).toEqual({ ok: true, id: other.id, state: "discarded" });

      const missing = await app.request(`/host/review/nope/confirm`, { method: "POST" });
      expect(missing.status).toBe(404);

      const bad = await app.request(`/host/review/${id}/maybe`, { method: "POST" });
      expect(bad.status).toBe(400);
    } finally {
      await host.close();
    }
  });

  it("with a decide tool, calls it by name with the owner's yes", async () => {
    // The sample module has no decide tool, so the clear tool stands in: what
    // matters here is that the route calls the named tool with confirmedByUser.
    const host = await throwawayHost({ decideTool: "sample.clear" });
    const app = createApp(host);
    try {
      await addNote(host, TEXT);
      const { id } = await propose(host);

      const decided = await app.request(`/host/review/${id}/confirm`, { method: "POST" });
      expect(decided.status).toBe(200);
      expect(await decided.json()).toEqual({ ok: true, removed: 1 });
      expect(noteCount(host)).toBe(0);
      expect(host.store.listAudit()[0]).toMatchObject({ tool: "sample.clear" });
      // The tool owns the row, so the route did not mark it itself.
      expect(host.store.listProposals("pending")).toHaveLength(1);
    } finally {
      await host.close();
    }

    const missing = await throwawayHost({ decideTool: "sample.nope" });
    try {
      const response = await createApp(missing).request(`/host/review/anything/confirm`, { method: "POST" });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: "unknown_tool" } });
    } finally {
      await missing.close();
    }
  });
});

describe("the audit log, the event feed and the config", () => {
  it("shows each, and takes a config change through the module's validator", async () => {
    const host = await throwawayHost();
    const app = createApp(host);
    try {
      await addNote(host, TEXT);

      const events = (await (await app.request("/host/events")).json()) as { events: Array<{ name: string }> };
      expect(events.events.map((event) => event.name)).toEqual(["sample.note.added"]);

      const audit = (await (await app.request("/host/audit")).json()) as { entries: Array<{ tool: string }> };
      expect(audit.entries.map((entry) => entry.tool)).toEqual(["sample.add"]);
      expect(JSON.stringify(audit)).not.toContain("spare key");

      // Nothing stored yet: the module's defaults.
      const config = (await (await app.request("/host/config")).json()) as { config: { listLimit: number } };
      expect(config).toEqual({ config: { listLimit: 50 } });

      const changed = await app.request("/host/config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ listLimit: 20 }),
      });
      expect(changed.status).toBe(200);
      expect(await changed.json()).toEqual({ config: { listLimit: 20 } });
      expect(host.store.readSetting("module.config")).toEqual({ listLimit: 20 });

      const invalid = await app.request("/host/config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ listLimit: 0 }),
      });
      expect(invalid.status).toBe(400);
      expect(typeof ((await invalid.json()) as { error: unknown }).error).toBe("string");
      expect(host.config()).toEqual({ listLimit: 20 });

      const notJson = await app.request("/host/config", { method: "POST", body: "nope" });
      expect(notJson.status).toBe(400);
    } finally {
      await host.close();
    }
  });

  it("stores the config as plain JSON when the module gives no reader", async () => {
    const { config: _config, ...bare } = testModule;
    const host = await throwawayHost({ module: bare });
    const app = createApp(host);
    try {
      expect(await (await app.request("/host/config")).json()).toEqual({ config: {} });
      const changed = await app.request("/host/config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ anything: "goes" }),
      });
      expect(await changed.json()).toEqual({ config: { anything: "goes" } });
    } finally {
      await host.close();
    }
  });
});
