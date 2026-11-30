import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

import { resolveHostDbPath } from "./host-db.js";
import { startMiniHost, type MiniHost, type MiniHostOptions } from "./host.js";
import {
  acquireHostLock,
  describeThisProcess,
  hostLockPath,
  releaseHostLock,
  updateHostLock,
} from "./host-lock.js";
import { desktopAppStatus, installDesktopApp, type AppInstallSeams } from "./desktop-app.js";
import { ownerGuard } from "./guard.js";
import { LOGS_SETTING, httpEndpoint, remoteLogSettings } from "./logging.js";
import { asToolError, rpcRoutes } from "./rpc.js";
import {
  UPDATES_SETTING,
  checkForUpdates,
  installUpdate,
  type CommandRunner,
  type UpdateOptions,
} from "./updates.js";
import { HOST_VERSION } from "./version.js";

/**
 * The HTTP surface: /rpc for the module, and /host for the things that belong
 * to the host rather than to the module: the review queue, the audit log, the
 * event feed, the config, the logs, the opt-in update check and the desktop
 * app install. The built UI is served from disk when there is one, and every
 * other path falls back to its index.html so a deep link opens the right
 * screen. With no build, `/` answers one plain line saying so.
 *
 * Every request passes the owner guard first (guard.ts): loopback names only,
 * and no write from a page on another origin.
 */

export const DEFAULT_PORT = 4339;
export const PORT_ENV = "SEEDLING_PORT";

/**
 * Loopback only, and not configurable. There is no auth in a single user app,
 * so an interface it listens on is an interface the silo is readable from.
 */
export const HOSTNAME = "127.0.0.1";

export const NO_UI_TEXT =
  "Seedling is running. The UI is not built: run pnpm build, or point SEEDLING_UI_DIR at a built packages/ui/dist. POST /rpc and the MCP server (seedling mcp) work either way.\n";

/** Where the built UI is, when no option says. */
export const UI_DIR_ENV = "SEEDLING_UI_DIR";

export interface AppOptions {
  /** The built UI. Omitted, or missing on disk, serves NO_UI_TEXT on `/` instead. */
  uiDir?: string;
  /** Seams for the update check and the app install, so a test reaches neither GitHub nor the claude CLI. */
  updates?: UpdateOptions & {
    run?: CommandRunner;
    claudePath?: string | null;
    app?: Omit<AppInstallSeams, "fetch">;
  };
}

const EXPECTED_JSON = "Expected a JSON request with content-type application/json.";

/**
 * The host's own writes take JSON only, as /rpc does in the guard: a browser
 * cannot send a cross-origin JSON post without a preflight, which this host
 * never answers. The guard has already refused a write from another origin;
 * this is the second lock on routes that run a command, download, or turn a
 * network request on.
 */
function isJson(contentType: string | undefined): boolean {
  return (contentType ?? "").toLowerCase().startsWith("application/json");
}

export function createApp(host: MiniHost, options: AppOptions = {}): Hono {
  const app = new Hono();

  app.use("*", ownerGuard());

  // Anything a route did not catch. The line in host.log has the stack
  // frames and nothing of the request.
  app.onError((error, context) => {
    host.logger.error("http.failed", { error });
    return context.json(
      { ok: false, error: { code: "failed", message: "The host failed to answer. See host.log." } },
      500,
    );
  });

  // pid and fingerprint let a client tell this process apart from another
  // host, and this code apart from older code.
  app.get("/health", (context) =>
    context.json({
      ok: true,
      silo: host.siloPath,
      hostDb: host.hostPath,
      tools: host.api.describe().length,
      pid: process.pid,
      fingerprint: host.fingerprint,
      version: HOST_VERSION,
    }),
  );

  app.route("/rpc", rpcRoutes(host));

  const hostRoutes = new Hono();

  hostRoutes.get("/review", (context) => {
    const state = context.req.query("state") ?? "pending";
    const allowed = ["pending", "confirmed", "discarded", "all"] as const;
    const chosen = (allowed as readonly string[]).includes(state)
      ? (state as (typeof allowed)[number])
      : "pending";
    return context.json({ proposals: host.store.listProposals(chosen) });
  });

  /**
   * The owner's decision. A UI clicking Confirm is the owner saying yes,
   * which is what confirmedByUser means.
   *
   * With a decide tool, the decision goes through it, the same tool an
   * assistant would call: the tool runs the write and marks the row, or
   * refuses and leaves it pending. Without one, the row is marked in host.db
   * and nothing runs.
   */
  hostRoutes.post("/review/:id/:decision", async (context) => {
    const id = context.req.param("id");
    const decision = context.req.param("decision");
    if (decision !== "confirm" && decision !== "reject") {
      return context.json({ ok: false, error: "Expected confirm or reject" }, 400);
    }

    if (host.decideTool === null) {
      const state = decision === "confirm" ? "confirmed" : "discarded";
      if (host.store.getProposal(id) === null) {
        return context.json({ ok: false, error: { code: "not_found", message: "No proposal by that id." } }, 404);
      }
      if (!host.store.decideProposal(id, state)) {
        return context.json(
          { ok: false, error: { code: "conflict", message: "That proposal was already decided." } },
          409,
        );
      }
      return context.json({ ok: true, id, state });
    }

    try {
      const result = (await host.api.invoke(host.decideTool, {
        proposalId: id,
        decision,
        confirmedByUser: true,
      })) as Record<string, unknown> | null;

      return context.json({ ok: true, ...(result ?? {}) });
    } catch (error) {
      const refusal = asToolError(error);
      if (refusal) {
        const status = refusal.code === "not_found" ? 404 : 409;
        return context.json(
          { ok: false, error: { code: refusal.code, message: refusal.message, detail: refusal.detail } },
          status,
        );
      }
      return context.json(
        { ok: false, error: { code: "failed", message: error instanceof Error ? error.message : String(error) } },
        500,
      );
    }
  });

  hostRoutes.get("/audit", (context) =>
    context.json({ entries: host.store.listAudit(limitOf(context.req.query("limit"))) }),
  );

  hostRoutes.get("/events", (context) =>
    context.json({ events: host.store.listEvents(limitOf(context.req.query("limit"))) }),
  );

  hostRoutes.get("/config", (context) => context.json({ config: host.config() }));

  /** A config change goes through the settings port, which is where the module's validator is asked. */
  hostRoutes.post("/config", async (context) => {
    let patch: unknown;
    try {
      patch = await context.req.json();
    } catch {
      return context.json({ error: "Expected a JSON body" }, 400);
    }

    try {
      const config = await host.ports.settings.set(patch as Record<string, unknown>);
      return context.json({ config });
    } catch (error) {
      return context.json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  /**
   * The log: where the local file is, and the remote sink. The file is always
   * written. The remote sink is off until the owner turns it on with an
   * endpoint, and then every line the file gets is also posted there: event
   * names, codes, tool names, versions and stack frames, never content.
   */
  const logStatus = () => ({
    file: host.logPath,
    remote: remoteLogSettings(host.store.readSetting(LOGS_SETTING)),
  });

  hostRoutes.get("/logs", (context) => context.json(logStatus()));

  hostRoutes.post("/logs/settings", async (context) => {
    if (!isJson(context.req.header("content-type"))) return context.json({ error: EXPECTED_JSON }, 415);
    const body = (await context.req.json().catch(() => null)) as { enabled?: unknown; endpoint?: unknown } | null;
    if (typeof body?.enabled !== "boolean" || (body.endpoint !== undefined && typeof body.endpoint !== "string")) {
      return context.json({ error: 'Expected { "enabled": true | false, "endpoint": "<url>" }' }, 400);
    }
    const endpoint = (body.endpoint ?? "").trim();
    if (body.enabled && httpEndpoint(endpoint) === null) {
      return context.json(
        {
          error:
            endpoint.length === 0
              ? "Give an endpoint before turning the remote log on."
              : "The endpoint has to be an http or https address.",
        },
        400,
      );
    }
    host.store.writeSetting(LOGS_SETTING, { enabled: body.enabled, endpoint });
    return context.json(logStatus());
  });

  /**
   * The plugin update check. Off until the owner turns it on; see updates.ts
   * for what it sends and where the answer is cached. A refresh that skips
   * the cache is POST /updates/check rather than a GET with a query, so a
   * page on another origin cannot make this host call GitHub (the guard lets
   * a cross-origin GET through, since it cannot read the answer).
   */
  const updates = options.updates ?? {};
  const { app: appSeams, ...updateSeams } = updates;
  const updatesEnabled = () => host.store.readSetting(UPDATES_SETTING) === true;
  const updateStatus = (force: boolean) =>
    checkForUpdates({ ...updateSeams, enabled: updatesEnabled(), hostDbPath: host.hostPath, force });

  hostRoutes.get("/updates", async (context) => context.json(await updateStatus(false)));

  hostRoutes.post("/updates/check", async (context) => {
    if (!isJson(context.req.header("content-type"))) return context.json({ error: EXPECTED_JSON }, 415);
    return context.json(await updateStatus(true));
  });

  hostRoutes.post("/updates/settings", async (context) => {
    if (!isJson(context.req.header("content-type"))) return context.json({ error: EXPECTED_JSON }, 415);
    const body = (await context.req.json().catch(() => null)) as { enabled?: unknown } | null;
    if (typeof body?.enabled !== "boolean") {
      return context.json({ error: "Expected { enabled: true | false }" }, 400);
    }
    host.store.writeSetting(UPDATES_SETTING, body.enabled);
    return context.json(await updateStatus(body.enabled));
  });

  /** Runs claude plugin update, and brings an installed desktop app along. */
  hostRoutes.post("/updates/install", async (context) => {
    if (!isJson(context.req.header("content-type"))) {
      return context.json({ ok: false, message: EXPECTED_JSON }, 415);
    }
    const result = await installUpdate({
      ...(updateSeams.env ? { env: updateSeams.env } : {}),
      ...(updateSeams.run ? { run: updateSeams.run } : {}),
      ...(updateSeams.claudePath === undefined ? {} : { claudePath: updateSeams.claudePath }),
      app: { ...appSeams, ...(updateSeams.fetch ? { fetch: updateSeams.fetch } : {}) },
    });
    return context.json(result, result.ok ? 200 : 502);
  });

  /**
   * The desktop app, installed on request: the build attached to the release
   * that matches this host's own version.
   */
  const appEnv = updateSeams.env ?? process.env;

  hostRoutes.get("/app", (context) =>
    context.json({
      ...desktopAppStatus(appEnv),
      ...(appSeams?.supported === undefined ? {} : { supported: appSeams.supported }),
      available: HOST_VERSION,
    }),
  );

  hostRoutes.post("/app/install", async (context) => {
    if (!isJson(context.req.header("content-type"))) {
      return context.json({ ok: false, message: EXPECTED_JSON }, 415);
    }
    const result = await installDesktopApp({
      version: HOST_VERSION,
      env: appEnv,
      ...(updateSeams.fetch ? { fetch: updateSeams.fetch } : {}),
      ...appSeams,
    });
    return context.json(result, result.ok ? 200 : 502);
  });

  app.route("/host", hostRoutes);

  const uiDir = options.uiDir;
  if (uiDir && existsSync(join(uiDir, "index.html"))) {
    uiRoutes(app, uiDir);
  } else {
    app.get("/", (context) => context.text(NO_UI_TEXT));
  }

  return app;
}

/**
 * The built SPA, plus a fallback so a deep link such as /settings is served
 * the shell rather than a 404. The host owns /rpc, /host and /health, which
 * are routed before this, so the fallback only ever answers what is left.
 */
function uiRoutes(app: Hono, dir: string): void {
  const index = join(dir, "index.html");

  // Vite fingerprints these, so they can be cached hard. Set once the file
  // is found: serveStatic's own onFound runs after its response is built,
  // too late for a header to stick.
  app.use("/assets/*", async (context, next) => {
    await next();
    if (context.res.status === 200) context.res.headers.set("cache-control", "public, max-age=31536000, immutable");
  });
  app.use("/assets/*", serveStatic({ root: dir }));
  app.use("/favicon.svg", serveStatic({ root: dir }));

  app.get("*", (context) => {
    // A script or a fetch asking for a file that is not there gets a 404,
    // not a page of HTML it cannot use.
    const accept = context.req.header("accept") ?? "";
    if (!accept.includes("text/html")) return context.body(null, 404);
    return context.html(readFileSync(index, "utf8"));
  });
}

function limitOf(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return 100;
  return Math.min(parsed, 1000);
}

export interface ServeOptions extends MiniHostOptions {
  /**
   * Take host.lock so a second host over the same files refuses to start.
   * On by default; a test serving throwaway files may turn it off.
   */
  lock?: boolean;
  /** 0 asks the OS for a free port. */
  port?: number;
  /** The built UI. Defaults to SEEDLING_UI_DIR; with neither, `/` says the UI is not built. */
  uiDir?: string;
  /** Seams for the update check and the app install, for a test. */
  updates?: AppOptions["updates"];
}

export interface RunningHost {
  host: MiniHost;
  port: number;
  url: string;
  close(): Promise<void>;
}

/** The port to listen on: the option, else SEEDLING_PORT, else the default. */
export function resolvePort(env: NodeJS.ProcessEnv = process.env, given?: number): number {
  if (given !== undefined) return given;
  const configured = Number(env[PORT_ENV]);
  return Number.isInteger(configured) && configured > 0 ? configured : DEFAULT_PORT;
}

/** Opens both files, wires the ports and listens. One process, one host. */
export async function serveMiniHost(options: ServeOptions): Promise<RunningHost> {
  const env = options.env ?? process.env;
  const siloPath = options.dbPath ?? options.module.storage.resolveDbPath(env);
  const lockPath = hostLockPath(options.hostDbPath ?? resolveHostDbPath(env, siloPath));
  const locking = options.lock !== false;
  // Taken before the files are opened, so a refused host never touches them.
  if (locking) await acquireHostLock(lockPath, describeThisProcess(options.module.surfaceFingerprint(), env));

  let host: MiniHost;
  try {
    host = await startMiniHost({ ...options, source: options.source ?? "host" });
  } catch (error) {
    if (locking) releaseHostLock(lockPath);
    throw error;
  }
  const uiDir = options.uiDir ?? env[UI_DIR_ENV]?.trim();
  const app = createApp(host, {
    ...(uiDir ? { uiDir } : {}),
    ...(options.updates ? { updates: options.updates } : {}),
  });
  const port = resolvePort(env, options.port);

  // The port is only known once the socket is bound, which matters when it
  // was 0 and the OS picked one.
  const { server, actual } = await new Promise<{
    server: ReturnType<typeof serve>;
    actual: number;
  }>((resolve, reject) => {
    const instance = serve({ fetch: app.fetch, port, hostname: HOSTNAME }, (info) => {
      resolve({ server: instance, actual: info.port });
    });
    instance.once("error", reject);
  }).catch(async (error: unknown) => {
    host.logger.error("host.start_failed", { error });
    await host.close();
    if (locking) releaseHostLock(lockPath);
    throw error;
  });

  const url = `http://${HOSTNAME}:${actual}`;
  const dropLock = () => releaseHostLock(lockPath);

  if (locking) {
    updateHostLock(lockPath, { port: actual, url });
    // A process that exits without close() still drops its own lock.
    process.once("exit", dropLock);
  }
  host.logger.info("host.started");

  return {
    host,
    port: actual,
    url,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      host.logger.info("host.stopped");
      await host.close();
      if (locking) {
        releaseHostLock(lockPath);
        process.removeListener("exit", dropLock);
      }
    },
  };
}
