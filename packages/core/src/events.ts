/** Emitted by `sample.add` after the note is stored. Payload: `{ noteId }`. */
export const NOTE_ADDED = "sample.note.added";

/** Every event this module emits, in the order module.json lists them. */
export const MODULE_EVENTS: readonly string[] = [NOTE_ADDED];
