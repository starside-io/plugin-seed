/**
 * The shapes the screens read, as the sample tools and the host return them.
 * Written out by hand rather than imported: this package imports no workspace
 * package, so these mirror the answers on the wire and nothing else.
 */

/** One note, as sample.list and sample.add return it. */
export interface Note {
  id: string;
  text: string;
  /** An ISO timestamp. */
  createdAt: string;
}

/** sample.list */
export interface NoteList {
  notes: Note[];
  /** Every note in the silo, which can be more than the notes listed. */
  total: number;
}

/** sample.add */
export interface NoteAdded {
  note: Note;
}

/** sample.clear */
export interface NotesCleared {
  removed: number;
}

/** The module config, as GET /host/config returns it under "config". */
export interface ModuleConfig {
  /** How many notes sample.list returns when it is given no limit. */
  listLimit: number;
}

/** GET /health */
export interface Health {
  ok: boolean;
  silo: string;
  hostDb: string;
  tools: number;
  pid: number;
  fingerprint: string;
  version: string;
}

/** GET /host/logs, and the answer to POST /host/logs/settings. */
export interface LogsStatus {
  /** The local log file, beside the host's own database. */
  file: string;
  remote: RemoteLogSettings;
}

/** The body of POST /host/logs/settings. */
export interface RemoteLogSettings {
  enabled: boolean;
  endpoint: string;
}
