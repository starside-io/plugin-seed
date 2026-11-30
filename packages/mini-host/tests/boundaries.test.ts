import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The dependency arrow points one way: the mini-host imports the kit and no
 * module at all. The module is handed to it by whoever starts it. This
 * asserts the whole of what the host is allowed to reach rather than listing
 * what is forbidden. Tests may import the module to have something to host;
 * src may not.
 */

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(packageRoot, "src");
const testsRoot = join(packageRoot, "tests");

const SRC_PACKAGES = [
  "@seedling/kit",
  "@hono/node-server",
  "@modelcontextprotocol/sdk",
  "hono",
  "zod",
  "zod-to-json-schema",
];

const TEST_PACKAGES = [...SRC_PACKAGES, "@seedling/core", "vitest"];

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

const reaches = (specifier: string, name: string) => specifier === name || specifier.startsWith(`${name}/`);

function offendersIn(root: string, allowed: readonly string[]): string[] {
  const offenders: string[] = [];
  for (const file of sourceFiles(root)) {
    for (const specifier of specifiersOf(readFileSync(file, "utf8"))) {
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        // Its own files only: never a path into another package's source.
        if (specifier.includes("packages/") || /\/(kit|core|ui)\//.test(specifier)) {
          offenders.push(`${file.slice(root.length + 1)} imports ${specifier}`);
        }
        continue;
      }
      if (specifier.startsWith("node:")) continue;
      if (allowed.some((name) => reaches(specifier, name))) continue;
      offenders.push(`${file.slice(root.length + 1)} imports ${specifier}`);
    }
  }
  return offenders;
}

describe("the mini-host's imports", () => {
  it("finds the source files to check", () => {
    expect(sourceFiles(srcRoot).length).toBeGreaterThan(10);
  });

  it("reaches nothing from src but its own files, node, the kit and its transports", () => {
    expect(offendersIn(srcRoot, SRC_PACKAGES)).toEqual([]);
  });

  it("names no module in src: not as an import, not as a tool name", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(srcRoot)) {
      const code = stripComments(readFileSync(file, "utf8"));
      if (code.includes("@seedling/core") || /["'`]sample[._]/.test(code)) {
        offenders.push(file.slice(srcRoot.length + 1));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("lets tests reach the module too, and nothing else", () => {
    expect(offendersIn(testsRoot, TEST_PACKAGES)).toEqual([]);
  });

  it("depends on the kit at run time and on the module for tests only", () => {
    const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const workspace = (deps: Record<string, string> | undefined) =>
      Object.keys(deps ?? {}).filter((name) => name.startsWith("@seedling/"));
    expect(workspace(manifest.dependencies)).toEqual(["@seedling/kit"]);
    expect(workspace(manifest.devDependencies)).toEqual(["@seedling/core"]);
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([...SRC_PACKAGES].sort());
  });
});
