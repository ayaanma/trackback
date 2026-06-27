import * as vscode from "vscode";
import { Recorder } from "./recorder";
import { StatusIndicator } from "./statusIndicator";
import { ensureConsent } from "./consent";
import {
  deleteSession,
  ensureSessionsDir,
  listSessionsForFile,
  readSession,
} from "./storage";
import { PlaybackPanel } from "./playbackPanel";

// One Recorder per open document URI string. Kept simple for v1: a single
// global map rather than per-workspace isolation, since most users will
// only have one workspace open at a time anyway.
const recorders = new Map<string, Recorder>();
let statusIndicator: StatusIndicator;

export function activate(context: vscode.ExtensionContext): void {
  statusIndicator = new StatusIndicator();
  context.subscriptions.push({ dispose: () => statusIndicator.dispose() });

  context.subscriptions.push(
    vscode.commands.registerCommand("trackback.startRecording", () =>
      startRecording(context)
    ),
    vscode.commands.registerCommand("trackback.pauseRecording", () => pauseRecording()),
    vscode.commands.registerCommand("trackback.resumeRecording", () => resumeRecording()),
    vscode.commands.registerCommand("trackback.stopRecording", () => stopRecording()),
    vscode.commands.registerCommand("trackback.toggleRecording", () =>
      toggleRecording(context)
    ),
    vscode.commands.registerCommand("trackback.deleteSession", () => deleteSessionCmd()),
    vscode.commands.registerCommand("trackback.openPlayback", () =>
      openPlayback(context)
    ),
    vscode.commands.registerCommand("trackback.markExcludedRange", () =>
      markExcludedRange()
    ),
    vscode.commands.registerCommand("trackback.revealStoredFiles", () =>
      revealStoredFiles()
    )
  );

  // Keep the status bar in sync with whichever recorder corresponds to the
  // currently active editor, since each document has its own Recorder/state.
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      refreshStatusForEditor(editor);
    })
  );
}

/**
 * Reveals the folder containing this file's Trackback recordings in the
 * OS's native file explorer (Explorer on Windows, Finder on macOS, etc.).
 * Uses VS Code's built-in revealFileInOS command rather than shelling out,
 * since that's the standard, cross-platform way extensions do this.
 */
async function revealStoredFiles(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage("Open the recorded file before viewing its stored recordings.");
    return;
  }

  const workspaceFolder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
  if (!workspaceFolder) {
    vscode.window.showErrorMessage(
      "This file isn't inside an open workspace folder, so there's no recordings folder to show."
    );
    return;
  }

  const dirUri = await ensureSessionsDir(workspaceFolder);

  // revealFileInOS opens the OS file explorer and selects the given path.
  // Pointing it at the directory itself (rather than a specific file) opens
  // the folder with nothing pre-selected, which is the right behavior when
  // the user wants to browse all recordings rather than jump to one.
  await vscode.commands.executeCommand("revealFileInOS", dirUri);
}

function activeDocKey(): string | null {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return null;
  }
  return editor.document.uri.toString();
}

function refreshStatusForEditor(editor: vscode.TextEditor | undefined): void {
  if (!editor) {
    statusIndicator.setState("idle");
    return;
  }
  const recorder = recorders.get(editor.document.uri.toString());
  statusIndicator.setState(recorder ? recorder.currentState : "idle");
}

/**
 * Single entry point for the status bar click: behavior depends on the
 * current state of the active file's recorder, so one click always does the
 * "obvious next thing" rather than requiring the user to remember which
 * specific command to run.
 *   idle     -> start a new recording (after consent)
 *   recording -> stop and save
 *   paused    -> resume
 */
async function toggleRecording(context: vscode.ExtensionContext): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage("Open a file before toggling Trackback recording.");
    return;
  }

  const key = editor.document.uri.toString();
  const recorder = recorders.get(key);
  const state = recorder?.currentState ?? "idle";

  if (state === "idle") {
    await startRecording(context);
  } else if (state === "recording") {
    await stopRecording();
  } else if (state === "paused") {
    resumeRecording();
  }
}

async function startRecording(context: vscode.ExtensionContext): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage("Open a file before starting a Trackback recording.");
    return;
  }

  const key = editor.document.uri.toString();
  const existing = recorders.get(key);
  if (existing && existing.currentState !== "idle") {
    vscode.window.showInformationMessage("Trackback is already recording this file.");
    return;
  }

  const agreed = await ensureConsent(context);
  if (!agreed) {
    return;
  }

  const recorder = new Recorder(editor.document);
  recorder.onStateChange((state) => {
    if (vscode.window.activeTextEditor?.document.uri.toString() === key) {
      statusIndicator.setState(state);
    }
  });
  recorder.start();
  recorders.set(key, recorder);
  statusIndicator.setState("recording");

  vscode.window.showInformationMessage(
    `Trackback is now recording "${vscode.workspace.asRelativePath(editor.document.uri)}".`
  );
}

function pauseRecording(): void {
  const key = activeDocKey();
  if (!key) return;
  recorders.get(key)?.pause();
  refreshStatusForEditor(vscode.window.activeTextEditor);
}

function resumeRecording(): void {
  const key = activeDocKey();
  if (!key) return;
  recorders.get(key)?.resume();
  refreshStatusForEditor(vscode.window.activeTextEditor);
}

async function stopRecording(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;

  const key = editor.document.uri.toString();
  const recorder = recorders.get(key);
  if (!recorder || recorder.currentState === "idle") {
    vscode.window.showInformationMessage("Trackback is not currently recording this file.");
    return;
  }

  const workspaceFolder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
  if (!workspaceFolder) {
    vscode.window.showErrorMessage(
      "Trackback requires the file to be inside an open workspace folder to save a recording."
    );
    return;
  }

  const savedUri = await recorder.stopAndSave(workspaceFolder);
  recorders.delete(key);
  statusIndicator.setState("idle");

  if (savedUri) {
    vscode.window.showInformationMessage(
      `Trackback recording saved (${recorder.operationCount} operations).`
    );
  }
}

async function deleteSessionCmd(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;

  const workspaceFolder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
  if (!workspaceFolder) return;

  const filePath = vscode.workspace.asRelativePath(editor.document.uri, false);
  const sessions = await listSessionsForFile(workspaceFolder, filePath);

  if (sessions.length === 0) {
    vscode.window.showInformationMessage("No Trackback recordings found for this file.");
    return;
  }

  const confirm = await vscode.window.showWarningMessage(
    `Delete ${sessions.length} Trackback recording(s) for this file? This cannot be undone.`,
    { modal: true },
    "Delete"
  );

  if (confirm !== "Delete") return;

  for (const uri of sessions) {
    await deleteSession(uri);
  }

  vscode.window.showInformationMessage("Trackback recordings deleted.");
}

async function openPlayback(context: vscode.ExtensionContext): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage("Open the recorded file before opening playback.");
    return;
  }

  const workspaceFolder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
  if (!workspaceFolder) return;

  const filePath = vscode.workspace.asRelativePath(editor.document.uri, false);
  const sessionUris = await listSessionsForFile(workspaceFolder, filePath);

  if (sessionUris.length === 0) {
    vscode.window.showInformationMessage("No Trackback recordings found for this file yet.");
    return;
  }

  // Session selection (a single recording, or all of them combined) now
  // happens inside the playback panel itself via its own picker, rather than
  // a QuickPick shown before the panel opens. This lets the user switch
  // between recordings, or between a single session and the combined view,
  // without closing and reopening playback each time.
  const sessions = await Promise.all(sessionUris.map((uri) => readSession(uri)));
  PlaybackPanel.show(context.extensionUri, workspaceFolder, filePath, sessions);
}

function markExcludedRange(): void {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;

  const key = editor.document.uri.toString();
  const recorder = recorders.get(key);
  if (!recorder || recorder.currentState === "idle") {
    vscode.window.showInformationMessage(
      "Start a Trackback recording before marking an excluded range."
    );
    return;
  }

  // v1 simplification: exclude everything recorded so far in this session up
  // to "now," rather than trying to map the current text selection back to a
  // historical seq range (which is ambiguous once the buffer has changed
  // shape many times). This is a coarser tool than ideal, documented as a
  // known limitation for a future version.
  recorder.excludeRange(0, recorder.operationCount - 1, "user-marked exclusion");
  vscode.window.showInformationMessage(
    "Marked all operations recorded so far in this session as excluded. " +
      "Their text will be redacted when the recording is saved."
  );
}

export function deactivate(): void {
  recorders.clear();
}
