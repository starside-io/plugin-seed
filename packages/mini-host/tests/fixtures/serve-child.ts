import { serveMiniHost } from "../../src/server.js";
import { testModule } from "../harness.js";

/**
 * A second host in its own process, over the files SEEDLING_DB_PATH and
 * SEEDLING_HOST_DB_PATH name: what another `seedling serve` looks like from a
 * test. Prints its port once it listens, and stops on SIGTERM.
 */
const running = await serveMiniHost({ module: testModule, port: 0 });
process.stdout.write(`${JSON.stringify({ pid: process.pid, port: running.port })}\n`);
process.on("SIGTERM", () => {
  void running.close().then(() => process.exit(0));
});
