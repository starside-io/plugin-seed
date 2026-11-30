import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The workspace packages are read from source, so a test never waits on a
// build, and the kit is one module whoever imports it.
const kitSrc = fileURLToPath(new URL("../../packages/kit/src", import.meta.url));
const coreSrc = fileURLToPath(new URL("../../packages/core/src", import.meta.url));
const hostSrc = fileURLToPath(new URL("../../packages/mini-host/src", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@seedling\/kit$/, replacement: `${kitSrc}/index.ts` },
      { find: /^@seedling\/core$/, replacement: `${coreSrc}/index.ts` },
      { find: /^@seedling\/mini-host$/, replacement: `${hostSrc}/index.ts` },
    ],
  },
  test: {
    environment: "node",
    globals: false,
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
