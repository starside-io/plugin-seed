import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The UI imports no workspace package and no database. It talks to the host
 * over HTTP and nothing else, so it may not reach the module, its storage, a
 * database driver or the host's own code. As in the other packages'
 * boundaries tests, this lists what the UI may reach rather than what it may
 * not.
 */

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

const ALLOWED_PACKAGES = [
  "react",
  "react-dom",
  "radix-ui",
  "lucide-react",
  "class-variance-authority",
  "clsx",
  "tailwind-merge",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.isFile() && /\.(ts|tsx|css)$/.test(entry.name) ? [full] : [];
  });
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");
}

function specifiersOf(source: string): string[] {
  const code = stripComments(source);
  const found: string[] = [];
  const patterns = [
    /(?:^|\n)\s*(?:import|export)[\s\S]*?from\s+"([^"]+)"/g,
    /(?:^|\n)\s*import\s+"([^"]+)"/g,
    /\bimport\(\s*"([^"]+)"\s*\)/g,
    /\brequire\(\s*"([^"]+)"\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      if (match[1]) found.push(match[1]);
    }
  }
  return found;
}

const reaches = (specifier: string, name: string) => specifier === name || specifier.startsWith(`${name}/`);

describe("the UI's imports", () => {
  const files = sourceFiles(srcRoot).filter((file) => !file.endsWith(".css"));

  it("finds the source files to check", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it("reaches nothing but its own files and its UI libraries", () => {
    const offenders: string[] = [];
    for (const file of files) {
      for (const specifier of specifiersOf(readFileSync(file, "utf8"))) {
        if (specifier.startsWith("@/") || specifier.startsWith("./") || specifier.startsWith("../")) {
          if (specifier.includes("packages/") || specifier.includes("apps/") || specifier.includes("/core/") || specifier.includes("/kit/") || specifier.includes("mini-host")) {
            offenders.push(`${file.slice(srcRoot.length + 1)} imports ${specifier}`);
          }
          continue;
        }
        if (ALLOWED_PACKAGES.some((name) => reaches(specifier, name))) continue;
        offenders.push(`${file.slice(srcRoot.length + 1)} imports ${specifier}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("names no database, no core storage and no host anywhere in its source", () => {
    const banned = [
      "@seedling/kit",
      "@seedling/core",
      "@seedling/mini-host",
      "@seedling/desktop",
      "seedling",
      "@prisma/client",
      "prisma",
      "better-sqlite3",
      "node:sqlite",
      "sqlite3",
      "hono",
      "@hono/node-server",
      "node:fs",
    ];
    const offenders: string[] = [];
    for (const file of files) {
      const code = stripComments(readFileSync(file, "utf8"));
      for (const specifier of specifiersOf(code)) {
        if (banned.some((name) => reaches(specifier, name))) offenders.push(`${file.slice(srcRoot.length + 1)} imports ${specifier}`);
      }
      // No SQL is built here either.
      if (/\b(SELECT|INSERT INTO|DELETE FROM|UPDATE\s+"?\w+"?\s+SET)\b/.test(code)) {
        offenders.push(`${file.slice(srcRoot.length + 1)} holds SQL`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("imports no workspace package, by scope", () => {
    const offenders: string[] = [];
    for (const file of files) {
      for (const specifier of specifiersOf(readFileSync(file, "utf8"))) {
        if (specifier.startsWith("@seedling/")) offenders.push(`${file.slice(srcRoot.length + 1)} imports ${specifier}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("declares no workspace dependency", () => {
    const manifest = JSON.parse(readFileSync(join(srcRoot, "..", "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const all = { ...manifest.dependencies, ...manifest.devDependencies };
    const offenders = Object.entries(all).filter(([name, version]) => name.startsWith("@seedling/") || version.startsWith("workspace:"));
    expect(offenders).toEqual([]);
    // Exact pinned versions, no ranges.
    expect(Object.entries(all).filter(([, version]) => !/^\d+\.\d+\.\d+$/.test(version))).toEqual([]);
  });

  it("reaches the host only through /rpc, /health and the host's config, update, app and log routes", () => {
    const paths = new Set<string>();
    for (const file of files) {
      for (const match of readFileSync(file, "utf8").matchAll(/`\$\{BASE\}(\/[a-z]+)/g)) paths.add(match[1] as string);
    }
    // The /host routes go through hostGet and hostPost, which take a typed /host/ path.
    expect([...paths].sort()).toEqual(["/health", "/rpc"]);
    // Nothing but client.ts calls fetch, so no screen has a way round it.
    const fetchers = files.filter((file) => /\bfetch\(/.test(stripComments(readFileSync(file, "utf8"))));
    expect(fetchers.map((file) => file.slice(srcRoot.length + 1))).toEqual(["client.ts"]);
    // Code only, comments stripped: the /host routes client.ts actually calls.
    const client = stripComments(readFileSync(join(srcRoot, "client.ts"), "utf8"));
    expect([...new Set(client.match(/\/host\/[a-z]+/g))].sort()).toEqual(["/host/app", "/host/config", "/host/logs", "/host/updates"]);
  });
});

describe("the UI's components", () => {
  it("ships no badge, chip or pill for status", () => {
    const names = sourceFiles(srcRoot).map((file) => file.slice(srcRoot.length + 1));
    expect(names.filter((name) => /badge|pill|tag-chip|sentiment-chip/.test(name))).toEqual([]);
  });
});

describe("the UI's copy", () => {
  it("carries no em-dash or en-dash anywhere", () => {
    const offenders = sourceFiles(srcRoot).filter((file) => /[\u2013\u2014]/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
