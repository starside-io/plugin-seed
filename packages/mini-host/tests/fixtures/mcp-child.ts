import { runStdioServer } from "../../src/mcp.js";
import { testModule } from "../harness.js";

/**
 * The stdio MCP server in its own process, over the files SEEDLING_DB_PATH
 * and SEEDLING_HOST_DB_PATH name, the way the CLI starts it. stdout is the
 * protocol, so this prints nothing itself.
 */
await runStdioServer({
  module: testModule,
  instructions: ["A test module that keeps notes.", "sample_add stores one, sample_list reads them back."],
});
