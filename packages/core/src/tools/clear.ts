import { ToolError } from "@seedling/kit";
import { z } from "zod";

import { tool } from "./define.js";

/** The sample `needs-ok` tool. It refuses until the owner has said yes. */
export const clear = tool({
  name: "sample.clear",
  title: "Clear every note",
  kind: "needs-ok",
  summary: "Deletes every note. Refuses unless the owner has confirmed it.",
  input: z.object({
    confirmedByUser: z
      .boolean()
      .default(false)
      .describe("True only after the owner has said yes to deleting every note."),
  }),
  handler: async (ctx, input): Promise<{ removed: number }> => {
    if (input.confirmedByUser !== true) {
      throw new ToolError(
        "refused",
        "Clearing deletes every note and cannot be undone. Ask the owner first, then call again with confirmedByUser set to true.",
        { needs: "confirmedByUser" },
      );
    }
    const done = ctx.db.prepare(`DELETE FROM "note"`).run();
    return { removed: Number(done.changes) };
  },
});
