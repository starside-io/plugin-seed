import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

/**
 * No test here starts a host, and fetch is always a fake. The path variables
 * are pointed at a temporary folder all the same, so that if something ever
 * did read them it could not reach a real data file.
 */
const scratch = mkdtempSync(join(tmpdir(), "seedling-test-"));
process.env["SEEDLING_DB_PATH"] = join(scratch, "seedling.db");
process.env["SEEDLING_HOST_DB_PATH"] = join(scratch, "host.db");
process.env["SEEDLING_UI_DIR"] = join(scratch, "ui");
process.env["SEEDLING_APP_DIR"] = join(scratch, "apps");

/** Each test starts on a clean page, at /, with the real fetch back. */
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

// The theme toggle asks the system for its scheme; jsdom has no matchMedia.
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}
