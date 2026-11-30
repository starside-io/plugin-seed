import { afterEach, describe, expect, it, vi } from "vitest";

import { RpcError, host, rpc, updates } from "@/client";

/**
 * The one way in. Everything the UI knows about the host is here, so the
 * shapes it promises the screens are pinned down.
 */

function answerWith(body: unknown, status = 200) {
  return vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("rpc", () => {
  it("posts the tool and its input as JSON to /rpc, and unwraps the result", async () => {
    const fetchMock = answerWith({ ok: true, tool: "sample.list", result: { notes: [], total: 0 } });
    vi.stubGlobal("fetch", fetchMock);

    expect(await rpc("sample.list", {})).toEqual({ notes: [], total: 0 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/rpc");
    expect(init.method).toBe("POST");
    // application/json, so a browser never sends it as a simple request.
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({ tool: "sample.list", input: {} });
  });

  it("turns a refusal into an RpcError with the code, message and field issues", async () => {
    vi.stubGlobal(
      "fetch",
      answerWith(
        {
          ok: false,
          tool: "sample.add",
          error: { code: "invalid_input", message: "Bad input", detail: { issues: [{ path: ["text"], message: "A note needs some text" }] } },
        },
        400,
      ),
    );
    const error = (await rpc("sample.add", {}).catch((caught: unknown) => caught)) as RpcError;
    expect(error).toBeInstanceOf(RpcError);
    expect(error.code).toBe("invalid_input");
    expect(error.tool).toBe("sample.add");
    expect(error.issues).toEqual([{ path: "text", message: "A note needs some text" }]);
  });

  it("says the host is unreachable when nothing answers", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const error = (await rpc("sample.list").catch((caught: unknown) => caught)) as RpcError;
    expect(error.code).toBe("unreachable");
  });

  it("says the call failed when the answer is not JSON", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 502 })));
    const error = (await rpc("sample.list").catch((caught: unknown) => caught)) as RpcError;
    expect(error.code).toBe("failed");
    expect(error.message).toContain("502");
  });
});

describe("the host routes", () => {
  it("reads /health as it is", async () => {
    const health = { ok: true, silo: "/tmp/example/a.db", hostDb: "/tmp/example/host.db", tools: 3, pid: 7, fingerprint: "abc", version: "0.0.1" };
    const fetchMock = answerWith(health);
    vi.stubGlobal("fetch", fetchMock);

    expect(await host.health()).toEqual(health);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/health");
  });

  it("unwraps the config, and posts a patch of it as JSON", async () => {
    const fetchMock = answerWith({ config: { listLimit: 20 } });
    vi.stubGlobal("fetch", fetchMock);

    expect(await host.config()).toEqual({ listLimit: 20 });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/host/config");

    expect(await host.saveConfig({ listLimit: 20 })).toEqual({ listLimit: 20 });
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("/host/config");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({ listLimit: 20 });
  });

  it("throws what the host said when a config is refused", async () => {
    vi.stubGlobal("fetch", answerWith({ error: "listLimit must be at least 1" }, 400));
    await expect(host.saveConfig({ listLimit: 0 })).rejects.toThrow("listLimit must be at least 1");
  });

  it("reads the logs, and posts the remote sink settings whole", async () => {
    const logs = { file: "/tmp/example/host.log", remote: { enabled: true, endpoint: "https://logs.example.test/in" } };
    const fetchMock = answerWith(logs);
    vi.stubGlobal("fetch", fetchMock);

    expect(await host.logs()).toEqual(logs);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/host/logs");

    expect(await host.saveLogs(logs.remote)).toEqual(logs);
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("/host/logs/settings");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ enabled: true, endpoint: "https://logs.example.test/in" });
  });

  it("turns the update check on with { enabled } and hands back the status", async () => {
    const fetchMock = answerWith({ enabled: true });
    vi.stubGlobal("fetch", fetchMock);

    expect(await updates.setEnabled(true)).toEqual({ enabled: true });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/host/updates/settings");
    expect(JSON.parse(String(init.body))).toEqual({ enabled: true });
  });

  it("hands back the host's own words when an install fails", async () => {
    vi.stubGlobal("fetch", answerWith({ ok: false, message: "claude was not found", output: "", command: "claude plugin update" }, 502));
    expect(await updates.install()).toMatchObject({ ok: false, message: "claude was not found" });
  });
});
