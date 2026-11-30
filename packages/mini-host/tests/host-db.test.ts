import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { backupHostDb, openHostDb, resolveHostDbPath } from "../src/host-db.js";
import { CLAIM_LAPSE_MS, HostStore } from "../src/ports/host-store.js";

/** host.db: the second file, and what the host keeps in it. */

function throwaway() {
  const dir = mkdtempSync(join(tmpdir(), "seedling-test-hostdb-"));
  const host = openHostDb(join(dir, "host.db"));
  return { host, store: new HostStore(host), dir };
}

function tableNames(host: ReturnType<typeof openHostDb>): string[] {
  return (
    host.db.prepare(`SELECT "name" FROM sqlite_master WHERE "type" = 'table'`).all() as Array<{ name: string }>
  ).map((row) => row.name);
}

describe("host.db", () => {
  it("sits beside the silo unless told otherwise", () => {
    expect(resolveHostDbPath({}, "/tmp/example-x/seedling.db")).toBe("/tmp/example-x/host.db");
    expect(resolveHostDbPath({ SEEDLING_HOST_DB_PATH: "/tmp/elsewhere/h.db" }, "/tmp/example-x/seedling.db")).toBe(
      "/tmp/elsewhere/h.db",
    );
  });

  it("creates its tables and asserts the same pragmas as the silo", () => {
    const { host } = throwaway();
    try {
      const names = tableNames(host);
      for (const table of ["proposal", "proposal_claim", "audit", "setting", "value", "event"]) {
        expect(names).toContain(table);
      }
      expect(names).toHaveLength(7);

      const journal = host.db.prepare("PRAGMA journal_mode").get() as Record<string, unknown>;
      expect(String(Object.values(journal)[0]).toLowerCase()).toBe("wal");

      const keys = host.db.prepare("PRAGMA foreign_keys").get() as Record<string, unknown>;
      expect(Number(Object.values(keys)[0])).toBe(1);

      const version = host.db.prepare("PRAGMA user_version").get() as Record<string, unknown>;
      expect(Number(Object.values(version)[0])).toBe(1);
    } finally {
      host.close();
    }
  });

  it("holds nothing from the silo", () => {
    const { host } = throwaway();
    try {
      // One file per owner: no module tables in here, ever.
      for (const table of ["note", "_migrations"]) {
        expect(tableNames(host)).not.toContain(table);
      }
    } finally {
      host.close();
    }
  });

  it("round trips a proposal with its group, and decides it once", () => {
    const { host, store } = throwaway();
    try {
      const group = { id: "g1", title: "Drafted on 2026-12-27", detail: "two candidates", meta: { job: "draft" } };
      const { id } = store.propose({
        tool: "sample.add",
        subjectId: null,
        payload: { text: "Prefers oat milk in coffee." },
        summary: "A note about coffee",
        group,
      });

      const pending = store.listProposals("pending");
      expect(pending).toHaveLength(1);
      expect(pending[0]!.tool).toBe("sample.add");
      expect(pending[0]!.payload).toEqual({ text: "Prefers oat milk in coffee." });
      expect(pending[0]!.group).toEqual(group);

      expect(store.decideProposal(id, "confirmed")).toBe(true);
      // A decided proposal is not decided twice.
      expect(store.decideProposal(id, "discarded")).toBe(false);
      expect(store.listProposals("pending")).toHaveLength(0);
      expect(store.listProposals("confirmed")).toHaveLength(1);
      expect(store.listProposals("all")).toHaveLength(1);
    } finally {
      host.close();
    }
  });

  it("appends to the audit log, ids and counts only, and never rewrites it", () => {
    const { host, store } = throwaway();
    try {
      store.logAudit({
        tool: "sample.list",
        kind: "read",
        at: new Date("2026-12-27T10:00:00.000Z"),
        ids: { noteIds: ["note-001"] },
        detail: { notesCount: 1, total: 1 },
      });
      store.logAudit({ tool: "sample.clear", kind: "needs-ok", at: new Date("2026-12-27T10:00:01.000Z") });

      const entries = store.listAudit();
      expect(entries).toHaveLength(2);
      expect(entries[0]!.tool).toBe("sample.clear");
      expect(entries[0]!.ids).toBeNull();
      expect(entries[1]!.ids).toEqual({ noteIds: ["note-001"] });
      expect(entries[1]!.detail).toEqual({ notesCount: 1, total: 1 });
    } finally {
      host.close();
    }
  });

  it("keeps settings, values and events, and updates values under one lock", () => {
    const { host, store } = throwaway();
    try {
      store.writeSetting("module.config", { listLimit: 20 });
      expect(store.readSetting("module.config")).toEqual({ listLimit: 20 });
      store.writeSetting("module.config", { listLimit: 90 });
      expect(store.readSetting("module.config")).toEqual({ listLimit: 90 });
      expect(store.readSetting("nothing.here")).toBeUndefined();

      expect(store.readValue("owner.line")).toBeUndefined();
      store.writeValue("owner.line", "Jane Doe, who keeps bees in Elmwood.");
      expect(store.readValue("owner.line")).toBe("Jane Doe, who keeps bees in Elmwood.");

      const after = store.updateValues(["seen"], (current) => ({
        seen: [...((current["seen"] as string[] | undefined) ?? []), "first"],
      }));
      expect(after).toEqual({ seen: ["first"] });
      expect(store.readValue("seen")).toEqual(["first"]);

      store.recordEvent("sample.note.added", { noteId: "n1" });
      expect(store.listEvents()[0]).toMatchObject({ name: "sample.note.added", payload: { noteId: "n1" } });
    } finally {
      host.close();
    }
  });

  it("lets one holder claim a pending proposal, and frees it once decided", () => {
    const { host, store } = throwaway();
    try {
      const { id } = store.propose({ tool: "sample.add", payload: { text: "A note." } });
      expect(store.claimProposal(id, "first")).toBe(true);
      expect(store.claimProposal(id, "second")).toBe(false);
      // A claim left by a process that died lapses.
      expect(store.claimProposal(id, "second", new Date(Date.now() + CLAIM_LAPSE_MS + 1))).toBe(true);
      store.releaseProposal(id, "second");
      expect(store.claimProposal(id, "first")).toBe(true);
      expect(store.decideProposal(id, "confirmed")).toBe(true);
      expect(store.claimProposal(id, "first")).toBe(false);
      expect(store.claimProposal("nope", "first")).toBe(false);
    } finally {
      host.close();
    }
  });

  it("backs itself up with VACUUM INTO rather than a file copy", () => {
    const { host, store, dir } = throwaway();
    try {
      store.writeSetting("module.config", { listLimit: 20 });
      const copy = join(dir, "backup", "host.db");
      backupHostDb(host, copy);

      expect(readFileSync(copy).byteLength).toBeGreaterThan(0);
      const reopened = openHostDb(copy);
      try {
        expect(new HostStore(reopened).readSetting("module.config")).toEqual({ listLimit: 20 });
      } finally {
        reopened.close();
      }
    } finally {
      host.close();
    }
  });
});
