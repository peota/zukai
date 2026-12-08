/**
 * The Interface size: the webview's own zoom, as a browser's, so text,
 * spacing, icons and every embedded view (CodeMirror, Excalidraw, pdf.js,
 * the terminal) scale together and keep their coordinates right.
 */
import { getCurrentWebview } from "@tauri-apps/api/webview";

export async function applyUiScale(scale: number): Promise<void> {
  try {
    await getCurrentWebview().setZoom(scale);
  } catch (err) {
    console.error("interface size", err);
  }
}
