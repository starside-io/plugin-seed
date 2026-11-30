import { createModule, type Activate } from "@seedling/kit";

import { parseConfig } from "./config/index.js";
import { registry } from "./tools/index.js";

/** The module's id, as module.json has it. Every tool name starts with it. */
export const MODULE_ID = "sample";

/**
 * What a host calls to install this module: the ports go in, the tool surface
 * comes out. The stored config is validated on every call.
 */
export const activate: Activate = createModule(registry, { parseConfig });
