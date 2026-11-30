import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { startMiniHost } from "../src/host.js";
import { firstLine, PACKAGE_ROOT, spawnTs, stopChildren } from "./fixtures/children.js";
import { envFor, filesIn, noteCount, testModule, throwawayDir } from "./harness.js";

/**
 * Several writers on one pair of files. `seedling serve` takes host.lock;
 * `seedling mcp` takes no lock, so every assistant session runs its own MCP
 * process over the same two files, beside a `serve` when one is up. This
 * proves that holds: real processes, all writing at once. Notes go into the
 * silo through the registry, the same proposals are claimed by every
 * process, and one host.db value is appended to by all of them. Every name
 * is invented.
 */

const ROUNDS = 2;
const WORKERS = 5;
const ADDS = 30;
const APPENDS = 15;
const PROPOSALS = 6;
const KEY = "test.seen";

interface Outcome {
  op: string;
  ok: boolean;
  ref?: string;
  code?: string;
  message?: string;
}

/** What a busy file looks like when it leaks out as a failure. */
const BUSY = /SQLITE_BUSY|database is locked|busy|timed out/i;

afterEach(async () => {
  await stopChildren();
});

function finalLine(child: ChildProcess): Promise<{ worker: number; outcomes?: Outcome[]; crashed?: string }> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    let errors = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      errors += chunk.toString();
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
    });
    child.once("exit", () => {
      const lines = buffer.trim().split("\n");
      const last = lines[lines.length - 1];
      try {
        resolve(JSON.parse(last ?? "") as { worker: number; outcomes?: Outcome[] });
      } catch {
        reject(new Error(`A writer exited without a result: ${errors}`));
      }
    });
  });
}

async function runOnce(dir: string) {
  const files = filesIn(dir);

  // The parent sets the queue up, then steps aside: the writers are the only
  // ones on the files while they run.
  const setup = await startMiniHost({ module: testModule, ...files, env: envFor(dir) });
  const proposals: string[] = [];
  for (let index = 0; index < PROPOSALS; index += 1) {
    const { id } = await setup.ports.review.propose({
      tool: "sample.add",
      payload: { text: `Sam Rivera's garden plan number ${index}.` },
    });
    proposals.push(id);
  }
  await setup.close();

  const children = Array.from({ length: WORKERS }, (_, worker) => {
    const plan = {
      worker,
      add: { count: ADDS },
      claim: { proposalIds: proposals },
      append: { key: KEY, count: APPENDS },
    };
    return spawnTs(join(PACKAGE_ROOT, "tests/fixtures/writer-child.ts"), {
      ...envFor(dir),
      SEEDLING_TEST_PLAN: JSON.stringify(plan),
    });
  });
  await Promise.all(children.map((child) => firstLine(child)));
  const results = children.map((child) => finalLine(child));
  for (const child of children) child.stdin?.write("go\n");
  const done = await Promise.all(results);

  const host = await startMiniHost({ module: testModule, ...files, env: envFor(dir) });
  return { done, host, proposals };
}

describe("several MCP processes writing the same two files", () => {
  it("loses no write, decides each proposal once, and surfaces no busy file", async () => {
    // More than one round on fresh files: an interleaving that loses a write
    // shows up in one round and not the next.
    for (let round = 0; round < ROUNDS; round += 1) await checkRound(throwawayDir());
  }, 300_000);
});

async function checkRound(dir: string): Promise<void> {
  const { done, host, proposals } = await runOnce(dir);
  try {
    for (const result of done) expect(result.crashed, `worker ${result.worker} crashed`).toBeUndefined();
    const outcomes = done.flatMap((result) => result.outcomes ?? []);
    const failures = outcomes.filter((outcome) => !outcome.ok);

    // No busy file reaches a caller as a failure.
    const busy = failures.filter((outcome) => BUSY.test(outcome.message ?? ""));
    expect(busy, JSON.stringify(busy.slice(0, 3))).toEqual([]);

    // Every add landed, each under its own id.
    const adds = outcomes.filter((outcome) => outcome.op === "add");
    expect(adds).toHaveLength(WORKERS * ADDS);
    expect(adds.filter((outcome) => !outcome.ok)).toEqual([]);
    expect(new Set(adds.map((outcome) => outcome.ref)).size).toBe(WORKERS * ADDS);
    expect(noteCount(host)).toBe(WORKERS * ADDS);

    // Each proposal was claimed and decided by exactly one process.
    const claims = outcomes.filter((outcome) => outcome.op === "claim");
    for (const id of proposals) {
      expect(claims.filter((outcome) => outcome.ok && outcome.ref === id), `proposal ${id}`).toHaveLength(1);
    }
    expect(claims.filter((outcome) => !outcome.ok && outcome.code !== "conflict")).toEqual([]);
    expect(host.store.listProposals("pending")).toEqual([]);
    expect(host.store.listProposals("confirmed")).toHaveLength(PROPOSALS);

    // A value every process appended to kept every entry.
    const appends = outcomes.filter((outcome) => outcome.op === "append");
    expect(appends.filter((outcome) => !outcome.ok)).toEqual([]);
    const seen = host.store.readValue(KEY) as string[];
    expect(seen).toHaveLength(WORKERS * APPENDS);
    expect(new Set(seen).size).toBe(WORKERS * APPENDS);

    // The audit log holds one line per call, and the feed one event per note.
    const audit = host.store.listAudit(100_000);
    expect(audit.filter((row) => row.tool === "sample.add")).toHaveLength(WORKERS * ADDS);
    expect(host.store.listEvents(100_000).filter((event) => event.name === "sample.note.added")).toHaveLength(
      WORKERS * ADDS,
    );
  } finally {
    await host.close();
  }
}
