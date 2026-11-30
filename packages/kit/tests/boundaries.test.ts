import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The dependency arrow points one way, and the kit is at its tail: it imports
 * no workspace package at all.
 *
 * Rather than list what is forbidden and wait for something new to slip
 * through, this asserts the whole of what the kit is allowed to reach: its own
 * files, the Node standard library, zod and zod-to-json-schema.
 */

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

const ALLOWED_PACKAGES = new Set(["zod", "zod-to-json-schema"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.isFile() && entry.name.endsWith(".ts") ? [full] : [];
  });
}

/**
 * Comments go first. A prose comment that happens to contain the word "from"
 * and a quoted phrase otherwise reads as an import.
 */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");
}

/** Every module specifier in a file: static imports, re-exports, dynamic. */
function specifiersOf(source: string): string[] {
  const code = stripComments(source);
  const found: string[] = [];
  const patterns = [
    /(?:^|\n)\s*(?:import|export)[\s\S]*?from\s+"([^"]+)"/g,
    /(?:^|\n)\s*import\s+"([^"]+)"/g,
    /\bimport\(\s*"([^"]+)"\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      if (match[1]) found.push(match[1]);
    }
  }
  return found;
}

describe("the kit's imports", () => {
  const files = sourceFiles(srcRoot);

  it("finds the source files to check", () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
  });

  it("reaches nothing but its own files, node, zod and zod-to-json-schema", () => {
    const offenders: string[] = [];

    for (const file of files) {
      for (const specifier of specifiersOf(readFileSync(file, "utf8"))) {
        if (specifier.startsWith("./")) continue;
        if (specifier.startsWith("node:")) continue;
        if (ALLOWED_PACKAGES.has(specifier)) continue;
        offenders.push(`${file.slice(srcRoot.length + 1)} imports ${specifier}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("declares no workspace dependency in its package.json", () => {
    const manifest = JSON.parse(readFileSync(join(srcRoot, "..", "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const all = { ...manifest.dependencies, ...manifest.devDependencies };
    const workspace = Object.entries(all).filter(
      ([name, version]) => name.startsWith("@seedling/") || version.startsWith("workspace:"),
    );
    expect(workspace).toEqual([]);
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([...ALLOWED_PACKAGES].sort());
  });
});
