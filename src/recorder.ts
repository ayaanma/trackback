import * as vscode from "vscode";
import { EditOperation, ExclusionMarker, SessionData, SessionMeta } from "./types";
import { classifyOperation, looksLikeSnippetExpansion } from "./heuristics";
import {
  calculateTextDiff,
  newSessionId,
  redactExcludedOperations,
  writeSession,
} from "./storage";

export type RecorderState = "idle" | "recording" | "paused";

/**
 * Records edits to a single document into an in-memory operation log, and
 * flushes it to disk on save/stop. One Recorder instance tracks one file.
 */
export class Recorder {
  private state: RecorderState = "idle";
  private operations: EditOperation[] = [];
  private exclusions: ExclusionMarker[] = [];
  private seqCounter = 0;
  private sessionStartMs = 0;
  private lastOperationWallClockMs: number | null = null;
  private meta: SessionMeta | null = null;
  private changeListener: vscode.Disposable | null = null;
  private lastDocumentText = "";

  private readonly onStateChangeEmitter = new vscode.EventEmitter<RecorderState>();
  public readonly onStateChange = this.onStateChangeEmitter.event;

  constructor(private readonly document: vscode.TextDocument) {}

  get currentState(): RecorderState {
    return this.state;
  }

  get operationCount(): number {
    return this.operations.length;
  }

  start(): void {
    if (this.state !== "idle") {
      return;
    }

    const sessionId = newSessionId(this.document.uri.fsPath);
    this.sessionStartMs = Date.now();
    this.meta = {
      sessionId,
      filePath: vscode.workspace.asRelativePath(this.document.uri, false),
      startedAt: this.sessionStartMs,
      endedAt: null,
      startEpochMs: this.sessionStartMs,
      languageId: this.document.languageId,
      formatVersion: 1,
    };

    this.operations = [];
    this.exclusions = [];
    this.seqCounter = 0;
    this.lastOperationWallClockMs = null;
    this.lastDocumentText = this.document.getText();

    // Playback needs the state that subsequent VS Code offsets are based on.
    // Without this baseline, editing a non-empty file (especially Select All
    // followed by Delete) applies operations to an empty buffer and corrupts
    // every operation that follows.
    if (this.lastDocumentText.length > 0) {
      this.operations.push({
        seq: this.seqCounter++,
        t: 0,
        rangeStart: 0,
        rangeEnd: 0,
        insertedText: this.lastDocumentText,
        deletedLength: 0,
        kind: "external",
        excluded: false,
      });
    }

    this.changeListener = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() !== this.document.uri.toString()) {
        return;
      }
      this.handleChangeEvent(e);
    });

    this.setState("recording");
  }

  pause(): void {
    if (this.state !== "recording") {
      return;
    }
    this.setState("paused");
  }

  resume(): void {
    if (this.state !== "paused") {
      return;
    }
    this.recordCurrentDocumentState();
    this.setState("recording");
  }

  /** Marks a seq range (e.g. derived from the user's current selection at time
   * of invocation) as excluded from the persisted log. */
  excludeRange(seqStart: number, seqEnd: number, reason?: string): void {
    this.exclusions.push({ seqStart, seqEnd, reason, createdAt: Date.now() });
  }

  async stopAndSave(
    workspaceFolder: vscode.WorkspaceFolder
  ): Promise<vscode.Uri | null> {
    if (this.state === "idle" || !this.meta) {
      return null;
    }

    this.changeListener?.dispose();
    this.changeListener = null;

    this.meta.endedAt = Date.now();

    const redacted = redactExcludedOperations(this.operations, this.exclusions);
    const data: SessionData = {
      meta: this.meta,
      operations: redacted,
      exclusions: this.exclusions,
    };

    const fileUri = await writeSession(workspaceFolder, data);

    this.setState("idle");
    return fileUri;
  }

  discard(): void {
    this.changeListener?.dispose();
    this.changeListener = null;
    this.operations = [];
    this.exclusions = [];
    this.meta = null;
    this.setState("idle");
  }

  private handleChangeEvent(e: vscode.TextDocumentChangeEvent): void {
    if (this.state !== "recording") {
      // While paused, we deliberately drop events rather than queueing them,
      // since "paused" is meant to mean "not recorded at all," not "recorded
      // but hidden later." That distinction matters for the privacy story:
      // pausing should be a real, verifiable gap in the log, not a soft toggle.
      this.lastDocumentText = e.document.getText();
      return;
    }

    if (e.contentChanges.length === 0) {
      return;
    }

    this.recordCurrentDocumentState(e);
  }

  private recordCurrentDocumentState(e?: vscode.TextDocumentChangeEvent): void {
    const currentText = this.document.getText();
    const diff = calculateTextDiff(this.lastDocumentText, currentText);
    this.lastDocumentText = currentText;
    if (!diff) {
      return;
    }

    const now = Date.now();
    const msSinceLast =
      this.lastOperationWallClockMs === null ? null : now - this.lastOperationWallClockMs;

    {
      const isExternal = e?.reason === vscode.TextDocumentChangeReason.Undo
        ? false
        : false; // Placeholder seam: vscode.TextDocumentChangeReason currently
                  // distinguishes Undo/Redo only; external-disk changes arrive
                  // via a different event (onDidChangeTextDocument still fires,
                  // but typically after a workspace.fs write outside the editor).
                  // We keep this explicit rather than guessing silently.

      const kind = classifyOperation({
        insertedText: diff.insertedText,
        deletedLength: diff.rangeEnd - diff.rangeStart,
        msSinceLastOperation: msSinceLast,
        isLikelySnippetOrCompletion:
          e?.contentChanges.length === 1
            ? looksLikeSnippetExpansion(e.contentChanges[0])
            : false,
        isExternalChange: isExternal,
      });

      const op: EditOperation = {
        seq: this.seqCounter++,
        t: now - this.sessionStartMs,
        rangeStart: diff.rangeStart,
        rangeEnd: diff.rangeEnd,
        insertedText: diff.insertedText,
        deletedLength: diff.rangeEnd - diff.rangeStart,
        kind,
        excluded: false,
      };

      this.operations.push(op);
    }

    this.lastOperationWallClockMs = now;
  }

  private setState(next: RecorderState): void {
    this.state = next;
    this.onStateChangeEmitter.fire(next);
  }
}
