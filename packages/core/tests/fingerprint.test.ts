import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { createRegistry } from "@seedling/kit";

import { registry, surfaceFingerprint } from "../src/index.js";

describe("surfaceFingerprint", () => {
  it("is sixteen hex characters and stable across calls", () => {
    const first = surfaceFingerprint();
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect(surfaceFingerprint()).toBe(first);
    expect(surfaceFingerprint(registry)).toBe(first);
  });

  it("changes when a tool leaves the surface", () => {
    const smaller = createRegistry(registry.tools.filter((tool) => tool.name !== "sample.clear"));
    expect(surfaceFingerprint(smaller)).not.toBe(surfaceFingerprint());
  });

  it("changes when a migration is added", () => {
    const dir = mkdtempSync(join(tmpdir(), "seedling-test-"));
    writeFileSync(join(dir, "0001_other.sql"), `CREATE TABLE "other" ("id" TEXT PRIMARY KEY);`);
    expect(surfaceFingerprint(registry, dir)).not.toBe(surfaceFingerprint());
  });
});
