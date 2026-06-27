import { EditOperation, ExclusionMarker } from "./types";

export interface TextDiff {
  rangeStart: number;
  rangeEnd: number;
  insertedText: string;
}

/**
 * Returns the single replacement that transforms `before` into `after`.
 * Using the document's final text makes recording reliable even when VS Code
 * reports several content changes whose offsets all refer to the same
 * pre-change document.
 */
export function calculateTextDiff(before: string, after: string): TextDiff | null {
  if (before === after) {
    return null;
  }

  let prefixLength = 0;
  const sharedLength = Math.min(before.length, after.length);
  while (
    prefixLength < sharedLength &&
    before.charCodeAt(prefixLength) === after.charCodeAt(prefixLength)
  ) {
    prefixLength++;
  }

  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (
    beforeEnd > prefixLength &&
    afterEnd > prefixLength &&
    before.charCodeAt(beforeEnd - 1) === after.charCodeAt(afterEnd - 1)
  ) {
    beforeEnd--;
    afterEnd--;
  }

  return {
    rangeStart: prefixLength,
    rangeEnd: beforeEnd,
    insertedText: after.slice(prefixLength, afterEnd),
  };
}

/** Builds a stable, filesystem-safe session id from a file path and the current time. */
export function newSessionId(filePath: string): string {
  const lastSlash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  const baseName = lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath;
  const safeName = baseName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${safeName}__${stamp}`;
}

/**
 * Redacts the text content of excluded operations before they are persisted.
 * We keep the operation's shape (timestamps, lengths, kind) intact so stats
 * and the timeline remain accurate, but replace the actual characters with a
 * placeholder so excluded content is never written to disk in recoverable form.
 */
export function redactExcludedOperations(
  operations: EditOperation[],
  exclusions: ExclusionMarker[]
): EditOperation[] {
  if (exclusions.length === 0) {
    return operations;
  }

  return operations.map((op) => {
    const isExcluded = exclusions.some(
      (ex) => op.seq >= ex.seqStart && op.seq <= ex.seqEnd
    );
    if (!isExcluded) {
      return op;
    }
    return {
      ...op,
      // Preserve whitespace so redacting a multi-line edit does not collapse
      // the whole section into one very long horizontal row. Non-whitespace
      // characters remain length-preserving so later operation offsets still
      // replay correctly.
      insertedText: op.insertedText.replace(/\S/g, "\u2588"),
      excluded: true,
    };
  });
}
