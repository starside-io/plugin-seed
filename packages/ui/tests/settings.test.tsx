import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { App } from "@/app/app";
import { Rail } from "@/app/components/nav";
import { resetUpdatesForTest } from "@/app/components/updates";
import { Settings } from "@/app/screens/settings";

import { COMMAND, HEALTH, LATEST, LOG_FILE, fakeHost, sampleTools } from "./fake-host";

/**
 * The Settings screen, the rail and the shell against a faked host. Nothing
 * here reaches a real host, GitHub or the claude CLI.
 */

beforeEach(() => {
  resetUpdatesForTest();
});

describe("the Settings screen", () => {
  it("renders its six sections in order, and names every reach to the network in the header", async () => {
    fakeHost();
    const { container } = render(<Settings />);

    const header = screen.getByText(/^Everything here is local\./).textContent ?? "";
    expect(header).toContain(
      "Nothing in this app reaches the network by itself, apart from the update check below once you turn it on",
    );
    expect(header).toContain("the desktop app download");
    expect(header).toContain("the remote log sink");

    await screen.findByLabelText("Notes to list");
    await screen.findByText(HEALTH.silo);
    await screen.findByText(LOG_FILE);
    await screen.findByRole("button", { name: "Install the app (0.0.1)" });

    const titles = [...container.querySelectorAll('[data-slot="card-title"]')].map((title) => title.textContent);
    expect(titles).toEqual(["Notes", "Updates", "Desktop app", "The files", "Logs"]);
  });

  it("asks the host for nothing but reads on open", async () => {
    const host = fakeHost();
    render(<Settings />);
    await screen.findByText(LOG_FILE);
    await screen.findByText(HEALTH.silo);

    expect(host.requests.filter((request) => request.method !== "GET")).toEqual([]);
    expect(host.requests.map((request) => request.url).sort()).toEqual([
      "/health",
      "/host/app",
      "/host/config",
      "/host/logs",
      "/host/updates",
    ]);
  });
});

describe("plugin settings", () => {
  it("shows the module config and saves only the changed field with POST /host/config", async () => {
    const host = fakeHost();
    render(<Settings />);

    const field = (await screen.findByLabelText("Notes to list")) as HTMLInputElement;
    expect(field.value).toBe("50");
    const form = field.closest("form") as HTMLFormElement;
    const save = form.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(field, { target: { value: "20" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() => expect(host.requestsTo("POST", "/host/config")).toHaveLength(1));
    expect(host.requestsTo("POST", "/host/config")[0]?.body).toEqual({ listLimit: 20 });
    await waitFor(() => expect(form.textContent).toContain("Saved."));
  });

  it("says what the host said when a config is refused", async () => {
    fakeHost({}, { routes: { "POST /host/config": () => ({ status: 400, body: { error: "listLimit must be at least 1" } }) } });
    render(<Settings />);

    const field = (await screen.findByLabelText("Notes to list")) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "0" } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);

    await screen.findByText("listLimit must be at least 1");
  });
});

describe("updates", () => {
  it("starts with the check off, says what is installed, and shows the manual command", async () => {
    const host = fakeHost();
    render(<Settings />);

    const box = (await screen.findByLabelText("Check for plugin updates")) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(false);
    expect(screen.getByText("Version 0.0.1 of the plugin is installed.")).toBeTruthy();
    expect(screen.getByText(COMMAND)).toBeTruthy();
    expect(screen.queryByText("Check now")).toBeNull();
    expect(host.requests.filter((request) => request.method === "POST")).toEqual([]);
  });

  it("turns the check on with a JSON post, then offers the newer release with a plain button", async () => {
    const host = fakeHost();
    render(<Settings />);

    const box = (await screen.findByLabelText("Check for plugin updates")) as HTMLInputElement;
    await waitFor(() => expect(box.disabled).toBe(false));
    fireEvent.click(box);

    await screen.findByText("Version 0.0.2 is out. You have 0.0.1.");
    expect(host.requestsTo("POST", "/host/updates/settings")[0]?.body).toEqual({ enabled: true });
    expect(screen.getByText("What changed").getAttribute("href")).toBe(LATEST.url);

    fireEvent.click(screen.getByRole("button", { name: "Install 0.0.2" }));
    await screen.findByText("Updated. Restart Claude Code to load the new version.");
    expect(host.requestsTo("POST", "/host/updates/install")).toHaveLength(1);
  });

  it("checks now through POST /host/updates/check", async () => {
    const host = fakeHost({}, { updatesEnabled: true });
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: /Check now/ }));
    await waitFor(() => expect(host.requestsTo("POST", "/host/updates/check")).toHaveLength(1));
  });
});

describe("the desktop app", () => {
  it("offers the app when it is not installed, and installs it on a press", async () => {
    const host = fakeHost();
    render(<Settings />);

    fireEvent.click(await screen.findByRole("button", { name: "Install the app (0.0.1)" }));
    await screen.findByText("Seedling 0.0.1 is installed.");
    expect(host.requestsTo("POST", "/host/app/install")).toHaveLength(1);
  });

  it("is left out where the app cannot run", async () => {
    const host = fakeHost({}, { app: { supported: false } });
    const { container } = render(<Settings />);

    await screen.findByText(LOG_FILE);
    await waitFor(() => expect(host.requestsTo("GET", "/host/app")).toHaveLength(1));
    await waitFor(() => {
      const titles = [...container.querySelectorAll('[data-slot="card-title"]')].map((title) => title.textContent);
      expect(titles).toEqual(["Notes", "Updates", "The files", "Logs"]);
    });
    expect(screen.queryByRole("button", { name: /Install the app/ })).toBeNull();
  });
});

describe("the files", () => {
  it("shows the silo path, the host path and the tool count from /health", async () => {
    fakeHost();
    render(<Settings />);

    await screen.findByText(HEALTH.silo);
    expect(screen.getByText(HEALTH.hostDb)).toBeTruthy();
    expect((screen.getByText("Tools").closest("div")?.parentElement as HTMLElement).textContent).toContain("3");
  });

  it("says so when the host does not answer", async () => {
    fakeHost({}, { routes: { "GET /health": () => ({ status: 503, body: { ok: false } }) } });
    render(<Settings />);
    await screen.findByText("The host is not answering.");
  });
});

describe("the logs", () => {
  it("shows where the file is, starts with the remote sink off, and says what would be sent", async () => {
    fakeHost();
    render(<Settings />);

    await screen.findByText(LOG_FILE);
    const box = screen.getByLabelText("Send error reports to a remote endpoint") as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect((screen.getByLabelText("Endpoint") as HTMLInputElement).value).toBe("");
    expect(screen.getByText(/error codes, tool names, versions and stack traces/)).toBeTruthy();
    expect(screen.getByText(/It never carries content/)).toBeTruthy();
  });

  it("opts in by posting { enabled, endpoint } to /host/logs/settings, and only on Save", async () => {
    const host = fakeHost();
    render(<Settings />);
    await screen.findByText(LOG_FILE);

    const box = screen.getByLabelText("Send error reports to a remote endpoint") as HTMLInputElement;
    const endpoint = screen.getByLabelText("Endpoint") as HTMLInputElement;
    const form = endpoint.closest("form") as HTMLFormElement;
    const save = form.querySelector('button[type="submit"]') as HTMLButtonElement;

    fireEvent.click(box);
    // On with nowhere to send to is not something to save.
    expect(save.disabled).toBe(true);
    expect(screen.getByText("Give an endpoint to turn this on.")).toBeTruthy();

    fireEvent.change(endpoint, { target: { value: " https://logs.example.test/ingest " } });
    expect(save.disabled).toBe(false);
    expect(host.requestsTo("POST", "/host/logs/settings")).toEqual([]);

    fireEvent.click(save);
    await waitFor(() => expect(host.requestsTo("POST", "/host/logs/settings")).toHaveLength(1));
    expect(host.requestsTo("POST", "/host/logs/settings")[0]?.body).toEqual({
      enabled: true,
      endpoint: "https://logs.example.test/ingest",
    });
    await waitFor(() => expect(form.textContent).toContain("Saved."));
    expect(box.checked).toBe(true);
    expect(endpoint.value).toBe("https://logs.example.test/ingest");
  });

  it("turns the sink off again and keeps the endpoint", async () => {
    const host = fakeHost(
      {},
      {
        routes: {
          "GET /host/logs": () => ({
            body: { file: LOG_FILE, remote: { enabled: true, endpoint: "https://logs.example.test/ingest" } },
          }),
        },
      },
    );
    render(<Settings />);
    await screen.findByText(LOG_FILE);

    const box = screen.getByLabelText("Send error reports to a remote endpoint") as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    fireEvent.submit(box.closest("form") as HTMLFormElement);

    await waitFor(() => expect(host.requestsTo("POST", "/host/logs/settings")).toHaveLength(1));
    expect(host.requestsTo("POST", "/host/logs/settings")[0]?.body).toEqual({
      enabled: false,
      endpoint: "https://logs.example.test/ingest",
    });
  });

  it("says what the host said when the endpoint is refused", async () => {
    fakeHost(
      {},
      { routes: { "POST /host/logs/settings": () => ({ status: 400, body: { error: "The endpoint must be an https URL" } }) } },
    );
    render(<Settings />);
    await screen.findByText(LOG_FILE);

    fireEvent.click(screen.getByLabelText("Send error reports to a remote endpoint"));
    const endpoint = screen.getByLabelText("Endpoint");
    fireEvent.change(endpoint, { target: { value: "ftp://logs.example.test" } });
    fireEvent.submit(endpoint.closest("form") as HTMLFormElement);

    await screen.findByText("The endpoint must be an https URL");
  });
});

describe("the rail", () => {
  it("links to Notes and Settings, and shows one plain line with a button while an update is out", async () => {
    fakeHost({}, { updatesEnabled: true });
    render(<Rail current={{ name: "notes" }} />);

    expect(screen.getByRole("link", { name: "Notes" }).getAttribute("href")).toBe("/");
    expect(screen.getByRole("link", { name: "Notes" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/settings");
    await screen.findByText("Version 0.0.2 is out. You have 0.0.1.");
    expect(screen.getByRole("button", { name: "Install 0.0.2" })).toBeTruthy();
  });

  it("says nothing about updates while the check is off, and says where the app listens", async () => {
    const host = fakeHost();
    render(<Rail current={{ name: "settings" }} />);
    await waitFor(() => expect(host.requestsTo("GET", "/host/updates")).toHaveLength(1));

    expect(screen.queryByText(/is out/)).toBeNull();
    expect(screen.getByText("Local only, 127.0.0.1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Switch to the dark theme" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
  });
});

describe("the shell", () => {
  it("opens on Notes, and moves to Settings without a page load", async () => {
    fakeHost(sampleTools());
    render(<App />);

    await screen.findByText("No notes yet");
    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    await screen.findByRole("heading", { name: "Settings" });
    expect(window.location.pathname).toBe("/settings");
  });

  it("names the path of a route it does not have", async () => {
    fakeHost();
    window.history.replaceState({}, "", "/nowhere");
    render(<App />);
    await screen.findByText("Nothing at /nowhere");
  });

  it("opens the palette on Cmd+K and goes to the first match on Enter", async () => {
    fakeHost(sampleTools());
    render(<App />);
    await screen.findByText("No notes yet");

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const search = await screen.findByPlaceholderText("Go to a screen");
    fireEvent.change(search, { target: { value: "sett" } });
    fireEvent.keyDown(search, { key: "Enter" });

    await screen.findByRole("heading", { name: "Settings" });
    expect(window.location.pathname).toBe("/settings");
  });
});
