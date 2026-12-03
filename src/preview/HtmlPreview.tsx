import { useEffect, useRef, useState } from "react";
import { asFileError } from "../app/files/context";
import { detectPlatform, matchShortcut } from "../app/shortcuts";
import type { TextFeed } from "../markdown/MarkdownPreview";
import type { TabState } from "../model/types";
import {
  previewOpen,
  previewOverlay,
  type PreviewSite,
  type PreviewTarget,
} from "./api";

export interface HtmlPreviewProps {
  tab: TabState;
  /** Edits reach the page through its overlay (useOverlays), not here. */
  feed: TextFeed;
  loadContent(id: string): Promise<string>;
  /** The Tab's site once it's open; null when it closes or changes. */
  onSite(id: string, site: PreviewSite | null): void;
  /** A link or popup the page opened: open it in the system browser. */
  onOpenLink(url: string): void;
}

/** The frame's sandbox: no popups (the system browser opens them) and no top navigation. */
export const PREVIEW_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-modals";

type Opened =
  | { key: string; site: PreviewSite }
  /** `missing`: the page's file (or its granted folder) is gone. */
  | { key: string; error: string; missing: boolean };

const platform = detectPlatform();

/** Keeps only the fields a forwarded key may carry. */
function keyInit(d: Record<string, unknown>): KeyboardEventInit {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    key: str(d.key),
    code: str(d.code),
    ctrlKey: d.ctrlKey === true,
    metaKey: d.metaKey === true,
    altKey: d.altKey === true,
    shiftKey: d.shiftKey === true,
    bubbles: true,
    cancelable: true,
  };
}

/**
 * Commands a page never runs, even with a real keypress: quitting, and
 * whatever can start a process (a Terminal, an agent, git for the Git panel).
 */
const REFUSED: ReadonlySet<string> = new Set([
  "quit",
  "newTerminal",
  "toggleTerminal",
  "agentMenu",
  "toggleGit",
]);

/**
 * True while the user is acting in Zukai right now: the window is focused
 * and a keypress or click is fresh. Where the WebView has no
 * `navigator.userActivation`, focus alone has to do.
 */
function userGesture(): boolean {
  const ua = (
    navigator as Navigator & { userActivation?: { isActive: boolean } }
  ).userActivation;
  return document.hasFocus() && (ua ? ua.isActive : true);
}

/** A web URL the system browser may open; anything else (javascript:, file:, …) is null. */
function webUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * An HTML Tab's page, served by its Preview root's local site in a
 * sandboxed frame. The site reloads it as the Tab (or a File it loads)
 * changes; the frame's Zukai shortcuts and popups come back by postMessage.
 */
export function HtmlPreview({
  tab,
  loadContent,
  onSite,
  onOpenLink,
}: HtmlPreviewProps) {
  const id = tab.id;
  const path = tab.file?.path ?? null;
  const key = `${id}\n${path ?? ""}`;
  /** The File is gone from disk: nothing to serve until it's back. */
  const missing = tab.file?.held === "missing";
  const [opened, setOpened] = useState<Opened | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  // The latest callbacks, without reopening the site when they change.
  const report = useRef(onSite);
  const open = useRef(onOpenLink);
  useEffect(() => {
    report.current = onSite;
    open.current = onOpenLink;
  });

  useEffect(() => {
    if (missing) return;
    let live = true;
    const target: PreviewTarget = path ? { path } : { scratchpad: id };
    // A Scratchpad's page is empty until its text is pushed: push it first,
    // so the frame never loads before it.
    const ready = path
      ? Promise.resolve()
      : loadContent(id)
          .then((text) => previewOverlay(target, text))
          .catch(() => {});
    void ready
      .then(() => previewOpen(target))
      .then(
        (site) => {
          if (!live) return;
          setOpened({ key, site });
          report.current(id, site);
        },
        (err: unknown) => {
          if (!live) return;
          const e = asFileError(err);
          // A Library File whose folder is gone is no longer granted.
          setOpened({
            key,
            error: e.message,
            missing: e.kind === "not_granted",
          });
        },
      );
    return () => {
      live = false;
      report.current(id, null);
    };
  }, [id, path, key, missing, loadContent]);

  const current = opened?.key === key ? opened : null;
  const site = current && "site" in current ? current.site : null;

  useEffect(() => {
    if (!site) return;
    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (e.origin !== site.origin || !win || e.source !== win) return;
      const d: unknown = e.data;
      if (typeof d !== "object" || d === null) return;
      const msg = d as Record<string, unknown>;
      if (msg.zukai === "key") {
        // The page's own scripts share its origin and can post this with no
        // keypress: a real forwarded press has the focused window's frame
        // focused and a fresh gesture. Quit and process-starting commands
        // are never taken from a page.
        if (!userGesture() || document.activeElement !== frame.current) return;
        const key = new KeyboardEvent("keydown", keyInit(msg));
        const type = matchShortcut(key, platform)?.type;
        if (type && REFUSED.has(type)) return;
        // The App's own keydown handler runs it as if pressed in Zukai.
        window.dispatchEvent(key);
      } else if (msg.zukai === "open") {
        // A popup needs a real click or keypress too.
        if (!userGesture()) return;
        const url = webUrl(msg.url);
        if (url) open.current(url);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [site]);

  if (missing || (current && "error" in current && current.missing)) {
    return (
      <div className="flex size-full items-center justify-center bg-editor px-6 text-center text-ui-sm text-muted">
        <p>This page's file is missing.</p>
      </div>
    );
  }
  if (current && "error" in current) {
    return (
      <div className="flex size-full flex-col items-center justify-center gap-1 bg-editor px-6 text-center text-ui-sm text-muted">
        <p className="font-medium text-text">Can't start the preview</p>
        <p>{current.error}</p>
      </div>
    );
  }
  if (!site) return <div className="size-full bg-editor" />;
  return (
    <div className="flex size-full flex-col bg-editor">
      {site.refused && (
        <p className="shrink-0 border-b border-hairline px-3 py-1.5 text-ui-sm text-muted">
          Local files aren't loaded from {site.refused}. Move the page into its
          own folder to preview it with its files.
        </p>
      )}
      <iframe
        ref={frame}
        title="HTML preview"
        src={site.url}
        sandbox={PREVIEW_SANDBOX}
        onLoad={() => setLoadedSrc(site.url)}
        // Hidden until the first page paints: no white flash in the dark theme.
        className={
          "min-h-0 w-full flex-1 border-0" +
          (loadedSrc === site.url ? "" : " invisible")
        }
      />
    </div>
  );
}
