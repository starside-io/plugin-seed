import { useState, type FormEvent } from "react";
import { StickyNote, Trash2 } from "lucide-react";

import { ConfirmDialog, useDialog } from "@/app/components/confirm";
import { PageHeader } from "@/app/components/page-header";
import { Failure, Loading, Thin } from "@/app/components/states";
import { EmptyState, SectionCard, StatCard } from "@/ds/index";
import { useRpc, useWrite } from "@/lib/use-rpc";
import type { NoteAdded, NoteList, NotesCleared } from "@/types";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";

/**
 * The sample screen, one tool of each kind:
 *
 *   sample.list   read      runs on open, and again after every write
 *   sample.add    write     stored at once, since the owner typed it
 *   sample.clear  needs-ok  only after the dialog, with confirmedByUser
 *
 * It is here to show the patterns a real screen is built from. Replace it
 * with the plugin's own first screen and keep the shape: a read through
 * useRpc, writes through useWrite, a refusal shown as what it is, an empty
 * state that names the next step, and a figure that is said to be thin
 * until there is enough behind it.
 */

/** Below this many notes an average says more about one note than about the lot. */
const ENOUGH_FOR_AN_AVERAGE = 3;

function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

export function Notes() {
  const list = useRpc<NoteList>("sample.list");
  const add = useWrite<NoteAdded>("sample.add");
  const clear = useWrite<NotesCleared>("sample.clear");
  const dialog = useDialog();
  const [text, setText] = useState("");

  const notes = list.data?.notes ?? [];
  const total = list.data?.total ?? 0;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const added = await add.run({ text: text.trim() });
    if (added) setText("");
  }

  async function clearAll() {
    // The click on the named button is the owner's yes, which is what the flag stands for.
    const cleared = await clear.run({ confirmedByUser: true });
    if (cleared) dialog.setOpen(false);
  }

  function openClear() {
    clear.reset();
    dialog.show();
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Notes"
        description="A note is kept the moment you add it, in the silo on this machine. Nothing here leaves it."
        action={
          total > 0 ? (
            <Button variant="outline" onClick={openClear}>
              <Trash2 aria-hidden />
              Clear all notes
            </Button>
          ) : null
        }
      />

      <SectionCard title="Add a note">
        <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => void submit(event)}>
          <div className="min-w-0 flex-1 space-y-1.5">
            <Label htmlFor="note-text">Note</Label>
            <Input
              id="note-text"
              value={text}
              placeholder="Something worth keeping"
              autoComplete="off"
              onChange={(event) => setText(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={add.pending || text.trim().length === 0}>
            {add.pending ? "Adding" : "Add the note"}
          </Button>
        </form>
        {add.error ? (
          <div className="pt-3">
            <Failure error={add.error} />
          </div>
        ) : null}
      </SectionCard>

      {list.loading ? <Loading lines={3} /> : null}
      {list.error ? <Failure error={list.error} /> : null}

      {list.data ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <StatCard label="Notes kept" value={total} />
            <StatCard
              label="Typical length"
              value={
                notes.length >= ENOUGH_FOR_AN_AVERAGE ? (
                  `${Math.round(notes.reduce((sum, note) => sum + note.text.length, 0) / notes.length)} characters`
                ) : (
                  <Thin count={notes.length} threshold={ENOUGH_FOR_AN_AVERAGE} />
                )
              }
            />
          </div>

          {notes.length === 0 ? (
            <EmptyState
              icon={<StickyNote className="size-6" />}
              title="No notes yet"
              description="Add one above, or ask your assistant to add one. Both go through the same tool."
            />
          ) : (
            <SectionCard
              title="Kept notes"
              description={
                total > notes.length ? `The newest ${notes.length} of ${total}.` : "Everything in the silo, newest first."
              }
            >
              <ul className="divide-border divide-y">
                {notes.map((note) => (
                  <li key={note.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
                    <p className="min-w-0 flex-1 text-sm break-words">{note.text}</p>
                    <time dateTime={note.createdAt} className="text-muted-foreground shrink-0 text-xs tabular-nums">
                      {when(note.createdAt)}
                    </time>
                  </li>
                ))}
              </ul>
            </SectionCard>
          )}
        </>
      ) : null}

      <ConfirmDialog
        open={dialog.open}
        onOpenChange={dialog.setOpen}
        title="Clear all notes?"
        action={total === 1 ? "Clear 1 note" : `Clear ${total} notes`}
        destructive
        pending={clear.pending}
        error={clear.error}
        onConfirm={() => void clearAll()}
      >
        <p>This removes every note from the silo. It cannot be undone.</p>
      </ConfirmDialog>
    </div>
  );
}
