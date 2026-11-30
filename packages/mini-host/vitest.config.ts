import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The workspace packages are read from source, so a test never waits on a
// build, and the kit is one module whether the host or the module imports it.
const kitSrc = fileURLToPath(new URL("../kit/src", import.meta.url));
const coreSrc = fileURLToPath(new URL("../core/src", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@seedling\/kit$/, replacement: `${kitSrc}/index.ts` },
      { find: /^@seedling\/core$/, replacement: `${coreSrc}/index.ts` },
    ],
  },
  test: {
    environment: "node",
    globals: false,
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    // Some tests start a child process through tsx: give it room.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
