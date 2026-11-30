import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ToolError } from "@seedling/kit";

import type { Note } from "../../src/index.js";
import { auditStrings, testHost, type TestHost } from "../test-host.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("the sample tools", () => {
  let host: TestHost;

  beforeEach(() => {
    host = testHost();
  });
  afterEach(() => {
    host.close();
  });

  const addNote = (text: string, at: string) =>
    host.invoke<{ note: Note }>("sample.add", { text }, { now: new Date(at) });

  describe("sample.add", () => {
    it("stores a note and answers it", async () => {
      const { note } = await addNote("  Water the fig tree on Fridays.  ", "2026-12-01T09:00:00.000Z");
      expect(note).toEqual({
        id: expect.stringMatching(UUID),
        text: "Water the fig tree on Fridays.",
        createdAt: "2026-12-01T09:00:00.000Z",
      });
      expect(host.db.prepare(`SELECT "id", "text", "created_at" FROM "note"`).all()).toEqual([
        { id: note.id, text: "Water the fig tree on Fridays.", created_at: "2026-12-01T09:00:00.000Z" },
      ]);
    });

    it("emits sample.note.added with the id and no text", async () => {
      const { note } = await addNote("The spare key is with the neighbour.", "2026-12-01T09:00:00.000Z");
      expect(host.events).toEqual([{ name: "sample.note.added", payload: { noteId: note.id } }]);
    });

    it("audits the write with the id and no text", async () => {
      const { note } = await addNote("The spare key is with the neighbour.", "2026-12-01T09:00:00.000Z");
      expect(host.audit).toEqual([
        { tool: "sample.add", kind: "write", at: new Date("2026-12-01T09:00:00.000Z"), ids: { noteIds: [note.id] } },
      ]);
    });

    it("refuses an empty note as invalid input, stores nothing and emits nothing", async () => {
      await expect(host.invoke("sample.add", { text: "   " })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(host.invoke("sample.add", {})).rejects.toMatchObject({ code: "invalid_input" });
      expect(host.db.prepare(`SELECT COUNT(*) AS "n" FROM "note"`).get()).toEqual({ n: 0 });
      expect(host.events).toEqual([]);
      expect(host.audit.map((line) => line.detail)).toEqual([
        { refused: "invalid_input" },
        { refused: "invalid_input" },
      ]);
    });
  });

  describe("sample.list", () => {
    it("answers an empty list on a fresh silo", async () => {
      await expect(host.invoke("sample.list")).resolves.toEqual({ notes: [], total: 0 });
    });

    it("lists the notes newest first, with the total", async () => {
      const first = await addNote("Order more seed trays.", "2026-12-01T09:00:00.000Z");
      const second = await addNote("Repot the basil.", "2026-12-02T09:00:00.000Z");
      const third = await addNote("Sharpen the secateurs.", "2026-12-03T09:00:00.000Z");

      await expect(host.invoke("sample.list")).resolves.toEqual({
        notes: [third.note, second.note, first.note],
        total: 3,
      });
    });

    it("honours a limit and still answers the whole total", async () => {
      await addNote("Order more seed trays.", "2026-12-01T09:00:00.000Z");
      await addNote("Repot the basil.", "2026-12-02T09:00:00.000Z");
      const newest = await addNote("Sharpen the secateurs.", "2026-12-03T09:00:00.000Z");

      await expect(host.invoke("sample.list", { limit: 1 })).resolves.toEqual({
        notes: [newest.note],
        total: 3,
      });
      await expect(host.invoke("sample.list", { limit: 0 })).rejects.toMatchObject({ code: "invalid_input" });
    });

    it("falls back to the listLimit setting, and to its default when the stored value is bad", async () => {
      for (let day = 1; day <= 3; day += 1) await addNote(`Note number ${day}.`, `2026-12-0${day}T09:00:00.000Z`);

      host.config = { listLimit: 2 };
      await expect(host.invoke<{ notes: Note[] }>("sample.list")).resolves.toMatchObject({
        notes: [{ text: "Note number 3." }, { text: "Note number 2." }],
        total: 3,
      });

      host.config = { listLimit: "many", somethingElse: true };
      const all = await host.invoke<{ notes: Note[] }>("sample.list");
      expect(all.notes).toHaveLength(3);
    });

    it("emits nothing and audits counts and ids only", async () => {
      const { note } = await addNote("Order more seed trays.", "2026-12-01T09:00:00.000Z");
      host.audit.length = 0;
      host.events.length = 0;
      await host.invoke("sample.list");
      expect(host.events).toEqual([]);
      expect(host.audit).toEqual([
        {
          tool: "sample.list",
          kind: "read",
          at: expect.any(Date),
          ids: { noteIds: [note.id] },
          detail: { notesCount: 1, total: 1 },
        },
      ]);
    });
  });

  describe("sample.clear", () => {
    beforeEach(async () => {
      await addNote("Order more seed trays.", "2026-12-01T09:00:00.000Z");
      await addNote("Repot the basil.", "2026-12-02T09:00:00.000Z");
      host.audit.length = 0;
    });

    it("refuses without confirmedByUser, deletes nothing, and the audit records the refusal", async () => {
      for (const input of [{}, { confirmedByUser: false }]) {
        const error = await host.invoke("sample.clear", input).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ToolError);
        expect(error).toMatchObject({ code: "refused", detail: { needs: "confirmedByUser" } });
      }
      await expect(host.invoke("sample.list")).resolves.toMatchObject({ total: 2 });
      expect(host.audit.slice(0, 2)).toEqual([
        { tool: "sample.clear", kind: "needs-ok", at: expect.any(Date), detail: { refused: "refused" } },
        { tool: "sample.clear", kind: "needs-ok", at: expect.any(Date), detail: { refused: "refused" } },
      ]);
    });

    it("refuses a yes that is not the boolean true", async () => {
      await expect(host.invoke("sample.clear", { confirmedByUser: "yes" })).rejects.toMatchObject({
        code: "invalid_input",
      });
      await expect(host.invoke("sample.list")).resolves.toMatchObject({ total: 2 });
    });

    it("deletes every note once the owner has confirmed, and audits the count", async () => {
      await expect(host.invoke("sample.clear", { confirmedByUser: true })).resolves.toEqual({ removed: 2 });
      await expect(host.invoke("sample.list")).resolves.toEqual({ notes: [], total: 0 });
      expect(host.audit[0]).toEqual({
        tool: "sample.clear",
        kind: "needs-ok",
        at: expect.any(Date),
        detail: { removed: 2 },
      });
      await expect(host.invoke("sample.clear", { confirmedByUser: true })).resolves.toEqual({ removed: 0 });
    });
  });

  it("no audit line holds note text after a session that touched every tool", async () => {
    const texts = ["Quince jelly recipe from the allotment", "Lantern batteries are in the blue tin"];
    for (const text of texts) await host.invoke("sample.add", { text });
    await host.invoke("sample.list");
    await host.invoke("sample.clear", {}).catch(() => undefined);
    await host.invoke("sample.clear", { confirmedByUser: true });

    expect(new Set(host.audit.map((line) => line.tool))).toEqual(new Set(host.api.tools.map((tool) => tool.name)));
    for (const value of auditStrings(host)) expect(value, value).toMatch(/^[A-Za-z0-9_.:/-]{1,128}$/);
    const logged = auditStrings(host).join("\n");
    for (const text of texts) expect(logged).not.toContain(text);
  });

  it("refuses an unknown tool", async () => {
    await expect(host.invoke("sample.nothing")).rejects.toMatchObject({ code: "unknown_tool" });
  });

  it("describes the three tools, one of each kind", () => {
    expect(host.api.describe().map((tool) => [tool.name, tool.kind])).toEqual([
      ["sample.list", "read"],
      ["sample.add", "write"],
      ["sample.clear", "needs-ok"],
    ]);
  });
});
