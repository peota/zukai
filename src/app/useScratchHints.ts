import { useCallback, useEffect, useRef, useState } from "react";
import { firstLineHint } from "../model/scratchpads";
import type { TabState } from "../model/types";

/** How long typing settles before the sidebar's hint follows it. */
const HINT_DELAY_MS = 250;

/** A Text Scratchpad: the only Tabs the Scratchpads list shows a hint for. */
export const isTextScratchpad = (t: TabState) => !t.file && t.kind === "text";

export interface ScratchHints {
  /** Each open Text Scratchpad's first line, by Tab id ("" when blank). */
  hints: Readonly<Record<string, string>>;
  /** The Tab's text changed; its hint follows once typing settles. */
  touch(id: string, text: string): void;
}

/**
 * First-line hints for the sidebar's Scratchpads list. Each Text
 * Scratchpad's text is read once through `read`, then followed through
 * `touch` as it's edited.
 */
export function useScratchHints(
  ready: boolean,
  tabs: readonly TabState[],
  read: (id: string) => Promise<string>,
): ScratchHints {
  const [hints, setHints] = useState<Readonly<Record<string, string>>>({});
  /** Tabs whose text was asked for already (or edited since). */
  const asked = useRef(new Set<string>());

  const put = useCallback((entries: [string, string][]) => {
    setHints((prev) => {
      let next: Record<string, string> | null = null;
      for (const [id, text] of entries) {
        const h = firstLineHint(text);
        if ((next ?? prev)[id] === h) continue;
        next ??= { ...prev };
        next[id] = h;
      }
      return next ?? prev;
    });
  }, []);

  // One key per set of Text Scratchpads, so typing doesn't re-run the read.
  const key = tabs
    .filter(isTextScratchpad)
    .map((t) => t.id)
    .join("\n");
  useEffect(() => {
    if (!ready) return;
    const ids = key ? key.split("\n") : [];
    for (const id of ids) {
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      read(id).then(
        (text) => put([[id, text]]),
        () => asked.current.delete(id),
      );
    }
  }, [ready, key, read, put]);

  const pending = useRef(new Map<string, string>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const touch = useCallback(
    (id: string, text: string) => {
      asked.current.add(id);
      pending.current.set(id, text);
      if (timer.current !== undefined) return;
      timer.current = setTimeout(() => {
        timer.current = undefined;
        const entries = [...pending.current];
        pending.current.clear();
        put(entries);
      }, HINT_DELAY_MS);
    },
    [put],
  );
  useEffect(() => () => clearTimeout(timer.current), []);

  return { hints, touch };
}
