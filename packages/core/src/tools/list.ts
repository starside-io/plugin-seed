import { z } from "zod";

import { noteOf, tool, type Note } from "./define.js";

/** The sample `read` tool. */
export const list = tool({
  name: "sample.list",
  title: "List notes",
  kind: "read",
  summary: "Lists the notes, newest first, with the total number held.",
  input: z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .describe("How many notes to answer. Defaults to the listLimit setting."),
  }),
  handler: async (ctx, input): Promise<{ notes: Note[]; total: number }> => {
    const limit = input.limit ?? ctx.config.listLimit;
    const rows = ctx.db
      .prepare(`SELECT "id", "text", "created_at" FROM "note" ORDER BY "created_at" DESC, rowid DESC LIMIT ?`)
      .all(limit);
    const count = ctx.db.prepare(`SELECT COUNT(*) AS "total" FROM "note"`).get();
    return { notes: rows.map(noteOf), total: Number(count?.["total"] ?? 0) };
  },
  auditIds: (_input, result) => (result ? { noteIds: result.notes.map((note) => note.id) } : undefined),
});
