import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";

import { ToolError } from "@seedling/kit";

import { startMiniHost } from "../../src/host.js";
import { testModule } from "../harness.js";

/**
 * One writer in its own process, over the files SEEDLING_DB_PATH and
 * SEEDLING_HOST_DB_PATH name: what one more MCP server (one more assistant
 * session) looks like to the two files. It opens them the way `seedling mcp`
 * does, says it is ready, waits for "go" on stdin so every writer starts at
 * once, runs the plan in SEEDLING_TEST_PLAN, prints one JSON line with every
 * outcome, and exits.
 *
 * Every lane runs two calls at a time inside the process as well, because an
 * MCP client may send parallel tool calls to one server.
 */

interface Plan {
  worker: number;
  add?: { count: number };
  claim?: { proposalIds: string[] };
  append?: { key: string; count: number };
}

interface Outcome {
  op: string;
  ok: boolean;
  /** The id the op produced or acted on. */
  ref?: string;
  code?: string;
  message?: string;
}

const plan = JSON.parse(process.env["SEEDLING_TEST_PLAN"] ?? "{}") as Plan;
const host = await startMiniHost({ module: testModule, source: "mcp" });
const session = { id: `worker-${plan.worker}`, folder: null, agent: null };

async function attempt(op: string, run: () => Promise<string | undefined>): Promise<Outcome> {
  try {
    const ref = await run();
    return { op, ok: true, ...(ref ? { ref } : {}) };
  } catch (error) {
    const code = error instanceof ToolError ? error.code : "failed";
    const message = error instanceof Error ? error.message : String(error);
    return { op, ok: false, code, message };
  }
}

/** Runs the jobs two at a time. */
async function lanes<T>(jobs: Array<() => Promise<T>>): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  const lane = async () => {
    while (next < jobs.length) {
      const index = next;
      next += 1;
      out[index] = await (jobs[index] as () => Promise<T>)();
    }
  };
  await Promise.all([lane(), lane()]);
  return out;
}

const words = () => Array.from({ length: 4 }, () => randomBytes(4).toString("hex")).join(" ");

async function runPlan(): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];

  if (plan.add) {
    outcomes.push(
      ...(await lanes(
        Array.from({ length: plan.add.count }, (_, index) => () =>
          attempt("add", async () => {
            const result = (await host.api.invoke(
              "sample.add",
              { text: `Jane Doe logged worker ${plan.worker} entry ${index}: ${words()}` },
              { session },
            )) as { note: { id: string } };
            return result.note.id;
          }),
        ),
      )),
    );
  }

  if (plan.claim) {
    outcomes.push(
      ...(await lanes(
        plan.claim.proposalIds.map((id) => () =>
          attempt("claim", async () => {
            // What a decide tool does: claim the proposal, and only the
            // holder of the claim marks it. The loser reports a conflict.
            if (!(await host.ports.review.claim?.(id))) throw new ToolError("conflict", "Another process holds it.");
            if (!(await host.ports.review.decide(id, "confirmed"))) throw new ToolError("conflict", "Already decided.");
            return id;
          }),
        ),
      )),
    );
  }

  if (plan.append) {
    const { key, count } = plan.append;
    outcomes.push(
      ...(await lanes(
        Array.from({ length: count }, (_, index) => () =>
          attempt("append", async () => {
            const entry = `worker-${plan.worker}-${index}`;
            host.store.updateValues([key], (current) => ({
              [key]: [...((current[key] as string[] | undefined) ?? []), entry],
            }));
            return entry;
          }),
        ),
      )),
    );
  }

  return outcomes;
}

process.stdout.write(`${JSON.stringify({ ready: true, pid: process.pid })}\n`);
const input = createInterface({ input: process.stdin });
input.once("line", () => {
  void runPlan()
    .then(async (outcomes) => {
      await host.close();
      process.stdout.write(`${JSON.stringify({ worker: plan.worker, outcomes })}\n`, () => process.exit(0));
    })
    .catch(async (error: unknown) => {
      await host.close().catch(() => undefined);
      process.stdout.write(`${JSON.stringify({ worker: plan.worker, crashed: String(error) })}\n`, () => process.exit(1));
    });
});
