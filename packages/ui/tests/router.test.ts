import { describe, expect, it } from "vitest";

import { hrefOf, parseRoute } from "@/lib/router";

describe("the router", () => {
  it("reads every screen from its path", () => {
    expect(parseRoute("/")).toEqual({ name: "notes" });
    expect(parseRoute("/settings")).toEqual({ name: "settings" });
    expect(parseRoute("/settings/")).toEqual({ name: "settings" });
  });

  it("keeps the path of a route it does not know, so the screen can name it", () => {
    expect(parseRoute("/nowhere/at-all")).toEqual({ name: "unknown", path: "/nowhere/at-all" });
    expect(hrefOf({ name: "unknown", path: "/nowhere/at-all" })).toBe("/nowhere/at-all");
  });

  it("round trips every route it can name", () => {
    for (const path of ["/", "/settings"]) {
      expect(hrefOf(parseRoute(path))).toBe(path);
    }
  });
});
