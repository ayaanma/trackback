# Trackback - Replay your VS Code editing history.

Record how a code file was actually written, then play it back like a video,
with a video-style history of every edit.

## What this is for

This is a "show your work" tool. It records every text change in a file (typed
characters, pastes, deletes) with timestamps, stored locally, and lets you scrub
through the history afterward. It's designed for students who want to prove how
they wrote something, and for instructors who want to look at the raw timeline
themselves rather than trust an automated verdict.

## What it can and can't tell you

**It can show you:**
- Large blocks of text appearing in a single paste event
- Unusually uniform typing with no pauses, corrections, or false starts
- The overall shape of how a file was built up over a session
- The composition of a file in terms of pasted vs. typed characters

**It cannot tell you:**
- Whether someone read AI-generated code off a second screen and typed it in
  by hand. That produces a normal keystroke signal that looks just like
  organic typing, because it is.
- Whether someone pasted in small deliberate chunks specifically to avoid
  triggering the paste heuristic.

## Commands

| Command | Description |
|---|---|
| `Trackback: Start Recording This File` | Begin logging edits to the active file |
| `Trackback: Pause Recording` | Temporarily stop logging |
| `Trackback: Resume Recording` | Resume after a pause |
| `Trackback: Stop Recording` | End the session and save it to disk |
| `Trackback: Toggle Recording (Start/Stop/Resume)` | One command that does the right next thing based on current state. This is what clicking the status bar item runs. |
| `Trackback: Open Playback` | Open the scrubber view for a saved session |
| `Trackback: Exclude Current Selection From Recording` | Redact recorded text so far in this session |
| `Trackback: Delete Recording For This File` | Permanently delete saved sessions |
| `Trackback: Reveal Stored Recordings in File Explorer` | Open the `.vscode/trackback-sessions/` folder in Windows Explorer / Finder / etc. |

The status bar item (bottom left) shows current state and toggles recording
on click: idle → starts a new recording (after consent), recording → stops
and saves, paused → resumes. Use `Trackback: Open Playback` from the Command
Palette to view recordings instead.

## Privacy

- Recording starts only when you explicitly run `Trackback: Start Recording This File`, after a consent dialog explaining exactly what will be captured.
- Nothing is sent over the network. Recordings are written to `.vscode/trackback-sessions/` inside your workspace folder, as plain JSON.
- A status bar item is visible at all times recording is active, so it's never silent or hidden.
- `Trackback: Pause Recording` stops logging entirely while paused; paused time is a real gap in the log, not a soft toggle that still records behind the scenes.
- `Trackback: Exclude Current Selection From Recording` redacts the text of operations recorded so far in the current session (replaced with block
  characters) while preserving their timestamps, so stats stay accurate without keeping the actual content.
- `Trackback: Delete Recording For This File` permanently deletes all saved sessions for the active file.

## Playback panel

Opening playback will give you two pickers at the top:

- **File**: switch between any file in the workspace that has recordings,
  without closing the panel.
- **Recording**: pick a single session, or **Combined**, which stitches
  every recording for that file together in chronological order into one
  continuous scrubber. Orange marks on the scrubber show where one recording
  ends and the next begins.

At each session boundary, combined playback synchronizes to the file snapshot
captured when that recording began. This prevents unchanged lines from being
duplicated when recordings are stitched together.

An open playback panel automatically refreshes when a recording is saved,
changed, or deleted.


## Project layout

```
src/
  types.ts           Data model (EditOperation, SessionData, etc.)
  heuristics.ts       Paste/typed/autocomplete classification
  sessionUtils.ts     Pure functions (no vscode dependency, unit-testable)
  storage.ts          Reading/writing session JSON via vscode.workspace.fs
  recorder.ts         Listens to onDidChangeTextDocument, builds the log
  stats.ts            Aggregate stats + replay/reconstruction logic
  playbackPanel.ts     Webview with the video-style scrubber
  statusIndicator.ts   Status bar "Recording" indicator
  consent.ts           First-run consent modal
  extension.ts         Entry point, wires commands together
```

## Known limitations

- **No tamper-evidence.** The JSON log is plain and editable.
- **One recorder per document, no multi-window sync.** If the same file is
  open in two windows, only the editor that started recording will log
  changes made in that window.
