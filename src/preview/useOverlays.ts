import { useEffect, useRef } from "react";
import type { TextFeed } from "../markdown/MarkdownPreview";
import { isTextKind, previewKind } from "../model/kinds";
import type { TabState } from "../model/types";
import { previewOverlay, type PreviewTarget } from "./api";

/** Typing pushes a Tab's unsaved text this long after the last keystroke. */
export const OVERLAY_DEBOUNCE_MS = 300;

/** What a Tab serves from its overlay now, or null when it serves nothing. */
function targetOf(
  tab: TabState,
  previewing: ReadonlySet<string>,
): PreviewTarget | null {
  if (!isTextKind(tab.kind)) return null;
  // A File's unsaved text matters only to a shown preview: with none, no
  // dirty File's text crosses IPC.
  if (tab.file) {
    return tab.file.unsaved && previewing.size > 0
      ? { path: tab.file.path }
      : null;
  }
  if (tab.diff) return null;
  return previewKind(tab, false) === "html" && previewing.has(tab.id)
    ? { scratchpad: tab.id }
    : null;
}

const keyOf = (t: PreviewTarget) =>
  "path" in t ? `path:${t.path}` : `scratchpad:${t.scratchpad}`;

interface Entry {
  /** Where its text is pushed while it's pushable. */
  target: PreviewTarget | null;
  /** A Scratchpad's page left on its site after its preview closed. */
  kept: PreviewTarget | null;
  timer?: ReturnType<typeof setTimeout>;
  /** The newest text from the feed, until it's pushed. */
  pending: string | null;
  /** Bumped by every feed text, so a slower loadContent can't win. */
  seq: number;
  off(): void;
}

/**
 * Pushes unsaved text of File Tabs (file.unsaved) while any HTML preview is
 * shown, and of HTML Scratchpads being previewed; clears when no longer
 * unsaved, closed, or (a File) when the last preview closes.
 *
 * `previewing` is the Tab ids in Split or Preview. `loadContent` gives a
 * Tab's text as it becomes pushable (a Tab just unsaved, a restored one, a
 * dirty File when the first preview opens, or a Scratchpad whose preview
 * just opened, which is empty until then).
 * Errors are dropped: a failed push only leaves the disk's text showing.
 */
export function useOverlays(
  tabs: TabState[],
  feed: TextFeed,
  previewing: Set<string>,
  loadContent: (id: string) => Promise<string>,
): void {
  const entries = useRef(new Map<string, Entry>());
  /** Each target's calls, in order, so a clear never overtakes a push. */
  const chains = useRef(new Map<string, Promise<void>>());
  /** The latest targets, for a timer that fires after a render. */
  const current = useRef(new Map<string, PreviewTarget | null>());

  useEffect(() => {
    const send = (target: PreviewTarget, text: string | null) => {
      const k = keyOf(target);
      const next = (chains.current.get(k) ?? Promise.resolve())
        .then(() => previewOverlay(target, text))
        .catch(() => {});
      chains.current.set(k, next);
      void next.then(() => {
        if (chains.current.get(k) === next) chains.current.delete(k);
      });
    };
    const map = entries.current;
    const seen = new Set<string>();
    for (const tab of tabs) {
      const id = tab.id;
      seen.add(id);
      const target = targetOf(tab, previewing);
      current.current.set(id, target);
      let e = map.get(id);
      if (!e) {
        const entry: Entry = {
          target: null,
          kept: null,
          pending: null,
          seq: 0,
          off() {},
        };
        entry.off = feed.subscribe(id, (text) => {
          entry.pending = text;
          entry.seq++;
          clearTimeout(entry.timer);
          entry.timer = setTimeout(() => {
            entry.timer = undefined;
            const now = current.current.get(id);
            const text = entry.pending;
            entry.pending = null;
            if (!now || text === null) return;
            entry.target = now;
            entry.kept = null;
            send(now, text);
          }, OVERLAY_DEBOUNCE_MS);
        });
        map.set(id, entry);
        e = entry;
      }
      const was = e.target;
      if (was && (!target || keyOf(was) !== keyOf(target))) {
        // Saved, reverted or moved: the disk (or the new path) serves now.
        // A Scratchpad keeps its page once its preview closes (Open in
        // browser may still show it); it goes when the Tab does.
        clearTimeout(e.timer);
        e.timer = undefined;
        e.pending = null;
        e.target = null;
        if (target || "path" in was) send(was, null);
        else e.kept = was;
      }
      if (target && !e.target && e.timer === undefined) {
        // Newly pushable with no edit on its way: push the text as it is.
        e.target = target;
        e.kept = null;
        const entry = e;
        const seq = entry.seq;
        void loadContent(id)
          .then((text) => {
            const now = current.current.get(id);
            if (entry.seq !== seq || !now || keyOf(now) !== keyOf(target))
              return;
            send(target, text);
          })
          .catch(() => {});
      }
    }
    for (const [id, e] of map) {
      if (seen.has(id)) continue;
      // Closed.
      clearTimeout(e.timer);
      e.off();
      const served = e.target ?? e.kept;
      if (served) send(served, null);
      map.delete(id);
      current.current.delete(id);
    }
  }, [tabs, feed, previewing, loadContent]);

  useEffect(() => {
    const map = entries.current;
    return () => {
      for (const e of map.values()) {
        clearTimeout(e.timer);
        e.off();
      }
      map.clear();
    };
  }, []);
}
