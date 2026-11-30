import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { REFUSED_HOST, REFUSED_ORIGIN, REFUSED_TYPE, ownerGuard } from "../src/guard.js";

/**
 * The owner guard on its own, in front of routes that only say they were
 * reached. tests/ui-serve.test.ts checks it again in front of the real host.
 */

function guarded(): Hono {
  const app = new Hono();
  app.use("*", ownerGuard());
  app.all("*", (context) => context.json({ reached: true }));
  return app;
}

const JSON_TYPE = { "content-type": "application/json" };

describe("ownerGuard", () => {
  it("answers loopback names and refuses every other host, reads included", async () => {
    const app = guarded();
    for (const name of ["127.0.0.1", "localhost", "[::1]"]) {
      expect((await app.request(`http://${name}:4339/anything`)).status, name).toBe(200);
    }
    for (const name of ["rebound.example", "192.168.1.20", "127.0.0.1.example"]) {
      const response = await app.request(`http://${name}:4339/anything`);
      expect(response.status, name).toBe(403);
      expect(await response.json()).toEqual({ ok: false, error: { code: "refused", message: REFUSED_HOST } });
    }
  });

  it("refuses a write that carries another origin, and lets a read from one through", async () => {
    const app = guarded();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await app.request("http://127.0.0.1:4339/host/config", {
        method,
        headers: { ...JSON_TYPE, origin: "https://pages.example" },
      });
      expect(response.status, method).toBe(403);
      expect(await response.json()).toEqual({ ok: false, error: { code: "refused", message: REFUSED_ORIGIN } });
    }
    // The page cannot read the answer without CORS, which is never granted.
    const read = await app.request("http://127.0.0.1:4339/host/config", { headers: { origin: "https://pages.example" } });
    expect(read.status).toBe(200);
    expect(read.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("goes by Sec-Fetch-Site too: cross-site and same-site are refused, same-origin and none are not", async () => {
    const app = guarded();
    const post = (site: string) =>
      app.request("http://127.0.0.1:4339/host/config", { method: "POST", headers: { ...JSON_TYPE, "sec-fetch-site": site } });
    expect((await post("cross-site")).status).toBe(403);
    expect((await post("same-site")).status).toBe(403);
    expect((await post("same-origin")).status).toBe(200);
    expect((await post("none")).status).toBe(200);
  });

  it("lets its own origin and a client with no Origin write", async () => {
    const app = guarded();
    const own = await app.request("http://localhost:4339/rpc", {
      method: "POST",
      headers: { ...JSON_TYPE, origin: "http://localhost:4339" },
    });
    expect(own.status).toBe(200);
    // Another port on loopback is another origin.
    const otherPort = await app.request("http://localhost:4339/rpc", {
      method: "POST",
      headers: { ...JSON_TYPE, origin: "http://localhost:4340" },
    });
    expect(otherPort.status).toBe(403);
    expect((await app.request("http://127.0.0.1:4339/rpc", { method: "POST", headers: JSON_TYPE })).status).toBe(200);
  });

  it("takes POST /rpc as JSON only, in the shape /rpc answers in", async () => {
    const app = guarded();
    for (const headers of [{}, { "content-type": "text/plain" }, { "content-type": "application/x-www-form-urlencoded" }]) {
      const response = await app.request("http://127.0.0.1:4339/rpc", { method: "POST", headers });
      expect(response.status).toBe(415);
      expect(await response.json()).toEqual({ ok: false, tool: "", error: { code: "refused", message: REFUSED_TYPE } });
    }
    const typed = await app.request("http://127.0.0.1:4339/rpc", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
    });
    expect(typed.status).toBe(200);
    // Only /rpc carries that rule in the guard.
    expect((await app.request("http://127.0.0.1:4339/host/review/x/confirm", { method: "POST" })).status).toBe(200);
  });
});
