import { useEffect, useMemo, useState, type ReactNode } from "react";

import { navigate } from "@/lib/router";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/ui/dialog";
import { Input } from "@/ui/input";

/**
 * Cmd+K. The palette takes a list of commands and filters it by what is
 * typed. The shell hands it the screens; a plugin with a search tool adds
 * its results to the same list, read through useRpc, so the palette cannot
 * find anything a tool call could not.
 */

export interface PaletteCommand {
  key: string;
  label: string;
  /** A short word on the right saying what kind of thing this is. */
  hint?: string;
  icon?: ReactNode;
  /** Where choosing it goes. */
  href: string;
}

export function usePaletteShortcut(open: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        open();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
}

export function Palette({
  open,
  onClose,
  commands,
}: {
  open: boolean;
  onClose: () => void;
  commands: PaletteCommand[];
}) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const wanted = query.trim().toLowerCase();
  const rows = useMemo(
    () => commands.filter((command) => wanted.length === 0 || command.label.toLowerCase().includes(wanted)),
    [commands, wanted],
  );

  function choose(command: PaletteCommand) {
    navigate(command.href);
    onClose();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="top-[20%] max-w-lg translate-y-0 gap-0 p-0">
        <DialogTitle className="sr-only">Search</DialogTitle>
        <DialogDescription className="sr-only">Type to filter, then press Enter to go to the first match.</DialogDescription>
        <div className="border-border border-b p-3">
          <Input
            autoFocus
            value={query}
            aria-label="Search"
            placeholder="Go to a screen"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && rows[0]) choose(rows[0]);
            }}
          />
        </div>

        <ul className="max-h-80 overflow-y-auto p-2">
          {rows.length === 0 ? (
            <li className="text-muted-foreground p-3 text-sm">Nothing matches "{query.trim()}".</li>
          ) : null}

          {rows.map((row) => (
            <li key={row.key}>
              <button
                type="button"
                className="hover:bg-accent flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left text-sm"
                onClick={() => choose(row)}
              >
                <span className="flex size-5 shrink-0 items-center justify-center">{row.icon}</span>
                <span className="min-w-0 flex-1 truncate">{row.label}</span>
                {row.hint ? <span className="text-muted-foreground shrink-0 text-xs">{row.hint}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
