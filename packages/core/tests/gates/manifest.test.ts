import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import type { ToolKind } from "@seedling/kit";

import { MODULE_EVENTS, MODULE_ID, registry } from "../../src/index.js";

/**
 * Gate: the manifest matches the registry. module.json describes this module
 * to a host. It is written by hand and read by something else, so the things
 * it has to keep agreeing on with the code get a test: the id, the tool
 * names under the right kind, the events, the tables and the version.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

const manifest = readJson(join(repoRoot, "module.json")) as {
  id: string;
  namespacedId: string;
  version: string;
  ports: { required: string[]; optional: string[] };
  silo: { tables: string[] };
  tools: { read: string[]; write: string[]; needsOk: string[] };
  events: { emits: string[]; listens: string[] };
  config: string;
};

const namesOf = (kind: ToolKind) =>
  registry.tools
    .filter((tool) => tool.kind === kind)
    .map((tool) => tool.name)
    .sort();

describe("module.json", () => {
  it("has the module's id, and its namespaced id ends with it", () => {
    expect(manifest.id).toBe(MODULE_ID);
    expect(manifest.namespacedId.endsWith(`.${MODULE_ID}`)).toBe(true);
  });

  it("lists every tool in the registry, and no other", () => {
    const listed = [...manifest.tools.read, ...manifest.tools.write, ...manifest.tools.needsOk];
    expect(listed.sort()).toEqual(registry.names().sort());
  });

  it("files every tool under the kind the registry gives it", () => {
    expect([...manifest.tools.read].sort()).toEqual(namesOf("read"));
    expect([...manifest.tools.write].sort()).toEqual(namesOf("write"));
    expect([...manifest.tools.needsOk].sort()).toEqual(namesOf("needs-ok"));
  });

  it("namespaces every tool with the module id", () => {
    for (const name of registry.names()) expect(name.startsWith(`${MODULE_ID}.`), name).toBe(true);
  });

  it("names the events the module emits", () => {
    expect(manifest.events.emits).toEqual([...MODULE_EVENTS]);
    for (const name of MODULE_EVENTS) expect(name.startsWith(`${MODULE_ID}.`), name).toBe(true);
  });

  it("names the ports the kit defines", () => {
    expect(manifest.ports.required).toEqual(["storage", "review", "bus", "audit", "settings", "refs"]);
    expect(manifest.ports.optional).toEqual(["models", "connectors", "privacy"]);
  });

  it("carries the package's version and points at a config schema that exists", () => {
    const pkg = readJson(join(repoRoot, "packages", "core", "package.json")) as { version: string };
    expect(manifest.version).toBe(pkg.version);
    expect(readJson(join(repoRoot, manifest.config))["type"]).toBe("object");
  });

  it("lists the tables the migrations create", () => {
    expect(manifest.silo.tables).toEqual(["note"]);
  });
});
