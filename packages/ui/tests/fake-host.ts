import { vi } from "vitest";

/**
 * A faked host for component tests: fetch is stubbed, each tool answers from
 * a handler, and each host route answers from a route handler. Every call is
 * recorded, so a test can say exactly which tool or route a screen called
 * and with what. Nothing here reaches a real host, a database or the
 * network. Every name, path and version is invented.
 */

export type Handler = (input: Record<string, unknown>) => unknown;

/** Returned from a tool handler to answer as the registry does when it refuses. */
export class ToolRefusal {
  constructor(
    readonly code: string,
    readonly message: string,
    readonly detail?: unknown,
  ) {}
}

export interface RouteAnswer {
  status?: number;
  body: unknown;
}

/** Keyed by method and path, for example "POST /host/logs/settings". */
export type RouteHandler = (body: unknown) => RouteAnswer;

export interface HostRequest {
  method: string;
  url: string;
  body: unknown;
}

export interface FakeHost {
  /** Every POST /rpc, in order. */
  calls: Array<{ tool: string; input: Record<string, unknown> }>;
  /** Every request that was not POST /rpc, in order. */
  requests: HostRequest[];
  callsTo(tool: string): Array<Record<string, unknown>>;
  requestsTo(method: string, url: string): HostRequest[];
}

export const INSTALLED = {
  pluginId: "seedling@seedling",
  marketplace: "seedling",
  version: "0.0.1",
  scope: "user",
  installPath: "/tmp/example/plugin",
};

export const LATEST = {
  version: "0.0.2",
  tag: "v0.0.2",
  url: "https://example.test/releases/v0.0.2",
  publishedAt: null,
};

export const COMMAND = "claude plugin marketplace update seedling && claude plugin update seedling@seedling";

export function updateStatus(enabled: boolean, updateAvailable = enabled) {
  return {
    enabled,
    installed: INSTALLED,
    latest: enabled ? LATEST : null,
    updateAvailable,
    checkedAt: enabled ? new Date().toISOString() : null,
    error: null,
    command: COMMAND,
  };
}

export const HEALTH = {
  ok: true,
  silo: "/tmp/example/data/seedling.db",
  hostDb: "/tmp/example/data/host.db",
  tools: 3,
  pid: 4242,
  fingerprint: "0123456789abcdef",
  version: "0.0.1",
};

export const LOG_FILE = "/tmp/example/data/host.log";

/**
 * The host routes as a working host answers them. The update switch, the
 * module config and the log settings each keep their state, so a save
 * followed by a read gives back what was saved.
 */
function defaultRoutes(options: FakeHostOptions): Record<string, RouteHandler> {
  let updatesEnabled = options.updatesEnabled ?? false;
  let config: Record<string, unknown> = { listLimit: 50 };
  let remote = { enabled: false, endpoint: "" };

  return {
    "GET /health": () => ({ body: HEALTH }),
    "GET /host/config": () => ({ body: { config } }),
    "POST /host/config": (body) => {
      config = { ...config, ...(body as Record<string, unknown>) };
      return { body: { config } };
    },
    "GET /host/updates": () => ({ body: updateStatus(updatesEnabled) }),
    "POST /host/updates/settings": (body) => {
      updatesEnabled = (body as { enabled: boolean }).enabled;
      return { body: updateStatus(updatesEnabled) };
    },
    "POST /host/updates/check": () => ({ body: updateStatus(updatesEnabled) }),
    "POST /host/updates/install": () => ({
      body: { ok: true, message: "Updated. Restart Claude Code to load the new version.", output: "", command: null },
    }),
    "GET /host/app": () => ({
      body: { supported: true, path: "/tmp/example/Applications/Seedling.app", version: null, available: "0.0.1", ...options.app },
    }),
    "POST /host/app/install": () => ({ body: { ok: true, message: "Seedling 0.0.1 is installed.", version: "0.0.1" } }),
    "GET /host/logs": () => ({ body: { file: LOG_FILE, remote } }),
    "POST /host/logs/settings": (body) => {
      remote = body as typeof remote;
      return { body: { file: LOG_FILE, remote } };
    },
  };
}

export interface FakeHostOptions {
  /** Added to, and winning over, the default host routes. */
  routes?: Record<string, RouteHandler>;
  /** Whether the update check starts switched on. */
  updatesEnabled?: boolean;
  /** Fields to lay over the default GET /host/app answer. */
  app?: Record<string, unknown>;
}

export function fakeHost(handlers: Record<string, Handler> = {}, options: FakeHostOptions = {}): FakeHost {
  const host: FakeHost = {
    calls: [],
    requests: [],
    callsTo: (tool) => host.calls.filter((call) => call.tool === tool).map((call) => call.input),
    requestsTo: (method, url) => host.requests.filter((request) => request.method === method && request.url === url),
  };
  const routes = { ...defaultRoutes(options), ...options.routes };

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const sent: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;

      // As the real host does: a post that is not JSON is refused before it is read.
      if (method === "POST" && new Headers(init?.headers).get("content-type") !== "application/json") {
        return json({ error: "Expected a JSON body" }, 415);
      }

      if (!(url === "/rpc" && method === "POST")) {
        host.requests.push({ method, url, body: sent });
        const route = routes[`${method} ${url}`];
        if (!route) return json({ error: `No fake for ${method} ${url}` }, 404);
        const answer = route(sent);
        return json(answer.body, answer.status ?? 200);
      }

      const body = sent as { tool: string; input?: Record<string, unknown> };
      const input = body.input ?? {};
      host.calls.push({ tool: body.tool, input });
      const handler = handlers[body.tool];
      if (!handler) {
        return json({ ok: false, tool: body.tool, error: { code: "unknown_tool", message: `No fake for ${body.tool}` } }, 404);
      }
      try {
        const result = await handler(input);
        if (result instanceof ToolRefusal) {
          return json({ ok: false, tool: body.tool, error: { code: result.code, message: result.message, detail: result.detail } }, 409);
        }
        return json({ ok: true, tool: body.tool, result });
      } catch (error) {
        return json({ ok: false, tool: body.tool, error: { code: "failed", message: String(error) } }, 500);
      }
    }),
  );
  return host;
}

/* --------------------------------------------------------------- data */

export function note(id: string, text: string, createdAt = "2026-03-04T09:30:00.000Z") {
  return { id, text, createdAt };
}

/**
 * The three sample tools over one array, behaving as the module does: add
 * puts the newest first, clear refuses without the owner's yes.
 */
export function sampleTools(initial: Array<ReturnType<typeof note>> = []): Record<string, Handler> {
  let notes = [...initial];
  let next = initial.length + 1;
  return {
    "sample.list": () => ({ notes, total: notes.length }),
    "sample.add": (input) => {
      const added = note(`n-${next}`, String(input["text"]), "2026-03-05T10:00:00.000Z");
      next += 1;
      notes = [added, ...notes];
      return { note: added };
    },
    "sample.clear": (input) => {
      if (input["confirmedByUser"] !== true) return new ToolRefusal("refused", "Clearing needs the owner's yes.");
      const removed = notes.length;
      notes = [];
      return { removed };
    },
  };
}
