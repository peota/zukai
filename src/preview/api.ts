import { invoke } from "@tauri-apps/api/core";

/** A running local preview site for a Preview root. */
export interface PreviewSite {
  url: string;
  origin: string;
  root: string | null;
  refused: string | null;
}

/** A saved File by path, or a Scratchpad Tab by id. */
export type PreviewTarget = { path: string } | { scratchpad: string };

/** Starts (or reuses) the site serving a Tab's page; errors are `FileError`. */
export const previewOpen = (target: PreviewTarget): Promise<PreviewSite> =>
  invoke<PreviewSite>("preview_open", { ...target });

/** Sets the unsaved text the site serves for the page; `null` clears it. */
export const previewOverlay = (
  target: PreviewTarget,
  text: string | null,
): Promise<void> => invoke<void>("preview_overlay", { ...target, text });
