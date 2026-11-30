import { randomUUID } from "node:crypto";

import { z } from "zod";

import { NOTE_ADDED } from "../events.js";
import { tool, type Note } from "./define.js";

/** The sample `write` tool. What the owner says is stored at once. */
export const add = tool({
  name: "sample.add",
  title: "Add a note",
  kind: "write",
  summary: "Stores one note.",
  input: z.object({
    text: z.string().trim().min(1).max(4000).describe("The note, as the owner said it."),
  }),
  handler: async (ctx, input): Promise<{ note: Note }> => {
    const note: Note = { id: randomUUID(), text: input.text, createdAt: ctx.now.toISOString() };
    ctx.db
      .prepare(`INSERT INTO "note" ("id", "text", "created_at") VALUES (?, ?, ?)`)
      .run(note.id, note.text, note.createdAt);
    // Queued, and sent by the registry once this handler has returned. Ids only.
    ctx.emit(NOTE_ADDED, { noteId: note.id });
    return { note };
  },
  auditIds: (_input, result) => (result ? { noteIds: [result.note.id] } : undefined),
});
