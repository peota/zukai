import { useEffect, useRef, useState } from "react";
import {
  Compartment,
  EditorState,
  Prec,
  type Extension,
} from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import type { DiffLayout } from "../../model/settings";
import type { DiffTarget } from "../../model/types";
import { Radios } from "../../ui/Radios";
import { languageOf } from "../../files/paths";
import { loadLanguage } from "../../editor/languages";
import { zukaiTheme } from "../../editor/theme";
import { readDisk } from "../../app/files/context";
import { listenSafely } from "../../app/useLibrary";
import { logError } from "../../app/workspaceEffects";
import { onLibraryChanged } from "../../library/api";
import { isUnder } from "../../ui/libraryEntries";
import { asGitError, gitHeadFile, type HeadFile } from "../api";
import { errorCopy } from "../messages";
import { joinRel } from "../paths";
import { DIFF_MAX_BYTES, normalizeEol } from "./diffText";

/** How long a burst of disk changes in the folder settles before a re-read. */
export const REFRESH_DEBOUNCE_MS = 300;

/** Narrower than this, two columns are too cramped: the diff shows inline. */
export const SPLIT_MIN_WIDTH = 640;

const LAYOUTS: { id: DiffLayout; label: string }[] = [
  { id: "split", label: "Side by side" },
  { id: "unified", label: "Inline" },
];

export interface DiffPaneProps {
  target: DiffTarget;
  /** The editor's text size in px. */
  fontSize: number;
  /** Opens the real File (an absolute path) in a normal Tab. */
  onOpenFile(path: string): void;
  /** Both sides are read again whenever this changes (the folder's git status). */
  refreshKey?: unknown;
  /** Side by side (the default) or inline. */
  layout?: DiffLayout;
  onLayout?(layout: DiffLayout): void;
  /** A new value focuses the pane's text (the app's "back to the editor"). */
  focusSignal?: number;
}

/** What the pane shows. */
type Shown =
  | { kind: "loading" }
  | { kind: "binary" }
  | { kind: "tooLarge" }
  | { kind: "same" }
  | { kind: "diff"; original: string; modified: string }
  | { kind: "failed"; message: string };

/** One side: its text (empty when it doesn't exist), or why there is none. */
type Side = { kind: "text"; text: string } | { kind: "binary" | "tooLarge" };

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

const textSide = (text: string): Side =>
  // Each UTF-16 unit is at most 3 bytes: most texts need no count.
  text.length * 3 > DIFF_MAX_BYTES && utf8Bytes(text) > DIFF_MAX_BYTES
    ? { kind: "tooLarge" }
    : { kind: "text", text: normalizeEol(text) };

function headSide(h: HeadFile): Side {
  if (h.kind === "missing") return { kind: "text", text: "" };
  if (h.kind === "text") return textSide(h.text);
  return { kind: h.kind };
}

/**
 * The committed File: at the old path of a rename, or at the new one once
 * the rename is committed (the old path is then gone from HEAD).
 */
async function readHead(t: DiffTarget): Promise<HeadFile> {
  if (t.status === "renamed" && t.oldPath) {
    const old = await gitHeadFile(t.folder, t.oldPath);
    if (old.kind !== "missing") return old;
  }
  return gitHeadFile(t.folder, t.path);
}

/** The committed side (at the old path of a rename) and the disk's. */
async function readBoth(
  t: DiffTarget,
): Promise<{ shown: Shown; onDisk: boolean }> {
  const diskPath = joinRel(t.folder, t.path);
  const [head, disk] = await Promise.all([
    readHead(t).then(
      (h) => ({ ok: true as const, side: headSide(h) }),
      (err: unknown) => ({ ok: false as const, err }),
    ),
    readDisk(diskPath),
  ]);
  const onDisk = disk.kind !== "missing";
  const done = (shown: Shown) => ({ shown, onDisk });
  if (!head.ok) {
    return done({ kind: "failed", message: errorCopy(asGitError(head.err)) });
  }
  let after: Side;
  if (disk.kind === "missing") {
    after = { kind: "text", text: "" };
  } else if (disk.kind === "failed") {
    if (disk.err.kind !== "too_large") {
      const name = t.path.slice(t.path.lastIndexOf("/") + 1);
      return done({
        kind: "failed",
        message: `Can't read ${name}: ${disk.err.message}`,
      });
    }
    after = { kind: "tooLarge" };
  } else {
    after = disk.read.readable ? textSide(disk.read.text) : { kind: "binary" };
  }
  const before = head.side;
  if (before.kind === "binary" || after.kind === "binary") {
    return done({ kind: "binary" });
  }
  if (before.kind !== "text" || after.kind !== "text") {
    return done({ kind: "tooLarge" });
  }
  return done(
    before.text === after.text
      ? { kind: "same" }
      : { kind: "diff", original: before.text, modified: after.text },
  );
}

const sameShown = (a: Shown, b: Shown) =>
  a.kind === b.kind &&
  (a.kind !== "diff" ||
    (b.kind === "diff" &&
      a.original === b.original &&
      a.modified === b.modified)) &&
  (a.kind !== "failed" || (b.kind === "failed" && a.message === b.message));

const fontSizeExt = (px: number): Extension =>
  Prec.highest(EditorView.theme({ "&": { fontSize: `${px}px` } }));

/**
 * A diff Tab's area: the File's last commit against its text on disk,
 * read-only, side by side (as VS Code) or inline, under a bar with the
 * layout switch and Open file. Binary, too large and unchanged Files show
 * one line instead.
 */
export function DiffPane({
  target,
  fontSize,
  onOpenFile,
  refreshKey,
  layout = "split",
  onLayout,
  focusSignal,
}: DiffPaneProps) {
  const { folder, path, oldPath, status } = target;
  const [shown, setShown] = useState<Shown>({ kind: "loading" });
  /** Whether the File was on disk at the last read (Open file needs it). */
  const [onDisk, setOnDisk] = useState(status !== "deleted");
  /** Bumped by a (settled) disk change in the folder. */
  const [diskSeq, setDiskSeq] = useState(0);

  useEffect(() => {
    let stale = false;
    void readBoth({ folder, path, oldPath, status }).then(
      ({ shown: next, onDisk: found }) => {
        if (stale) return;
        setOnDisk(found);
        setShown((prev) => (sameShown(prev, next) ? prev : next));
      },
    );
    return () => {
      stale = true;
    };
  }, [folder, path, oldPath, status, refreshKey, diskSeq]);

  useEffect(() => {
    let timer: number | undefined;
    const off = listenSafely(
      () =>
        onLibraryChanged((e) => {
          if (!e.dirs.some((d) => d === folder || isUnder(d, folder))) return;
          window.clearTimeout(timer);
          timer = window.setTimeout(
            () => setDiskSeq((n) => n + 1),
            REFRESH_DEBOUNCE_MS,
          );
        }),
      "listen library changes for a diff",
    );
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [folder]);

  /** The File's Language, as its text Tab would have it (plain on failure). */
  const [language, setLanguage] = useState<{
    path: string;
    ext: Extension;
  } | null>(null);
  useEffect(() => {
    let live = true;
    loadLanguage(languageOf(path))
      .catch((err: unknown) => {
        logError("load diff language")(err);
        return [];
      })
      .then((ext) => {
        if (live) setLanguage({ path, ext });
      });
    return () => {
      live = false;
    };
  }, [path]);
  const langExt = language?.path === path ? language.ext : null;

  /** The pane is too narrow for two columns (unknown until measured). */
  const [narrow, setNarrow] = useState(false);
  const pane = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = pane.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w > 0) setNarrow(w < SPLIT_MIN_WIDTH);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const host = useRef<HTMLDivElement>(null);
  /** The shown editors: one inline, the last commit's and the disk's side by side. */
  const views = useRef<EditorView[]>([]);
  // Back to the diff (a panel closed, say): its changed side, else the pane.
  const seenFocus = useRef(focusSignal);
  useEffect(() => {
    if (focusSignal === undefined || focusSignal === seenFocus.current) return;
    seenFocus.current = focusSignal;
    const sides = pane.current?.querySelectorAll<HTMLElement>(".cm-content");
    const side = sides?.[sides.length - 1];
    (side ?? pane.current)?.focus({ preventScroll: true });
  }, [focusSignal]);
  const fontSizeRef = useRef(fontSize);
  const scrollTop = useRef(0);
  const [sizeSlot] = useState(() => new Compartment());
  const original = shown.kind === "diff" ? shown.original : null;
  const modified = shown.kind === "diff" ? shown.modified : null;
  const wholeFile = original === "" || modified === "";
  // A whole File added or deleted would leave one column empty: inline.
  const split = layout === "split" && !wholeFile && !narrow;
  useEffect(() => {
    if (original === null || modified === null || !langExt || !host.current) {
      return;
    }
    const base = [
      EditorState.readOnly.of(true),
      zukaiTheme,
      sizeSlot.of(fontSizeExt(fontSizeRef.current)),
      langExt,
    ];
    const collapseUnchanged = { margin: 3, minSize: 4 };
    let scroller: HTMLElement;
    let destroy: () => void;
    if (split) {
      // Each side numbers its own lines, and wraps: a column is half a Tab,
      // and two side scrollbars would drift apart.
      const side = [...base, lineNumbers(), EditorView.lineWrapping];
      const m = new MergeView({
        parent: host.current,
        a: { doc: original, extensions: side },
        b: { doc: modified, extensions: side },
        collapseUnchanged,
      });
      views.current = [m.a, m.b];
      // The pair scrolls as one, in the merge view's own box.
      scroller = m.dom;
      destroy = () => m.destroy();
    } else {
      const v = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc: modified,
          extensions: [
            ...base,
            unifiedMergeView({
              original,
              mergeControls: false,
              // A whole File added or deleted has no words to compare: its
              // lines' ground says it, without a block on every line.
              highlightChanges: !wholeFile,
              collapseUnchanged,
            }),
          ],
        }),
      });
      views.current = [v];
      scroller = v.scrollDOM;
      destroy = () => v.destroy();
    }
    // A new text or layout rebuilds the view: it stays where the reader was.
    scroller.scrollTop = scrollTop.current;
    return () => {
      scrollTop.current = scroller.scrollTop;
      destroy();
      views.current = [];
    };
  }, [original, modified, wholeFile, split, langExt, sizeSlot]);

  useEffect(() => {
    if (fontSizeRef.current === fontSize) return;
    fontSizeRef.current = fontSize;
    for (const v of views.current) {
      v.dispatch({ effects: sizeSlot.reconfigure(fontSizeExt(fontSize)) });
    }
  }, [fontSize, sizeSlot]);

  const message =
    shown.kind === "binary"
      ? "Binary file changed"
      : shown.kind === "tooLarge"
        ? "Too large to show (over 1 MB)"
        : shown.kind === "same"
          ? "No changes since the last commit."
          : shown.kind === "failed"
            ? shown.message
            : null;

  return (
    <div
      ref={pane}
      tabIndex={-1}
      className="flex size-full flex-col outline-none"
    >
      <div className="flex h-9 shrink-0 select-none items-center gap-3 border-b border-hairline px-4 text-ui text-muted">
        <span className="min-w-0 flex-1 truncate" title={path}>
          {path}
        </span>
        {shown.kind === "diff" && onLayout && !wholeFile && !narrow && (
          <div className="shrink-0 text-ui-sm">
            <Radios
              label="Diff layout"
              value={layout}
              options={LAYOUTS}
              onChange={onLayout}
            />
          </div>
        )}
        {onDisk && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => onOpenFile(joinRel(folder, path))}
            className="shrink-0 rounded-[6px] bg-bar-btn-bg px-2.5 py-1 text-ui-sm font-medium text-text shadow-[0_0_0_1px_var(--z-bar-btn-ring)] hover:bg-bar-btn-hover"
          >
            Open file
          </button>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        {shown.kind === "diff" ? (
          <div
            ref={host}
            data-layout={split ? "split" : "unified"}
            className="z-diff size-full"
          />
        ) : message !== null ? (
          <div className="grid size-full select-none place-items-center px-6 text-center text-ui text-muted">
            {message}
          </div>
        ) : null}
      </div>
    </div>
  );
}
