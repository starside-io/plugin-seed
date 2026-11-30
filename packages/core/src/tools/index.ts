import { createRegistry, type ToolRegistry } from "@seedling/kit";

import { add } from "./add.js";
import { clear } from "./clear.js";
import { list } from "./list.js";

export { add, clear, list };
export type { Context, Note } from "./define.js";

/** Every tool this module has. module.json lists the same names under the same kinds. */
export const registry: ToolRegistry = createRegistry([list, add, clear]);
