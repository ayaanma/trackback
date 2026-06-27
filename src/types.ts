/**
 * Core data model for Trackback recordings.
 *
 * Design note: we store a *sequence of operations*, not full-text snapshots.
 * Replaying
 * operations 0..N against an empty buffer reconstructs the file exactly as
 * it existed at operation N. This keeps file size small even for long
 * sessions, since we only store the diff of each edit, not the whole file
 * each time.
 */

/** A single edit operation captured from the editor. */
export interface EditOperation {
  /** Monotonically increasing id within a session, used for scrubbing. */
  seq: number;

  /** Milliseconds since session start (not wall-clock) for easy playback math. */
  t: number;

  /** Character offset in the document (pre-edit) where the change starts. */
  rangeStart: number;

  /** Character offset in the document (pre-edit) where the change ends. */
  rangeEnd: number;

  /** Text that was inserted at this position (may be empty string for pure deletes). */
  insertedText: string;

  /** Length of text that was removed (we don't need to store the removed text itself
   * to replay forward, but we keep it for stats/scrubbing display purposes). */
  deletedLength: number;

  /**
   * Heuristic classification of this operation, computed at capture time.
   * - "typed": looks like a single keystroke (1 char, or short ligature/IME insert)
   * - "paste": large multi-character insert arriving in one editor event
   * - "autocomplete": multi-character insert that VS Code flagged as a completion/snippet
   * - "external": file changed on disk outside the editor (formatter, git checkout, etc.)
   */
  kind: "typed" | "paste" | "autocomplete" | "external";

  /** True if this operation falls inside a user-marked "excluded" range. Excluded
   * operations are kept in the log (so timestamps/stats stay honest) but their
   * actual text content is redacted before being written to disk. */
  excluded: boolean;
}

/** A user-marked range of time/content the author chose to exclude from playback. */
export interface ExclusionMarker {
  seqStart: number;
  seqEnd: number;
  reason?: string;
  createdAt: number;
}

/** Metadata describing a single recording session for one file. */
export interface SessionMeta {
  sessionId: string;
  /** Workspace-relative path of the file being recorded. */
  filePath: string;
  startedAt: number;
  endedAt: number | null;
  /** Wall-clock epoch ms corresponding to t=0, for display purposes only. */
  startEpochMs: number;
  /** Language id (e.g. "typescript") at session start, for syntax highlighting on replay. */
  languageId: string;
  /** Extension version that produced this file, for forward-compat parsing. */
  formatVersion: 1;
}

/** The full on-disk shape of a session file. */
export interface SessionData {
  meta: SessionMeta;
  operations: EditOperation[];
  exclusions: ExclusionMarker[];
}

/** Aggregate stats computed from a session, shown in the playback UI. */
export interface SessionStats {
  totalDurationMs: number;
  totalKeystrokes: number;
  totalPasteEvents: number;
  totalPastedChars: number;
  totalTypedChars: number;
  pastedCharRatio: number;
  longestIdleGapMs: number;
  averageMsBetweenEdits: number;
}
