import { EditOperation, SessionData, SessionStats } from "./types";

export function computeStats(operations: EditOperation[]): SessionStats {
  if (operations.length === 0) {
    return {
      totalDurationMs: 0,
      totalKeystrokes: 0,
      totalPasteEvents: 0,
      totalPastedChars: 0,
      totalTypedChars: 0,
      pastedCharRatio: 0,
      longestIdleGapMs: 0,
      averageMsBetweenEdits: 0,
    };
  }

  let totalKeystrokes = 0;
  let totalPasteEvents = 0;
  let totalPastedChars = 0;
  let totalTypedChars = 0;
  let longestIdleGapMs = 0;
  let prevT = operations[0].t;
  let gapSum = 0;

  for (const op of operations) {
    if (op.kind === "typed") {
      totalKeystrokes += 1;
      totalTypedChars += op.insertedText.length;
    } else if (op.kind === "paste") {
      totalPasteEvents += 1;
      totalPastedChars += op.insertedText.length;
    }

    const gap = op.t - prevT;
    if (gap > longestIdleGapMs) {
      longestIdleGapMs = gap;
    }
    gapSum += gap;
    prevT = op.t;
  }

  const totalChars = totalPastedChars + totalTypedChars;
  const pastedCharRatio = totalChars === 0 ? 0 : totalPastedChars / totalChars;
  const averageMsBetweenEdits = operations.length > 1 ? gapSum / (operations.length - 1) : 0;
  const totalDurationMs = operations[operations.length - 1].t - operations[0].t;

  return {
    totalDurationMs,
    totalKeystrokes,
    totalPasteEvents,
    totalPastedChars,
    totalTypedChars,
    pastedCharRatio,
    longestIdleGapMs,
    averageMsBetweenEdits,
  };
}

/**
 * Reconstructs the document text as it existed immediately after operation
 * index `uptoSeqInclusive`. This is the core "replay" function: it applies
 * each insert/delete operation in order against a growing string buffer.
 *
 * Note: rangeStart/rangeEnd are offsets into the document *as it existed
 * right before that specific operation was applied*, since that's what
 * VS Code's change event reports. Replaying in seq order naturally
 * reproduces the correct buffer state at each step.
 */
export function reconstructTextAt(
  operations: EditOperation[],
  uptoSeqInclusive: number
): string {
  let buffer = "";

  for (const op of operations) {
    if (op.seq > uptoSeqInclusive) {
      break;
    }
    const before = buffer.slice(0, op.rangeStart);
    const after = buffer.slice(op.rangeEnd);
    buffer = before + op.insertedText + after;
  }

  return buffer;
}

/** A boundary marker showing where one session ends and the next begins,
 * once multiple sessions have been stitched into a single combined timeline. */
export interface SessionBoundary {
  /** The seq of the first operation belonging to this session in the combined log. */
  startSeq: number;
  sessionId: string;
  startedAt: number;
  /** How many operations this session contributed to the combined log. */
  operationCount: number;
}

export interface CombinedSession {
  operations: EditOperation[];
  boundaries: SessionBoundary[];
}

/**
 * Stitches multiple recording sessions for the same file into one
 * continuous operation timeline, ordered by each session's startedAt time.
 *
 * Each session replays in its own document coordinate system and begins with
 * the file state captured when recording started. At a session boundary we
 * therefore replace the combined buffer with that session's first replayed
 * state. Appending offsets or snapshots would duplicate text that was merely
 * present at the start of the next recording.
 *
 * seq numbers are renumbered sequentially across the whole combined log so
 * the existing scrubber/replay code (which just walks seq in order) works
 * unmodified. Timestamps (`t`) are similarly offset so the combined timeline
 * is monotonically increasing across session boundaries, with each new
 * session's clock starting right where the previous one's left off.
 */
export function combineSessions(sessions: SessionData[]): CombinedSession {
  const sorted = [...sessions].sort((a, b) => a.meta.startedAt - b.meta.startedAt);

  const combinedOps: EditOperation[] = [];
  const boundaries: SessionBoundary[] = [];

  let seqCounter = 0;
  let tOffset = 0;
  let combinedBuffer = "";

  for (const session of sorted) {
    boundaries.push({
      startSeq: seqCounter,
      sessionId: session.meta.sessionId,
      startedAt: session.meta.startedAt,
      operationCount: session.operations.length,
    });

    for (let index = 0; index < session.operations.length; index++) {
      const op = session.operations[index];
      const combinedOp: EditOperation =
        index === 0
          ? {
              ...op,
              seq: seqCounter++,
              t: tOffset + op.t,
              rangeStart: 0,
              rangeEnd: combinedBuffer.length,
              insertedText: reconstructTextAt(session.operations, op.seq),
              deletedLength: combinedBuffer.length,
            }
          : {
              ...op,
              seq: seqCounter++,
              t: tOffset + op.t,
            };

      combinedOps.push(combinedOp);
      combinedBuffer =
        combinedBuffer.slice(0, combinedOp.rangeStart) +
        combinedOp.insertedText +
        combinedBuffer.slice(combinedOp.rangeEnd);
    }

    const lastOpInSession = session.operations[session.operations.length - 1];
    tOffset += lastOpInSession ? lastOpInSession.t : 0;
    // Add a small gap so the combined timeline visibly separates sessions
    // rather than two sessions' final/first timestamps colliding.
    tOffset += 1;
  }

  return { operations: combinedOps, boundaries };
}
