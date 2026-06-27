import * as vscode from "vscode";
import { SessionData } from "./types";
import { computeStats, reconstructTextAt, combineSessions } from "./stats";
import {
  listAllRecordedFiles,
  listSessionsForFile,
  readSession,
} from "./storage";

/** Messages the webview can send back to the extension host. */
type InboundMessage =
  | { type: "requestFileList" }
  | { type: "selectFile"; filePath: string }
  | { type: "selectSession"; filePath: string; sessionId: string | "combined" };

export class PlaybackPanel {
  public static currentPanel: PlaybackPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];
  private recordingsWatcher: vscode.FileSystemWatcher | undefined;
  private refreshTimer: NodeJS.Timeout | undefined;
  private currentFilePath: string;
  private selectedSessionId: string | "combined" = "combined";

  public static show(
    extensionUri: vscode.Uri,
    workspaceFolder: vscode.WorkspaceFolder,
    filePath: string,
    sessions: SessionData[]
  ): void {
    const column = vscode.ViewColumn.Beside;

    if (PlaybackPanel.currentPanel) {
      PlaybackPanel.currentPanel.panel.reveal(column);
      PlaybackPanel.currentPanel.showFile(workspaceFolder, filePath, sessions);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "trackbackPlayback",
      `Trackback Playback: ${filePath}`,
      column,
      { enableScripts: true, retainContextWhenHidden: true }
    );

    PlaybackPanel.currentPanel = new PlaybackPanel(panel, workspaceFolder, filePath, sessions);
  }

  private workspaceFolder: vscode.WorkspaceFolder;

  private constructor(
    panel: vscode.WebviewPanel,
    workspaceFolder: vscode.WorkspaceFolder,
    filePath: string,
    sessions: SessionData[]
  ) {
    this.panel = panel;
    this.workspaceFolder = workspaceFolder;
    this.currentFilePath = filePath;
    this.watchRecordingsFolder();

    this.panel.webview.onDidReceiveMessage(
      (msg: InboundMessage) => this.handleMessage(msg),
      null,
      this.disposables
    );

    this.showFile(workspaceFolder, filePath, sessions);

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
  }

  /** Switches the panel to show a (possibly different) file's sessions,
   * defaulting to the combined view if there's more than one session. */
  private showFile(
    workspaceFolder: vscode.WorkspaceFolder,
    filePath: string,
    sessions: SessionData[]
  ): void {
    const workspaceChanged =
      this.workspaceFolder.uri.toString() !== workspaceFolder.uri.toString();
    this.workspaceFolder = workspaceFolder;
    this.currentFilePath = filePath;
    this.selectedSessionId = sessions.length > 1 ? "combined" : sessions[0]?.meta.sessionId ?? "combined";
    if (workspaceChanged) {
      this.watchRecordingsFolder();
    }
    this.panel.title = `Trackback Playback: ${filePath}`;

    const initialSelection: SessionData[] = sessions;
    this.render(filePath, sessions, initialSelection);
  }

  private async handleMessage(msg: InboundMessage): Promise<void> {
    if (msg.type === "requestFileList") {
      const files = await listAllRecordedFiles(this.workspaceFolder);
      this.panel.webview.postMessage({ type: "fileList", files });
      return;
    }

    if (msg.type === "selectFile") {
      const sessionUris = await listSessionsForFile(this.workspaceFolder, msg.filePath);
      const sessions = await Promise.all(sessionUris.map((u) => readSession(u)));
      this.showFile(this.workspaceFolder, msg.filePath, sessions);
      return;
    }

    if (msg.type === "selectSession") {
      const sessionUris = await listSessionsForFile(this.workspaceFolder, msg.filePath);
      const allSessions = await Promise.all(sessionUris.map((u) => readSession(u)));
      const selected =
        msg.sessionId === "combined"
          ? allSessions
          : allSessions.filter((s) => s.meta.sessionId === msg.sessionId);
      this.render(msg.filePath, allSessions, selected);
      return;
    }
  }

  /**
   * Renders the panel for a given file. `allSessions` is the full set of
   * recordings available for this file (used to populate the session
   * picker); `selectedSessions` is what's actually being played back right
   * now (either one session, or all of them combined).
   */
  private render(
    filePath: string,
    allSessions: SessionData[],
    selectedSessions: SessionData[]
  ): void {
    this.currentFilePath = filePath;
    this.selectedSessionId =
      selectedSessions.length === 1 ? selectedSessions[0].meta.sessionId : "combined";
    const isCombined = selectedSessions.length > 1;
    const combined = combineSessions(selectedSessions);
    const stats = computeStats(combined.operations);
    this.panel.webview.html = this.renderHtml(
      filePath,
      allSessions,
      selectedSessions,
      combined,
      isCombined,
      stats
    );
  }

  private renderHtml(
    filePath: string,
    allSessions: SessionData[],
    selectedSessions: SessionData[],
    combined: ReturnType<typeof combineSessions>,
    isCombined: boolean,
    stats: ReturnType<typeof computeStats>
  ): string {
    const operationsJson = JSON.stringify(combined.operations);
    const boundariesJson = JSON.stringify(combined.boundaries);
    const sessionListJson = JSON.stringify(
      allSessions
        .slice()
        .sort((a, b) => a.meta.startedAt - b.meta.startedAt)
        .map((s) => ({
          sessionId: s.meta.sessionId,
          startedAt: s.meta.startedAt,
          operationCount: s.operations.length,
        }))
    );
    const selectedSessionId =
      selectedSessions.length === 1 ? selectedSessions[0].meta.sessionId : "combined";
    const nonce = getNonce();

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<style>
  body {
    font-family: var(--vscode-font-family);
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    padding: 16px;
  }
  #stats {
    display: flex;
    gap: 24px;
    flex-wrap: wrap;
    margin-bottom: 12px;
    font-size: 12px;
    opacity: 0.85;
  }
  #stats div span { display: block; font-size: 16px; font-weight: 600; opacity: 1; }
  #scrubberRow {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 12px;
  }
  #scrubber { flex: 1; }
  #playBtn {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border: none;
    padding: 6px 14px;
    border-radius: 4px;
    cursor: pointer;
  }
  #playBtn:hover { background: var(--vscode-button-hoverBackground); }
  #code {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-family: var(--vscode-editor-font-family);
    font-size: var(--vscode-editor-font-size);
    background: var(--vscode-textCodeBlock-background);
    border: 1px solid var(--vscode-widget-border);
    border-radius: 4px;
    padding: 12px;
    overflow: auto;
    max-height: 60vh;
    min-height: 200px;
  }
  #timeLabel { font-size: 12px; opacity: 0.7; min-width: 90px; text-align: right; }
  .paste-flash { background: rgba(255, 99, 99, 0.25); }

  #pickerRow {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 12px;
    font-size: 12px;
  }
  #pickerRow label { opacity: 0.75; }
  select {
    background: var(--vscode-dropdown-background);
    color: var(--vscode-dropdown-foreground);
    border: 1px solid var(--vscode-dropdown-border);
    border-radius: 4px;
    padding: 4px 8px;
  }
  #scrubberWrap {
    position: relative;
    flex: 1;
  }
  #scrubber {
    width: 100%;
  }
  .boundaryMarker {
    position: absolute;
    top: 0;
    width: 2px;
    height: 16px;
    background: var(--vscode-charts-orange, orange);
    pointer-events: none;
  }
  #combinedNote {
    font-size: 11px;
    opacity: 0.7;
    margin-bottom: 8px;
    display: none;
  }
  #combinedNote.visible { display: block; }
</style>
</head>
<body>
  <div id="pickerRow">
    <label for="fileSelect">File</label>
    <select id="fileSelect"></select>
    <label for="sessionSelect">Recording</label>
    <select id="sessionSelect"></select>
  </div>

  <div id="combinedNote">
    Combined view stitches every recording for this file together in chronological order.
    At each orange session boundary, playback synchronizes to the file snapshot captured
    when that recording began.
  </div>

  <div id="stats">
    <div>Typed chars<span id="statTyped"></span></div>
    <div>Pasted chars<span id="statPasted"></span></div>
    <div>Paste events<span id="statPasteEvents"></span></div>
    <div>Pasted ratio<span id="statRatio"></span></div>
    <div>Duration<span id="statDuration"></span></div>
    <div>Longest pause<span id="statGap"></span></div>
  </div>

  <div id="scrubberRow">
    <button id="playBtn">▶ Play</button>
    <div id="scrubberWrap">
      <input id="scrubber" type="range" min="0" max="0" value="0" />
    </div>
    <span id="timeLabel">0:00</span>
  </div>

  <pre id="code"></pre>

  <script nonce="${nonce}">
    const vscodeApi = acquireVsCodeApi();
    const currentFilePath = ${JSON.stringify(filePath)};
    const sessionList = ${sessionListJson}; // [{ sessionId, startedAt, operationCount }]
    const selectedSessionId = ${JSON.stringify(selectedSessionId)};
    const boundaries = ${boundariesJson};
    const ops = ${operationsJson};
    const isCombined = ${isCombined ? "true" : "false"};
    const maxSeq = ops.length > 0 ? ops[ops.length - 1].seq : 0;

    const scrubber = document.getElementById('scrubber');
    const scrubberWrap = document.getElementById('scrubberWrap');
    const codeEl = document.getElementById('code');
    const timeLabel = document.getElementById('timeLabel');
    const playBtn = document.getElementById('playBtn');
    const fileSelect = document.getElementById('fileSelect');
    const sessionSelect = document.getElementById('sessionSelect');
    const combinedNote = document.getElementById('combinedNote');

    scrubber.max = String(maxSeq);
    combinedNote.classList.toggle('visible', isCombined);

    // --- Session picker (this file's recordings + a Combined option) ---
    function populateSessionSelect() {
      sessionSelect.innerHTML = '';
      if (sessionList.length > 1) {
        const combinedOpt = document.createElement('option');
        combinedOpt.value = 'combined';
        combinedOpt.textContent = 'Combined (' + sessionList.length + ' recordings)';
        sessionSelect.appendChild(combinedOpt);
      }
      for (const s of sessionList) {
        const opt = document.createElement('option');
        opt.value = s.sessionId;
        const when = new Date(s.startedAt).toLocaleString();
        opt.textContent = when + ' (' + s.operationCount + ' ops)';
        sessionSelect.appendChild(opt);
      }
      sessionSelect.value = selectedSessionId;
    }
    populateSessionSelect();

    sessionSelect.addEventListener('change', () => {
      vscodeApi.postMessage({
        type: 'selectSession',
        filePath: currentFilePath,
        sessionId: sessionSelect.value,
      });
    });

    // --- File picker (every file in this workspace with recordings) ---
    function populateFileSelect(files) {
      fileSelect.innerHTML = '';
      for (const f of files) {
        const opt = document.createElement('option');
        opt.value = f.filePath;
        opt.textContent = f.filePath;
        fileSelect.appendChild(opt);
      }
      fileSelect.value = currentFilePath;
    }

    fileSelect.addEventListener('change', () => {
      vscodeApi.postMessage({ type: 'selectFile', filePath: fileSelect.value });
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg.type === 'fileList') {
        populateFileSelect(msg.files);
      }
    });

    vscodeApi.postMessage({ type: 'requestFileList' });

    // --- Session boundary markers on the scrubber ---
    function renderBoundaryMarkers() {
      scrubberWrap.querySelectorAll('.boundaryMarker').forEach((el) => el.remove());
      if (!isCombined || boundaries.length <= 1 || maxSeq === 0) return;
      for (const b of boundaries) {
        if (b.startSeq === 0) continue; // skip the very first session's own start
        const marker = document.createElement('div');
        marker.className = 'boundaryMarker';
        const pct = (b.startSeq / maxSeq) * 100;
        marker.style.left = 'calc(' + pct + '% - 1px)';
        scrubberWrap.appendChild(marker);
      }
    }
    renderBoundaryMarkers();

    function reconstructTextAt(uptoSeqInclusive) {
      let buffer = '';
      for (const op of ops) {
        if (op.seq > uptoSeqInclusive) break;
        const before = buffer.slice(0, op.rangeStart);
        const after = buffer.slice(op.rangeEnd);
        buffer = before + op.insertedText + after;
      }
      return buffer;
    }

    function compactRedactions(text) {
      // Keep redaction obvious without filling the panel with hundreds of
      // identical blocks. This is display-only; replay offsets still use the
      // original length-preserving text.
      return text.replace(/\u2588{9,}/g, '\u2588\u2588\u2588\u2588\u2026');
    }

    function formatMs(ms) {
      const totalSec = Math.floor(ms / 1000);
      const m = Math.floor(totalSec / 60);
      const s = totalSec % 60;
      return m + ':' + String(s).padStart(2, '0');
    }

    function render(seq) {
      codeEl.textContent = compactRedactions(reconstructTextAt(seq));
      const op = ops.find(o => o.seq === seq) || ops[ops.length - 1];
      timeLabel.textContent = op ? formatMs(op.t) : '0:00';
    }

    scrubber.addEventListener('input', () => {
      stopPlayback();
      render(Number(scrubber.value));
    });

    let playInterval = null;
    function stopPlayback() {
      if (playInterval) {
        clearInterval(playInterval);
        playInterval = null;
        playBtn.textContent = '▶ Play';
      }
    }

    playBtn.addEventListener('click', () => {
      if (playInterval) {
        stopPlayback();
        return;
      }
      // If we're already at (or past) the end, clicking Play should restart
      // from the beginning rather than silently doing nothing, since the
      // first tick of the interval would immediately exceed maxSeq and stop.
      if (Number(scrubber.value) >= maxSeq) {
        scrubber.value = '0';
        render(0);
      }
      playBtn.textContent = '⏸ Pause';
      playInterval = setInterval(() => {
        const next = Number(scrubber.value) + 1;
        if (next > maxSeq) {
          stopPlayback();
          return;
        }
        scrubber.value = String(next);
        render(next);
      }, 30);
    });

    // Stats
    document.getElementById('statTyped').textContent = ${stats.totalTypedChars};
    document.getElementById('statPasted').textContent = ${stats.totalPastedChars};
    document.getElementById('statPasteEvents').textContent = ${stats.totalPasteEvents};
    document.getElementById('statRatio').textContent =
      ${(stats.pastedCharRatio * 100).toFixed(1)} + '%';
    document.getElementById('statDuration').textContent = formatMs(${stats.totalDurationMs});
    document.getElementById('statGap').textContent = formatMs(${stats.longestIdleGapMs});

    render(0);
  </script>
</body>
</html>`;
  }

  private dispose(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.recordingsWatcher?.dispose();
    PlaybackPanel.currentPanel = undefined;
    this.disposables.forEach((d) => d.dispose());
  }

  private watchRecordingsFolder(): void {
    this.recordingsWatcher?.dispose();
    const pattern = new vscode.RelativePattern(
      this.workspaceFolder,
      ".vscode/trackback-sessions/*.json"
    );
    this.recordingsWatcher = vscode.workspace.createFileSystemWatcher(pattern);
    this.recordingsWatcher.onDidCreate(() => this.scheduleRefresh());
    this.recordingsWatcher.onDidChange(() => this.scheduleRefresh());
    this.recordingsWatcher.onDidDelete(() => this.scheduleRefresh());
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refresh();
    }, 150);
  }

  private async refresh(): Promise<void> {
    const sessionUris = await listSessionsForFile(
      this.workspaceFolder,
      this.currentFilePath
    );
    const sessions = await Promise.all(sessionUris.map((uri) => readSession(uri)));
    const selected =
      this.selectedSessionId === "combined"
        ? sessions
        : sessions.filter((session) => session.meta.sessionId === this.selectedSessionId);

    // If the selected recording was deleted, fall back to the current combined
    // history instead of leaving the panel blank.
    this.render(
      this.currentFilePath,
      sessions,
      selected.length > 0 ? selected : sessions
    );
  }
}

function getNonce(): string {
  let text = "";
  const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
