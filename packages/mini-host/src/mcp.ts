import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { zodToJsonSchema } from "zod-to-json-schema";

import { mcpName, type AnyTool, type SessionInfo } from "@seedling/kit";

import {
  APP_NAME,
  desktopAppStatus,
  installDesktopApp,
  openDesktopApp,
  type AppInstallSeams,
} from "./desktop-app.js";
import { startMiniHost, type MiniHost, type MiniHostOptions } from "./host.js";
import { logProcessErrors } from "./logging.js";
import { asToolError } from "./rpc.js";
import { DEFAULT_PORT } from "./server.js";
import { sessionFromEnvironment } from "./session.js";
import { PLUGIN_NAME } from "./updates.js";
import { HOST_VERSION } from "./version.js";

/**
 * The stdio MCP server: the second transport over the one registry.
 *
 * An assistant with this server attached can drive the module with no UI at
 * all, which is the honest test of the tool surface. It gets no shortcut the
 * UI does not have and no path around the gates: the needs-ok tools still
 * want confirmedByUser, and every call still lands in the audit log.
 *
 * The tools are served from the SDK's low-level Server rather than
 * McpServer.registerTool. An input that is not a plain zod object (a refine,
 * or a union on a discriminator) would have its JSON schema reshaped by
 * registerTool, and its arguments parsed before the registry parses them
 * again. Here the registry is the only parser, and every input schema is
 * published as one flat object, which is what MCP clients and the model APIs
 * behind them accept.
 */

export { mcpName };

const KIND_NOTE: Record<string, string> = {
  read: "Reads. Writes nothing but an audit line.",
  write: "Writes, validated and audited.",
  "needs-ok":
    "Writes, and refuses without confirmedByUser: true. Show the owner exactly what this will do and get an explicit yes first. Never set that flag on your own judgement.",
};

function describe(tool: AnyTool): string {
  return `${tool.summary}\n\n${KIND_NOTE[tool.kind] ?? ""}`.trim();
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A union of object schemas as one object: every property any branch has,
 * the discriminator as an enum of every branch's value, and required only
 * what every branch requires. The registry still validates the real union,
 * so a call that mixes branches is refused there with the reason.
 */
function flattenUnion(branches: unknown[]): JsonObject {
  const properties: Record<string, JsonObject> = {};
  let required: string[] | null = null;

  for (const branch of branches) {
    if (!isObject(branch)) continue;
    const props = isObject(branch["properties"]) ? branch["properties"] : {};
    for (const [key, value] of Object.entries(props)) {
      if (!isObject(value)) continue;
      const existing = properties[key];
      const literal = "const" in value ? [value["const"]] : Array.isArray(value["enum"]) ? value["enum"] : null;
      if (existing && literal && Array.isArray(existing["enum"])) {
        existing["enum"] = [...new Set([...(existing["enum"] as unknown[]), ...literal])];
      } else if (!existing) {
        if (literal) {
          const { const: _const, ...rest } = value;
          properties[key] = { ...rest, enum: [...literal] };
        } else {
          properties[key] = value;
        }
      }
    }
    const own: string[] = Array.isArray(branch["required"]) ? (branch["required"] as string[]) : [];
    required = required === null ? own : required.filter((key) => own.includes(key));
  }

  return {
    type: "object",
    properties,
    ...(required && required.length > 0 ? { required } : {}),
  };
}

/** The JSON schema a client sees for one tool: always one object at the top. */
export function inputJsonSchema(tool: AnyTool): JsonObject {
  const raw = zodToJsonSchema(tool.input, { $refStrategy: "none", target: "jsonSchema7" }) as JsonObject;
  delete raw["$schema"];
  const branches = raw["anyOf"] ?? raw["oneOf"];
  if (Array.isArray(branches)) return flattenUnion(branches);
  return { ...raw, type: "object" };
}

/**
 * The one sentence the template keeps at the end of every server's
 * instructions, whatever the plugin wrote before it.
 */
export const CLOSING_INSTRUCTION =
  "To open the app in its own window, call app_open. app_install downloads the desktop app from the GitHub release, and only after the owner said yes to that download.";

export interface McpServerOptions {
  /**
   * What an assistant should know about this module, one sentence per entry.
   * The plugin writes these. CLOSING_INSTRUCTION is added after them.
   */
  instructions?: readonly string[];
  /** Where the assistant is working. Defaults to the process environment. */
  session?: SessionInfo;
  /** Seams for the desktop app tools, so a test downloads and opens nothing. */
  app?: AppInstallSeams & {
    env?: NodeJS.ProcessEnv;
    open?: () => Promise<void>;
  };
}

/**
 * The host's own tools, served beside the module's. They are not in
 * module.json and not in the registry: they belong to this server, not to
 * the module, which never reaches the network. See createHostTools below.
 */
export const HOST_TOOL_NAMES = ["app_status", "app_install", "app_open"] as const;

export function createMcpServer(host: MiniHost, options: McpServerOptions = {}): Server {
  const session = options.session ?? sessionFromEnvironment();
  const server = new Server(
    { name: PLUGIN_NAME, version: HOST_VERSION },
    {
      capabilities: { tools: {} },
      instructions: [...(options.instructions ?? []), CLOSING_INSTRUCTION].join(" "),
    },
  );

  const byMcpName = new Map(host.api.tools.map((tool) => [mcpName(tool.name), tool]));
  const hostTools = createHostTools(options.app ?? {});

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      ...host.api.tools.map((tool) => ({
        name: mcpName(tool.name),
        title: tool.title,
        description: describe(tool),
        inputSchema: inputJsonSchema(tool) as { type: "object"; [key: string]: unknown },
        annotations: {
          title: tool.title,
          readOnlyHint: tool.kind === "read",
          destructiveHint: tool.kind === "needs-ok",
        },
      })),
      ...hostTools.map(({ run: _run, ...listed }) => listed),
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const hostTool = hostTools.find((entry) => entry.name === request.params.name);
    if (hostTool) return hostTool.run(request.params.arguments ?? {});

    const tool = byMcpName.get(request.params.name);
    if (!tool) {
      return {
        isError: true,
        content: [{ type: "text" as const, text: `unknown_tool: No tool named "${request.params.name}"` }],
      };
    }
    try {
      const result = await host.api.invoke(tool.name, request.params.arguments ?? {}, { session });
      return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      const refusal = asToolError(error);
      const message = refusal
        ? `${refusal.code}: ${refusal.message}${refusal.detail === undefined ? "" : `\n${JSON.stringify(refusal.detail)}`}`
        : error instanceof Error
          ? error.message
          : String(error);
      return { isError: true, content: [{ type: "text" as const, text: message }] };
    }
  });

  return server;
}

type ToolResult = { isError?: boolean; content: Array<{ type: "text"; text: string }> };

interface HostTool {
  name: (typeof HOST_TOOL_NAMES)[number];
  title: string;
  description: string;
  inputSchema: { type: "object"; [key: string]: unknown };
  annotations: Record<string, unknown>;
  run(args: Record<string, unknown>): Promise<ToolResult>;
}

function text(value: unknown, isError = false): ToolResult {
  return {
    ...(isError ? { isError: true } : {}),
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

/**
 * Seedling.app, from a chat. A client that only speaks MCP has no slash
 * commands, so /seedling:open cannot run there. These three do the same job.
 * They belong to this server rather than to the module: the module never
 * reaches the network, and installing is a download from the GitHub release,
 * made only after the owner said yes. They write nothing to the silo or
 * host.db, so they leave no audit line.
 */
function createHostTools(seams: NonNullable<McpServerOptions["app"]>): HostTool[] {
  const env = seams.env ?? process.env;
  // The app that matches the code answering here, not whatever plugin record is on disk.
  const available = HOST_VERSION;
  const status = () => {
    const app = desktopAppStatus(env);
    const supported = seams.supported ?? app.supported;
    return {
      ...app,
      supported,
      available,
      behind: app.version !== null && app.version !== available,
    };
  };

  return [
    {
      name: "app_status",
      title: "Desktop app status",
      description: `Whether ${APP_NAME} is installed on this Mac, where, which version, and which version an install or update would bring. Reads nothing from the network.`,
      inputSchema: { type: "object", properties: {} },
      annotations: { title: "Desktop app status", readOnlyHint: true },
      run: async () => text(status()),
    },
    {
      name: "app_install",
      title: "Install or update the desktop app",
      description: `Downloads ${APP_NAME} from the GitHub release matching this server's version, checks it against the published SHA-256, and puts it in ~/Applications (or SEEDLING_APP_DIR), replacing an older copy. Apple Silicon Macs only. Call it only after the owner said yes to this download in the conversation, and set confirmedByUser: true.`,
      inputSchema: {
        type: "object",
        properties: { confirmedByUser: { type: "boolean", const: true } },
        required: ["confirmedByUser"],
      },
      annotations: {
        title: "Install or update the desktop app",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
      run: async (args) => {
        if (args["confirmedByUser"] !== true) {
          return text(
            {
              ok: false,
              message:
                "refused: app_install downloads the desktop app. Ask the owner first, then call it again with confirmedByUser: true.",
            },
            true,
          );
        }
        const result = await installDesktopApp({
          version: available,
          env,
          ...(seams.fetch ? { fetch: seams.fetch } : {}),
          ...(seams.unzip ? { unzip: seams.unzip } : {}),
          ...(seams.supported === undefined ? {} : { supported: seams.supported }),
        });
        return text(result, !result.ok);
      },
    },
    {
      name: "app_open",
      title: "Open the desktop app",
      description: `Opens ${APP_NAME}. When it is not installed, or older than this version, it says so: ask the owner, then call app_install with confirmedByUser: true.`,
      inputSchema: { type: "object", properties: {} },
      annotations: { title: "Open the desktop app", readOnlyHint: false, destructiveHint: false },
      run: async () => {
        const app = status();
        if (!app.supported) {
          return text({
            opened: false,
            message: `The desktop app is built for Apple Silicon Macs only. Run \`seedling serve\` and open http://127.0.0.1:${DEFAULT_PORT} in a browser instead.`,
          });
        }
        if (app.version === null) {
          return text({
            opened: false,
            message: `${APP_NAME} is not installed. Ask the owner whether to download it (version ${app.available}), then call app_install with confirmedByUser: true.`,
          });
        }
        try {
          await (seams.open ?? (() => openDesktopApp(env)))();
        } catch (error) {
          return text(
            { opened: false, message: `Could not open ${app.path}: ${error instanceof Error ? error.message : String(error)}` },
            true,
          );
        }
        return text({
          opened: true,
          version: app.version,
          message: app.behind
            ? `Opened ${APP_NAME} ${app.version}. Version ${app.available} is available: offer to update it with app_install.`
            : `Opened ${APP_NAME} ${app.version}.`,
        });
      },
    },
  ];
}

export interface StdioOptions extends MiniHostOptions, McpServerOptions {}

/**
 * Opens the files, attaches to stdio, and stays up until the pipe closes.
 *
 * Decided: this takes no host.lock and does not look at one, and it opens the
 * files directly rather than proxying to a running serve. Claude Code starts
 * one of these per session, beside other sessions' servers and beside a
 * `seedling serve`, all over the same two files. What makes that safe, and
 * is proved by tests/concurrency.test.ts with several real processes writing
 * at once: SQLite's WAL with busy_timeout set before anything else on every
 * connection, and a proposal claimed before it is decided (ReviewPort.claim),
 * so its write runs once. A module whose tools read and then write in one
 * step takes the write lock first (BEGIN IMMEDIATE). See host-lock.ts.
 *
 * stdout is the protocol. Anything a human should read goes to stderr, and
 * failures go to host.log.
 */
export async function runStdioServer(options: StdioOptions): Promise<void> {
  const host = await startMiniHost({ ...options, source: options.source ?? "mcp" });
  const stopLogging = logProcessErrors(host.logger);
  const server = createMcpServer(host, {
    ...(options.instructions ? { instructions: options.instructions } : {}),
    ...(options.session ? { session: options.session } : {}),
    ...(options.app ? { app: options.app } : {}),
  });
  const transport = new StdioServerTransport();

  let closing: Promise<void> | null = null;
  const shutdown = () => {
    closing ??= (async () => {
      await server.close().catch(() => undefined);
      stopLogging();
      await host.close().catch(() => undefined);
    })();
    return closing;
  };

  // The client closing the pipe is the end of the session.
  server.onclose = () => void shutdown();
  process.stdin.once("end", () => void shutdown().then(() => process.exit(0)));
  process.on("SIGINT", () => void shutdown().then(() => process.exit(0)));
  process.on("SIGTERM", () => void shutdown().then(() => process.exit(0)));

  await server.connect(transport);
}
