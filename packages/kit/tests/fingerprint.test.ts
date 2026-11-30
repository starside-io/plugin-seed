import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createRegistry, defineTool, surfaceFingerprint, type ToolKind } from "../src/index.js";

const tool = (name: string, kind: ToolKind, input: z.ZodTypeAny) =>
  defineTool({
    name,
    title: name,
    kind,
    summary: "A test tool.",
    input,
    handler: async () => ({}),
  });

const list = tool("probe.list", "read", z.object({ limit: z.number().optional() }));
const add = tool("probe.add", "write", z.object({ text: z.string() }));
const migrations = [{ name: "0001_init", checksum: "aa11" }];

describe("surfaceFingerprint", () => {
  it("is sixteen hex characters and stable across calls", () => {
    const first = surfaceFingerprint(createRegistry([list, add]), migrations);
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect(surfaceFingerprint(createRegistry([list, add]), migrations)).toBe(first);
  });

  it("does not depend on the order the tools were registered in", () => {
    expect(surfaceFingerprint(createRegistry([add, list]), migrations)).toBe(
      surfaceFingerprint(createRegistry([list, add]), migrations),
    );
  });

  it("changes with a tool's name, kind or schema", () => {
    const base = surfaceFingerprint(createRegistry([list, add]), migrations);
    expect(surfaceFingerprint(createRegistry([list]), migrations)).not.toBe(base);
    expect(
      surfaceFingerprint(
        createRegistry([list, tool("probe.add", "needs-ok", z.object({ text: z.string() }))]),
        migrations,
      ),
    ).not.toBe(base);
    expect(
      surfaceFingerprint(
        createRegistry([list, tool("probe.add", "write", z.object({ text: z.string(), tag: z.string() }))]),
        migrations,
      ),
    ).not.toBe(base);
  });

  it("changes with a migration's name or checksum", () => {
    const reg = createRegistry([list, add]);
    const base = surfaceFingerprint(reg, migrations);
    expect(surfaceFingerprint(reg, [{ name: "0001_init", checksum: "bb22" }])).not.toBe(base);
    expect(surfaceFingerprint(reg, [...migrations, { name: "0002_more", checksum: "cc33" }])).not.toBe(base);
    expect(surfaceFingerprint(reg, [])).not.toBe(base);
  });

  it("ignores a default that is an instant computed at call time", () => {
    const at = (instant: string) =>
      createRegistry([tool("probe.since", "read", z.object({ since: z.string().default(instant) }))]);
    expect(surfaceFingerprint(at("2026-12-01T08:00:00.000Z"), migrations)).toBe(
      surfaceFingerprint(at("2026-12-02T09:30:00.000Z"), migrations),
    );
  });

  it("keeps an ordinary default in the hash", () => {
    const withDefault = (limit: number) =>
      createRegistry([tool("probe.list", "read", z.object({ limit: z.number().default(limit) }))]);
    expect(surfaceFingerprint(withDefault(10), migrations)).not.toBe(
      surfaceFingerprint(withDefault(20), migrations),
    );
  });
});
