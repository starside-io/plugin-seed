import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The dependency arrow points one way: the CLI sits on top of the module, the
 * mini-host and the kit, and is the only place the module meets the host.
 * This asserts the whole of what it is allowed to reach rather than listing
 * what is forbidden. It imports no UI and no server framework of its own.
 */

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(packageRoot, "src");
const testsRoot = join(packageRoot, "tests");

const WORKSPACE = ["@seedling/core", "@seedling/kit", "@seedling/mini-host"];
const TEST_PACKAGES = [...WORKSPACE, "@modelcontextprotocol/sdk", "vitest"];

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
        if (specifier.includes("packages/")) offenders.push(`${file.slice(root.length + 1)} imports ${specifier}`);
        continue;
      }
      if (specifier.startsWith("node:")) continue;
      if (allowed.some((name) => reaches(specifier, name))) continue;
      offenders.push(`${file.slice(root.length + 1)} imports ${specifier}`);
    }
  }
  return offenders;
}

describe("the CLI's imports", () => {
  it("finds the source files to check", () => {
    expect(sourceFiles(srcRoot).map((file) => file.slice(srcRoot.length + 1)).sort()).toEqual([
      "cli.ts",
      "hook.ts",
      "main.ts",
      "module.ts",
    ]);
  });

  it("reaches nothing from src but its own files, node and the three workspace packages", () => {
    expect(offendersIn(srcRoot, WORKSPACE)).toEqual([]);
  });

  it("lets tests add the MCP client and vitest, and nothing else", () => {
    expect(offendersIn(testsRoot, TEST_PACKAGES)).toEqual([]);
  });

  it("declares the workspace packages as dependencies, so a deploy copies them, and nothing else at run time", () => {
    const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
      name: string;
      bin: Record<string, string>;
      scripts: Record<string, string>;
      dependencies?: Record<string, string>;
    };
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([...WORKSPACE].sort());
    expect(Object.values(manifest.dependencies ?? {}).every((version) => version === "workspace:*")).toBe(true);
    expect(manifest.bin).toEqual({ [manifest.name]: "./dist/cli.js" });
    expect(manifest.scripts["start"]).toBe("tsx src/cli.ts");
  });

  it("starts the entry file with a shebang, which the build keeps", () => {
    expect(readFileSync(join(srcRoot, "cli.ts"), "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
  });
});
