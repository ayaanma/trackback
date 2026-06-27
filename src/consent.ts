import * as vscode from "vscode";

const CONSENT_SHOWN_KEY = "trackback.consentShown";

/**
 * Shows a one-time (per global state) explainer describing exactly what
 * Trackback records, before the first recording session ever starts.
 * Returns true if the user agreed to proceed, false if they cancelled.
 *
 * This is intentionally a blocking modal, not a passive notification toast,
 * since the whole point is that a student should not be able to miss it.
 */
export async function ensureConsent(context: vscode.ExtensionContext): Promise<boolean> {
  const alreadyShown = context.globalState.get<boolean>(CONSENT_SHOWN_KEY, false);

  const message =
    "Trackback will record every text change in this file (inserts, deletes, " +
    "and pastes) with timestamps, starting now. This includes text you later " +
    "delete or undo. Nothing is recorded until you click Start, nothing leaves " +
    "this machine, and you can pause, exclude a range, or delete the whole " +
    "recording at any time from the Command Palette.";

  const proceedLabel = "Start Recording";
  const cancelLabel = "Cancel";

  const choice = await vscode.window.showWarningMessage(
    message,
    { modal: true },
    proceedLabel,
    cancelLabel
  );

  if (choice === proceedLabel) {
    if (!alreadyShown) {
      await context.globalState.update(CONSENT_SHOWN_KEY, true);
    }
    return true;
  }

  return false;
}
