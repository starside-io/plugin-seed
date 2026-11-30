import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Notes } from "@/app/screens/notes";

import { ToolRefusal, fakeHost, note, sampleTools } from "./fake-host";

/**
 * The sample screen against a faked host: the read, the write and the
 * needs-ok tool, each through /rpc and nothing else.
 */

describe("the Notes screen", () => {
  it("lists what sample.list returns, with the total as a plain number", async () => {
    const host = fakeHost(sampleTools([note("n-1", "Water the ferns"), note("n-2", "Call the plumber")]));
    render(<Notes />);

    await screen.findByText("Water the ferns");
    expect(screen.getByText("Call the plumber")).toBeTruthy();
    expect(host.callsTo("sample.list")).toEqual([{}]);
    expect(within(screen.getByText("Notes kept").parentElement as HTMLElement).getByText("2")).toBeTruthy();
    // Two notes are too few for an average, and the screen says so instead of showing one.
    expect(screen.getByText(/not enough yet/)).toBeTruthy();
    expect(host.requests).toEqual([]);
  });

  it("shows a figure once there is enough behind it", async () => {
    fakeHost(sampleTools([note("n-1", "abcd"), note("n-2", "abcdef"), note("n-3", "abcdefgh")]));
    render(<Notes />);

    await screen.findByText("6 characters");
    expect(screen.queryByText(/not enough yet/)).toBeNull();
  });

  it("says there is nothing yet, names the next step, and offers nothing to clear", async () => {
    fakeHost(sampleTools());
    render(<Notes />);

    await screen.findByText("No notes yet");
    expect(screen.queryByRole("button", { name: "Clear all notes" })).toBeNull();
  });

  it("adds a note through sample.add, then reads the list again", async () => {
    const host = fakeHost(sampleTools());
    render(<Notes />);
    await screen.findByText("No notes yet");

    const add = screen.getByRole("button", { name: "Add the note" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);

    const input = screen.getByLabelText("Note") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  Order more seed trays  " } });
    fireEvent.click(add);

    await screen.findByText("Order more seed trays");
    expect(host.callsTo("sample.add")).toEqual([{ text: "Order more seed trays" }]);
    expect(host.callsTo("sample.list")).toHaveLength(2);
    await waitFor(() => expect(input.value).toBe(""));
  });

  it("shows a refused add as what it is, and keeps what was typed", async () => {
    fakeHost({
      ...sampleTools(),
      "sample.add": () => new ToolRefusal("refused", "That note is too long."),
    });
    render(<Notes />);
    await screen.findByText("No notes yet");

    const input = screen.getByLabelText("Note") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "A very long note" } });
    fireEvent.click(screen.getByRole("button", { name: "Add the note" }));

    await screen.findByText("That note is too long.");
    expect(screen.getByText("Refused")).toBeTruthy();
    expect(input.value).toBe("A very long note");
  });

  it("clears only after the dialog, and sends confirmedByUser", async () => {
    const host = fakeHost(sampleTools([note("n-1", "Water the ferns"), note("n-2", "Call the plumber")]));
    render(<Notes />);
    await screen.findByText("Water the ferns");

    fireEvent.click(screen.getByRole("button", { name: "Clear all notes" }));
    // Opening the dialog is not the yes.
    expect(host.callsTo("sample.clear")).toEqual([]);

    // The last button names what it acts on.
    fireEvent.click(await screen.findByRole("button", { name: "Clear 2 notes" }));

    await screen.findByText("No notes yet");
    expect(host.callsTo("sample.clear")).toEqual([{ confirmedByUser: true }]);
    expect(screen.queryByText("Water the ferns")).toBeNull();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("clears nothing when the dialog is cancelled", async () => {
    const host = fakeHost(sampleTools([note("n-1", "Water the ferns")]));
    render(<Notes />);
    await screen.findByText("Water the ferns");

    fireEvent.click(screen.getByRole("button", { name: "Clear all notes" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(host.callsTo("sample.clear")).toEqual([]);
    expect(screen.getByText("Water the ferns")).toBeTruthy();
  });

  it("says the host is not answering when the read fails", async () => {
    fakeHost({});
    render(<Notes />);
    await screen.findByText("No fake for sample.list");
    expect(screen.getByText("Something went wrong")).toBeTruthy();
  });
});
