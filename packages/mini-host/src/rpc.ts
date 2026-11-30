import { Hono } from "hono";

import { ToolError } from "@seedling/kit";

import type { MiniHost } from "./host.js";

/**
 * POST /rpc, the one way in.
 *
 * The UI gets no privileged path: it calls the same registry the stdio MCP
 * server calls, with the same validation and the same audit line. There is no
 * route that reaches the silo directly, which is what keeps the contract
 * honest rather than merely stated.
 */

export interface RpcRequest {
  tool: string;
  input?: unknown;
}

export type RpcResponse =
  | { ok: true; tool: string; result: unknown }
  | { ok: false; tool: string; error: { code: string; message: string; detail?: unknown } };

const STATUS: Record<string, number> = {
  unknown_tool: 404,
  invalid_input: 400,
  not_found: 404,
  refused: 409,
  conflict: 409,
  unavailable: 503,
  not_implemented: 501,
};

/** The HTTP status a tool error code answers with. Anything unexpected is a 500. */
export function statusOf(code: string): number {
  return STATUS[code] ?? 500;
}

/**
 * A refusal a tool raised. The class check comes first; the shape check
 * covers a module that bundled a kit of its own.
 */
export function asToolError(error: unknown): { code: string; message: string; detail?: unknown } | null {
  if (error instanceof ToolError) return error;
  if (error instanceof Error && error.name === "ToolError") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      const detail = (error as { detail?: unknown }).detail;
      return { code, message: error.message, ...(detail === undefined ? {} : { detail }) };
    }
  }
  return null;
}

export function rpcRoutes(host: MiniHost): Hono {
  const app = new Hono();

  /** What this module can do, for a client building a palette or a menu. */
  app.get("/tools", (context) => context.json({ tools: host.api.describe() }));

  app.post("/", async (context) => {
    let body: RpcRequest;
    try {
      body = (await context.req.json()) as RpcRequest;
    } catch {
      return context.json(
        {
          ok: false,
          tool: "",
          error: { code: "invalid_input", message: "Expected a JSON body" },
        } satisfies RpcResponse,
        400,
      );
    }

    const tool = typeof body?.tool === "string" ? body.tool : "";
    if (!tool) {
      return context.json(
        {
          ok: false,
          tool,
          error: { code: "invalid_input", message: 'Expected { "tool": "<name>", "input": { ... } }' },
        } satisfies RpcResponse,
        400,
      );
    }

    try {
      const result = await host.api.invoke(tool, body.input ?? {});
      return context.json({ ok: true, tool, result } satisfies RpcResponse);
    } catch (error) {
      const refusal = asToolError(error);
      if (refusal) {
        return context.json(
          {
            ok: false,
            tool,
            error: {
              code: refusal.code,
              message: refusal.message,
              ...(refusal.detail === undefined ? {} : { detail: refusal.detail }),
            },
          } satisfies RpcResponse,
          statusOf(refusal.code) as 400,
        );
      }

      // An unexpected failure is not reshaped into a refusal: the caller
      // should be able to tell "you asked for something I will not do" from
      // "something here is broken". The registry has already logged it.
      const message = error instanceof Error ? error.message : String(error);
      return context.json(
        { ok: false, tool, error: { code: "failed", message } } satisfies RpcResponse,
        500,
      );
    }
  });

  return app;
}
