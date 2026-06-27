import * as vscode from "vscode";
import { EditOperation } from "./types";

/**
 * Heuristics for classifying a text-change event.
 *
 * IMPORTANT HONESTY NOTE (see README "Limitations" section for the full version):
 * These heuristics detect *paste-shaped* events. They cannot detect a human
 * who reads AI-generated text off a second screen and retypes it by hand,
 * since that produces a genuine keystroke-by-keystroke signal indistinguishable
 * from organic typing. This module should never be wired up to produce a
 * binary "cheated / didn't cheat" verdict. It only annotates operations so a
 * human reviewer can see the shape of how the file was built.
 */

/** Inserts at or below this length are treated as plausible single keystrokes,
 * since IME composition and ligatures can legitimately insert a few chars at once. */
const TYPED_CHAR_THRESHOLD = 3;

/** A multi-character insert that lands within this many ms of the previous
 * operation is more likely to be a real paste than, say, a slow multi-keystroke
 * snippet expansion that VS Code reports as separate events. */
const PASTE_BURST_WINDOW_MS = 50;

export interface ClassifyInput {
  insertedText: string;
  deletedLength: number;
  msSinceLastOperation: number | null;
  /** True if VS Code's change-reason metadata indicates a completion/snippet,
   * when available. Not all VS Code versions expose this reliably, so it's
   * treated as a hint, not a guarantee. */
  isLikelySnippetOrCompletion: boolean;
  /** True if this change event did not originate from the visible editor at
   * all (e.g. file changed on disk by a formatter, git, or another process). */
  isExternalChange: boolean;
}

export function classifyOperation(input: ClassifyInput): EditOperation["kind"] {
  if (input.isExternalChange) {
    return "external";
  }

  if (input.isLikelySnippetOrCompletion) {
    return "autocomplete";
  }

  const len = input.insertedText.length;

  if (len <= TYPED_CHAR_THRESHOLD) {
    return "typed";
  }

  // Multi-character insert. Distinguish "fast paste" from things like
  // multi-cursor edits or slow programmatic inserts by looking at how quickly
  // it landed relative to the previous operation. A real paste tends to
  // arrive as one atomic event regardless of length, so the length itself
  // is actually the dominant signal; the timing check mostly helps avoid
  // flagging things like "select all + retype" as paste.
  if (
    input.msSinceLastOperation === null ||
    input.msSinceLastOperation <= PASTE_BURST_WINDOW_MS ||
    len > TYPED_CHAR_THRESHOLD * 4
  ) {
    return "paste";
  }

  return "typed";
}

/**
 * Attempts to detect whether a given VS Code text document change event was
 * triggered by a completion/snippet acceptance. VS Code does not give
 * extensions a fully reliable signal for this, so we approximate: snippet
 * and completion insertions are usually a single contiguous change with no
 * preceding "ghost text" keystrokes, and they often coincide with a
 * selection that collapses to a cursor at the end of the inserted text.
 *
 * This is intentionally conservative (prefers false negatives) since
 * misclassifying a real paste as "autocomplete" would undercount paste
 * events, which matters more for this tool's purpose than the reverse.
 */
export function looksLikeSnippetExpansion(
  change: vscode.TextDocumentContentChangeEvent
): boolean {
  // Heuristic placeholder: VS Code 1.85+ does not expose a public, fully
  // reliable "this came from IntelliSense" flag on the change event itself.
  // We default to false here and rely on the length/timing heuristic in
  // classifyOperation. This function exists as the seam to improve later,
  // e.g. by correlating with vscode.window.onDidChangeTextEditorSelection
  // or completion provider hooks if VS Code's API expands.
  return false;
}
