import * as vscode from "vscode";
import { RecorderState } from "./recorder";

/**
 * A persistent, always-visible status bar item reflecting recording state.
 * This exists specifically so recording is never silent: anyone looking at
 * the editor (the student, or someone looking over their shoulder) can see
 * at a glance whether Trackback is active.
 */
export class StatusIndicator {
  private readonly item: vscode.StatusBarItem;

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.item.command = "trackback.toggleRecording";
    this.setState("idle");
    this.item.show();
  }

  setState(state: RecorderState): void {
    switch (state) {
      case "recording":
        this.item.text = "$(circle-filled) Trackback: Recording";
        this.item.tooltip = "Trackback is recording edits to this file. Click to stop and save.";
        this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.prominentBackground");
        break;
      case "paused":
        this.item.text = "$(debug-pause) Trackback: Paused";
        this.item.tooltip = "Trackback recording is paused. Click to resume.";
        this.item.backgroundColor = undefined;
        break;
      case "idle":
      default:
        this.item.text = "$(circle-outline) Trackback: Off";
        this.item.tooltip = "Trackback is not recording this file. Click to start recording.";
        this.item.backgroundColor = undefined;
        break;
    }
  }

  dispose(): void {
    this.item.dispose();
  }
}
