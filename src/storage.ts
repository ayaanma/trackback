import * as vscode from "vscode";
import { SessionData } from "./types";

// Pure, vscode-free helpers live in sessionUtils.ts so they can be unit
// tested with plain node, without spinning up the extension host. Re-exported
// here so the rest of the extension can keep importing everything from
// storage.ts as a single module.
export {
  calculateTextDiff,
  newSessionId,
  redactExcludedOperations,
} from "./sessionUtils";

const STORAGE_SUBDIR_PARTS = [".vscode", "trackback-sessions"];

/** Resolves the on-disk folder where session files live for a given workspace folder. */
function sessionsDirUri(workspaceFolder: vscode.WorkspaceFolder): vscode.Uri {
  return vscode.Uri.joinPath(workspaceFolder.uri, ...STORAGE_SUBDIR_PARTS);
}

/** Builds a stable, filesystem-safe filename for a session. */
function sessionFileName(sessionId: string): string {
  return `${sessionId}.json`;
}

export async function ensureSessionsDir(
  workspaceFolder: vscode.WorkspaceFolder
): Promise<vscode.Uri> {
  const dir = sessionsDirUri(workspaceFolder);
  try {
    await vscode.workspace.fs.createDirectory(dir);
  } catch (err) {
    // createDirectory is idempotent in VS Code's fs API for already-existing
    // dirs, but we swallow defensively in case of a race with another window.
  }
  return dir;
}

export async function writeSession(
  workspaceFolder: vscode.WorkspaceFolder,
  data: SessionData
): Promise<vscode.Uri> {
  const dir = await ensureSessionsDir(workspaceFolder);
  const fileUri = vscode.Uri.joinPath(dir, sessionFileName(data.meta.sessionId));
  const bytes = Buffer.from(JSON.stringify(data, null, 2), "utf8");
  await vscode.workspace.fs.writeFile(fileUri, bytes);
  return fileUri;
}

export async function readSession(fileUri: vscode.Uri): Promise<SessionData> {
  const bytes = await vscode.workspace.fs.readFile(fileUri);
  const text = Buffer.from(bytes).toString("utf8");
  return JSON.parse(text) as SessionData;
}

export async function deleteSession(fileUri: vscode.Uri): Promise<void> {
  await vscode.workspace.fs.delete(fileUri, { useTrash: false });
}

export async function listSessionsForFile(
  workspaceFolder: vscode.WorkspaceFolder,
  filePath: string
): Promise<vscode.Uri[]> {
  const dir = await ensureSessionsDir(workspaceFolder);
  const entries = await vscode.workspace.fs.readDirectory(dir);
  const matches: vscode.Uri[] = [];

  for (const [name] of entries) {
    if (!name.endsWith(".json")) {
      continue;
    }
    const fileUri = vscode.Uri.joinPath(dir, name);
    try {
      const data = await readSession(fileUri);
      if (data.meta.filePath === filePath) {
        matches.push(fileUri);
      }
    } catch {
      // Skip unreadable/corrupt session files rather than failing the whole list.
    }
  }

  return matches;
}

/** Summary of one recorded file, for populating the in-panel file picker. */
export interface RecordedFileSummary {
  filePath: string;
  sessionCount: number;
}

/**
 * Lists every distinct file that has at least one Trackback recording in
 * this workspace folder, with a count of sessions for each. Used to power
 * the "choose a different file" picker inside the playback panel, so users
 * don't need to close playback and reopen a different file in the editor
 * just to browse its history.
 */
export async function listAllRecordedFiles(
  workspaceFolder: vscode.WorkspaceFolder
): Promise<RecordedFileSummary[]> {
  const dir = await ensureSessionsDir(workspaceFolder);
  const entries = await vscode.workspace.fs.readDirectory(dir);
  const countsByFile = new Map<string, number>();

  for (const [name] of entries) {
    if (!name.endsWith(".json")) {
      continue;
    }
    const fileUri = vscode.Uri.joinPath(dir, name);
    try {
      const data = await readSession(fileUri);
      const prev = countsByFile.get(data.meta.filePath) ?? 0;
      countsByFile.set(data.meta.filePath, prev + 1);
    } catch {
      // Skip unreadable/corrupt session files.
    }
  }

  return Array.from(countsByFile.entries())
    .map(([filePath, sessionCount]) => ({ filePath, sessionCount }))
    .sort((a, b) => a.filePath.localeCompare(b.filePath));
}
