import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  EventBus,
  PDFFindController,
  PDFLinkService,
  PDFViewer,
} from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";

/** SPIKE: the bits of pdf.js's AnnotationEditorUIManager used here. */
interface UiManager {
  updateParams(type: number, value: unknown): void;
  undo(): void;
  redo(): void;
  commitOrRemove?(): void;
  unselectAll(): void;
  readonly hasSelection: boolean;
}
import { detectPlatform } from "../app/shortcuts";
import { isEditorTarget } from "../app/browserGuard";
import type { FindRequest } from "../find/findExtension";
import {
  EMPTY_PDF_FIND,
  PdfFindBar,
  type PdfFindState,
} from "../find/PdfFindBar";
import type { PdfInfo, PdfZoom, TabState } from "../model/types";
import { loadPdfjs, pdfAssetParams, type Pdfjs } from "./pdfjs";
import { pdfPositions, type PdfPosition } from "./positions";
import { MAX_ZOOM, MIN_ZOOM } from "./zoom";
import {
  AnnotateBar,
  HIGHLIGHT_COLORS,
  INK_COLORS,
  type Tool,
} from "./AnnotateBar";
import { writeFileBytes } from "../files/api";
import "./pdf.css";

export interface PdfHostProps {
  /** A PDF Tab (a File). */
  tab: TabState;
  /** The File's bytes, read by Rust under the grants. */
  readBytes(path: string): Promise<ArrayBuffer>;
  /** Bumped when the File changed on disk: read it again. */
  reloadSeq: number;
  /** Zoom and page keys are its own (default); off for an unfocused half. */
  keys?: boolean;
  /** The page, page count, zoom and size; null when nothing is shown. */
  onInfo?(info: PdfInfo | null): void;
  /** The error notice's "Open with default app". */
  onOpenDefault?(): void;
  /** Find in the PDF (the find bar comes with Find). */
  findRequest?: FindRequest | null;
  /** Go to a page (from the status bar); acted on when `seq` changes. */
  goToPage?: { page: number; seq: number } | null;
  /** Zoom (from the status bar); acted on when `seq` changes. */
  zoomRequest?: { zoom: PdfZoom; seq: number } | null;
}

type Position = Omit<PdfPosition, "updatedAt">;

interface Session {
  lib: Pdfjs["lib"];
  eventBus: EventBus;
  linkService: PDFLinkService;
  findController: PDFFindController;
  viewer: PDFViewer;
}

const KEY_STEP = 1.25;
const WHEEL_STEP = 1.1;
/**
 * pdf.js's fit-width margin (its SCROLLBAR_PADDING): a container no wider
 * than this would get a negative scale.
 */
const FIT_PADDING = 40;
/**
 * The fitted zoom never goes past 200%: in a wide window page width alone
 * would blow a portrait page up far past reading size.
 */
const MAX_FIT = 2;

/** Viewers showing the fitted zoom (not one the user chose). */
const fitting = new WeakMap<PDFViewer, boolean>();

/** Fit the page's width, up to MAX_FIT. */
function fitWidth(viewer: PDFViewer) {
  fitting.set(viewer, true);
  viewer.currentScaleValue = "page-width";
  if (viewer.currentScale > MAX_FIT) viewer.currentScale = MAX_FIT;
}

/** A zoom the user chose: kept as is, even when the window resizes. */
function setZoom(viewer: PDFViewer, zoom: number) {
  fitting.set(viewer, false);
  viewer.currentScale = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
}

/** A step in or out, fit width, or a scale: the keys' and the status bar's. */
function applyZoom(viewer: PDFViewer, zoom: PdfZoom) {
  if (zoom === "fit") fitWidth(viewer);
  else if (zoom === "in") setZoom(viewer, viewer.currentScale * KEY_STEP);
  else if (zoom === "out") setZoom(viewer, viewer.currentScale / KEY_STEP);
  else setZoom(viewer, zoom);
}

const TOO_LARGE = "Too large to show in Zukai.";
const PASSWORD = "This PDF is password-protected.";
const CANT_SHOW = "This file can't be shown as a PDF.";

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

function noticeFor(err: unknown): string {
  const e = err as { kind?: unknown; name?: unknown } | null;
  if (e?.kind === "too_large") return TOO_LARGE;
  if (e?.name === "PasswordException") return PASSWORD;
  return CANT_SHOW;
}

interface PageView {
  div?: HTMLElement;
  viewport?: {
    height: number;
    convertToPdfPoint(x: number, y: number): number[];
  };
}
const pageView = (viewer: PDFViewer, page: number) =>
  viewer.getPageView(page - 1) as PageView | undefined;

/**
 * Where the view is: the page at its top edge, how far down that page the
 * edge is (0–1), and the zoom. None while the container has no size (hidden),
 * where the scroll position means nothing.
 */
function positionOf(
  viewer: PDFViewer,
  container: HTMLElement,
): Position | null {
  const n = viewer.pagesCount;
  if (n < 1 || container.clientHeight <= 0) return null;
  const top = container.scrollTop;
  const div = (p: number) => pageView(viewer, p)?.div;
  // The viewer's current page is the most visible one; walk to the one at
  // the top edge.
  let page = clamp(viewer.currentPageNumber, 1, n);
  while (page > 1 && (div(page)?.offsetTop ?? 0) > top) page--;
  while (page < n) {
    const d = div(page);
    if (!d || d.offsetHeight <= 0 || d.offsetTop + d.offsetHeight > top) break;
    page++;
  }
  const d = div(page);
  const h = d?.offsetHeight ?? 0;
  return {
    page,
    offsetInPage: d && h > 0 ? clamp((top - d.offsetTop) / h, 0, 1) : 0,
    zoom: fitting.get(viewer)
      ? "fit-width"
      : clamp(viewer.currentScale, MIN_ZOOM, MAX_ZOOM),
  };
}

/** Shows `pos` (fit width when there is none), its page clamped. */
function restore(viewer: PDFViewer, pos: Position | null | undefined) {
  if (!pos || pos.zoom === "fit-width") fitWidth(viewer);
  else setZoom(viewer, pos.zoom);
  if (!pos) return;
  const pageNumber = clamp(pos.page, 1, viewer.pagesCount);
  const vp = pageView(viewer, pageNumber)?.viewport;
  // XYZ's top is in PDF units, which grow upward from the page's bottom.
  const top = vp
    ? vp.convertToPdfPoint(0, pos.offsetInPage * vp.height)[1]
    : null;
  viewer.scrollPageIntoView({
    pageNumber,
    destArray: [null, { name: "XYZ" }, null, top, null],
  });
}

const platform = detectPlatform();

/** A failed save, in a few words for the Save button's tooltip. */
function saveErrorText(err: unknown): string {
  const e = err as { kind?: unknown; message?: unknown } | null;
  if (e?.kind === "not_granted") return "Zukai has no access to this file";
  if (typeof e?.message === "string" && e.message) return e.message;
  if (typeof err === "string" && err) return err;
  return "the file couldn't be written";
}

/** Each PDF Tab's last search, by Tab id: in memory, like a text Tab's. */
const findStates = new Map<string, PdfFindState>();

/** pdf.js's match count, as its find events carry it. */
type MatchesCount = { current: number; total: number };

/** A field, an editable element or the editor: where Mod+- etc. aren't ours. */
function typesText(t: EventTarget | null): boolean {
  return (
    t instanceof Element &&
    (isEditorTarget(t) ||
      t.closest(
        "input, textarea, select, [contenteditable]:not([contenteditable='false'])",
      ) !== null)
  );
}

/**
 * A read-only PDF Tab: pdf.js's viewer (continuous scroll, lazy page
 * rendering, a text layer) in Zukai's colours, with no pdf.js toolbar. It
 * opens where the File was last left (the per-File position store) and keeps
 * that place across a reload from disk. Mod+= / Mod+- / Mod+0 and Mod+wheel
 * zoom; PageUp / PageDown / Home / End move through the pages.
 */
export function PdfHost({
  tab,
  readBytes,
  reloadSeq,
  keys = true,
  onInfo,
  onOpenDefault,
  findRequest,
  goToPage,
  zoomRequest,
}: PdfHostProps) {
  const path = tab.file?.path ?? "";
  const missing = tab.file?.held === "missing";
  const hostRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<Session | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The find bar, while open; `seq` remounts it for each opening. */
  const [find, setFind] = useState<{ seq: number } | null>(null);
  const [findCount, setFindCount] = useState<MatchesCount | null>(null);
  /** The viewer, for a request outside its effects (go to page). */
  const viewerRef = useRef<PDFViewer | null>(null);
  /** The shown document's position has been applied: saving may begin. */
  const restoredRef = useRef(false);
  /** The last position known for a path: what a reload restores. */
  const lastRef = useRef<{ path: string; pos: Position } | null>(null);
  /**
   * Reports and saves the shown document's page and zoom again: a zoom to
   * the scale it already has fires no scale event, yet may end fitting.
   */
  const zoomedRef = useRef<() => void>(() => {});
  // SPIKE: annotation state.
  const uiRef = useRef<UiManager | null>(null);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [hlColor, setHlColor] = useState(HIGHLIGHT_COLORS[0].hex);
  const [inkColor, setInkColor] = useState(INK_COLORS[1].hex);
  const [textColor, setTextColor] = useState(INK_COLORS[0].hex);
  const [thickness, setThickness] = useState(3);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** Bumped per editor manager (document) and per finished mode switch. */
  const [uiSeq, setUiSeq] = useState(0);
  const [modeSeq, setModeSeq] = useState(0);
  const toolRef = useRef(tool);
  const hlColorRef = useRef(hlColor);
  const onInfoRef = useRef(onInfo);
  useLayoutEffect(() => {
    toolRef.current = tool;
    hlColorRef.current = hlColor;
    onInfoRef.current = onInfo;
  });

  // pdf.js and one viewer for this Tab's life; documents come and go below.
  useEffect(() => {
    let live = true;
    /** Ends the viewer's own listeners (scroll, resize) with this Tab. */
    const teardown = new AbortController();
    loadPdfjs().then(
      ({ lib, viewer: v }) => {
        const container = containerRef.current;
        const inner = innerRef.current;
        if (!live || !container || !inner) return;
        // pdf.js can throw while it sets up (a webview without something it
        // needs): the notice then, not a blank Tab.
        try {
          const eventBus = new v.EventBus();
          const linkService = new v.PDFLinkService({ eventBus });
          // Web links stay inert; "Open with default app" is the way out.
          linkService.externalLinkEnabled = false;
          // Find (the find bar's "find" events); the viewer hands it each
          // document and draws its highlights in the text layer.
          const findController = new v.PDFFindController({
            eventBus,
            linkService,
          });
          const options: ConstructorParameters<typeof v.PDFViewer>[0] & {
            abortSignal: AbortSignal;
            enableHighlightFloatingButton: boolean;
          } = {
            container,
            viewer: inner,
            eventBus,
            linkService,
            findController,
            textLayerMode: 1, // TextLayerMode.ENABLE
            annotationMode: lib.AnnotationMode.ENABLE,
            // SPIKE: the annotation editors (highlight, ink, free text).
            annotationEditorMode: lib.AnnotationEditorType.NONE,
            annotationEditorHighlightColors: HIGHLIGHT_COLORS.map(
              (c) => `${c.name}=${c.hex}`,
            ).join(","),
            // Select text in any tool: a "Highlight" button appears on it.
            enableHighlightFloatingButton: true,
            // Not in pdf.js's typings, but read by its constructor.
            abortSignal: teardown.signal,
          };
          const viewer = new v.PDFViewer(options);
          // The Highlight button on a text selection sits in the text layer,
          // where Chromium's press starts a new selection: the click then
          // finds none to mark. Keep the press from touching the selection.
          container.addEventListener(
            "mousedown",
            (e) => {
              const t = e.target;
              if (
                t instanceof Element &&
                t.closest(".textLayer .editToolbar")
              ) {
                e.preventDefault();
              }
            },
            { capture: true, signal: teardown.signal },
          );
          linkService.setViewer(viewer);
          viewerRef.current = viewer;
          // Each document gets its own editor manager: put the tool back on
          // it (a reload after Save keeps the tool).
          eventBus.on(
            "annotationeditoruimanager",
            ({ uiManager }: { uiManager: UiManager }) => {
              uiRef.current = uiManager;
              setUiSeq((n) => n + 1);
            },
          );
          // pdf.js sets an editor's defaults up as its mode first opens, over
          // any sent before: send the tool's colour and thickness after.
          eventBus.on("annotationeditormodechanged", () =>
            setModeSeq((n) => n + 1),
          );
          // The Highlight button on a text selection, outside Highlight:
          // pdf.js asks its host for the mode and makes the mark once it's
          // on. The mark takes the default colour as it's made, before the
          // tool's colour is sent again, so set that first.
          eventBus.on(
            "showannotationeditorui",
            ({ mode }: { mode: number }) => {
              if (mode !== lib.AnnotationEditorType.HIGHLIGHT) return;
              const ui = uiRef.current;
              if (ui?.hasSelection) ui.unselectAll();
              ui?.updateParams(
                lib.AnnotationEditorParamsType.HIGHLIGHT_COLOR,
                hlColorRef.current,
              );
              setTool("highlight");
            },
          );
          setPdf({ lib, eventBus, linkService, findController, viewer });
        } catch (err) {
          console.error("set up pdf viewer", err);
          setNotice(CANT_SHOW);
        }
      },
      (err: unknown) => {
        console.error("load pdf.js", err);
        if (live) setNotice(CANT_SHOW);
      },
    );
    return () => {
      live = false;
      teardown.abort();
    };
  }, []);

  // Load the document; restore its position; save it as it moves. A layout
  // effect, so the cleanup's last save runs before an unmount detaches the
  // container (a detached one has no size, and is never saved).
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!pdf || !container || !path || missing) return;
    const { lib, eventBus, linkService, viewer } = pdf;
    let live = true;
    let task: PDFDocumentLoadingTask | null = null;
    let bytes = 0;
    restoredRef.current = false;
    onInfoRef.current?.(null);
    // A reload keeps the place it had; a first load asks the store.
    const carried = lastRef.current?.path === path ? lastRef.current.pos : null;

    const report = () => {
      if (!live || !restoredRef.current) return;
      onInfoRef.current?.({
        page: viewer.currentPageNumber,
        pages: viewer.pagesCount,
        zoom: viewer.currentScale,
        fitted: fitting.get(viewer) ?? false,
        bytes,
      });
    };
    /** Never before the restore, and never while hidden. */
    const save = () => {
      if (!restoredRef.current) return;
      const pos = positionOf(viewer, container);
      if (!pos) return;
      lastRef.current = { path, pos };
      pdfPositions.set(path, pos);
    };
    /** Laid out with room for a page: a restore or a fit means something. */
    const sized = () =>
      container.clientHeight > 0 && container.clientWidth > FIT_PADDING;
    /** A restore waiting for the container to have a size. */
    let pending: { pos: Position | null | undefined } | null = null;
    /** The width the zoom was last fitted to. */
    let fittedWidth = 0;
    const apply = (pos: Position | null | undefined) => {
      restore(viewer, pos);
      fittedWidth = container.clientWidth;
      restoredRef.current = true;
      if (pos) lastRef.current = { path, pos };
      report();
    };
    const onPagesInit = async () => {
      let pos: Position | null | undefined = carried;
      if (!pos) {
        try {
          pos = await pdfPositions.get(path);
        } catch (err) {
          console.error("read pdf position", err);
        }
      }
      if (!live) return;
      // Hidden, pdf.js can't scroll or fit: wait for a size (below).
      if (sized()) apply(pos);
      else pending = { pos };
    };
    // A size at last applies a waiting restore; a new width refits a
    // fit-width zoom (window resized, a Split, the sidebar), on the same
    // place. pdf.js's own observer only tracks the height.
    const onResize = () => {
      if (!live || !sized()) return;
      if (pending) {
        const { pos } = pending;
        pending = null;
        apply(pos);
        return;
      }
      const width = container.clientWidth;
      if (!restoredRef.current || width === fittedWidth) return;
      fittedWidth = width;
      if (!fitting.get(viewer)) return;
      const pos = positionOf(viewer, container);
      restore(viewer, pos && { ...pos, zoom: "fit-width" });
    };
    const resizes = new ResizeObserver(onResize);
    resizes.observe(container);
    const onScale = () => {
      report();
      save();
    };
    zoomedRef.current = onScale;
    eventBus.on("pagesinit", onPagesInit);
    eventBus.on("pagechanging", report);
    eventBus.on("scalechanging", onScale);
    container.addEventListener("scroll", save, { passive: true });

    void (async () => {
      const buf = await readBytes(path);
      if (!live) return;
      bytes = buf.byteLength;
      task = lib.getDocument({
        data: new Uint8Array(buf),
        ...pdfAssetParams(),
      });
      const doc = await task.promise;
      if (!live) return;
      setNotice(null);
      docRef.current = doc;
      setDirty(false);
      setSaveError(null);
      const storage = doc.annotationStorage as unknown as {
        onSetModified: (() => void) | null;
        onResetModified: (() => void) | null;
      };
      storage.onSetModified = () => setDirty(true);
      storage.onResetModified = () => setDirty(false);
      viewer.setDocument(doc);
      linkService.setDocument(doc, null);
    })().catch((err: unknown) => {
      if (!live) return;
      console.error("open pdf", err);
      setNotice(noticeFor(err));
      onInfoRef.current?.(null);
    });

    return () => {
      save();
      live = false;
      restoredRef.current = false;
      resizes.disconnect();
      container.removeEventListener("scroll", save);
      eventBus.off("pagesinit", onPagesInit);
      eventBus.off("pagechanging", report);
      eventBus.off("scalechanging", onScale);
      docRef.current = null;
      if (task) {
        viewer.setDocument(null);
        linkService.setDocument(null, null);
        void task.destroy();
      }
    };
  }, [pdf, path, missing, reloadSeq, readBytes]);

  // SPIKE: the tool picks pdf.js's editor mode; colour and thickness are its
  // defaults for new marks (and change a selected mark).
  useEffect(() => {
    const viewer = viewerRef.current;
    const ui = uiRef.current;
    if (!pdf || !viewer || !ui || !docRef.current) return;
    const T = pdf.lib.AnnotationEditorType;
    const mode =
      tool === "highlight"
        ? T.HIGHLIGHT
        : tool === "draw"
          ? T.INK
          : tool === "text"
            ? T.FREETEXT
            : T.NONE;
    try {
      viewer.annotationEditorMode = { mode };
    } catch (err) {
      console.error("annotation mode", err);
    }
  }, [pdf, tool, uiSeq]);

  // The colour and thickness are for the next mark. pdf.js gives them to the
  // selected mark instead when there is one (the stroke just drawn), so
  // nothing stays selected while they're sent.
  useEffect(() => {
    const ui = uiRef.current;
    if (!pdf || !ui) return;
    const P = pdf.lib.AnnotationEditorParamsType;
    if (ui.hasSelection) ui.unselectAll();
    if (tool === "highlight") ui.updateParams(P.HIGHLIGHT_COLOR, hlColor);
    if (tool === "draw") {
      ui.updateParams(P.INK_COLOR, inkColor);
      ui.updateParams(P.INK_THICKNESS, thickness);
    }
    if (tool === "text") ui.updateParams(P.FREETEXT_COLOR, textColor);
  }, [pdf, tool, modeSeq, hlColor, inkColor, textColor, thickness]);

  const saveMarks = async () => {
    const doc = docRef.current;
    if (!doc || !path || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      // Commit a text box still being typed in.
      uiRef.current?.commitOrRemove?.();
      const bytes = await doc.saveDocument();
      await writeFileBytes(path, bytes);
      // The watcher sees the write and reloads the PDF, marks and all.
      doc.annotationStorage.resetModified();
    } catch (err) {
      console.error("save pdf marks", err);
      setSaveError(saveErrorText(err));
    } finally {
      setSaving(false);
    }
  };
  const saveRef = useRef(saveMarks);
  useLayoutEffect(() => {
    saveRef.current = saveMarks;
  });

  // SPIKE: Mod+S saves the marks before the app's Save (which refuses PDFs).
  useEffect(() => {
    if (!keys || !pdf) return;
    const onKey = (e: KeyboardEvent) => {
      const mac = platform === "mac";
      const mod = mac ? e.metaKey : e.ctrlKey;
      if (mod && !e.altKey && !e.shiftKey && e.code === "KeyS") {
        e.preventDefault();
        e.stopImmediatePropagation();
        void saveRef.current();
        return;
      }
      if (typesText(e.target)) return;
      const t = e.target;
      if (!(
        t === document.body ||
        (t instanceof Node && hostRef.current?.contains(t))
      )) {
        return;
      }
      // Undo and redo in Select (the editing tools' own keys do it there).
      if (
        mod &&
        !e.altKey &&
        e.code === "KeyZ" &&
        toolRef.current === "select"
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.shiftKey) uiRef.current?.redo();
        else uiRef.current?.undo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Escape puts a tool down, once nothing is selected for pdf.js to drop.
      if (
        e.key === "Escape" &&
        toolRef.current !== "select" &&
        !uiRef.current?.hasSelection
      ) {
        setTool("select");
        e.preventDefault();
        return;
      }
      const next: Tool | null =
        e.code === "KeyV"
          ? "select"
          : e.code === "KeyH"
            ? "highlight"
            : e.code === "KeyD"
              ? "draw"
              : e.code === "KeyT"
                ? "text"
                : null;
      if (next) {
        setTool(next);
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKey, { capture: true });
  }, [keys, pdf]);

  // Nothing shown: the status bar shows nothing either.
  useEffect(() => {
    if (missing) onInfoRef.current?.(null);
  }, [missing]);

  // Zoom and page keys, wherever the focus is while this Tab is shown.
  useEffect(() => {
    if (!keys || !pdf) return;
    const { viewer } = pdf;
    const container = containerRef.current;
    const onKey = (e: KeyboardEvent) => {
      if (!restoredRef.current || !container || typesText(e.target)) return;
      const mac = platform === "mac";
      const mod = mac ? e.metaKey : e.ctrlKey;
      const otherMod = mac ? e.ctrlKey : e.metaKey;
      if (mod && !otherMod && !e.altKey) {
        if (e.key === "=" || e.key === "+" || e.code === "NumpadAdd") {
          applyZoom(viewer, "in");
        } else if (e.key === "-" || e.code === "NumpadSubtract") {
          applyZoom(viewer, "out");
        } else if (
          e.key === "0" ||
          e.code === "Digit0" ||
          e.code === "Numpad0"
        ) {
          applyZoom(viewer, "fit");
        } else {
          return;
        }
        zoomedRef.current();
        e.preventDefault();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      // Plain navigation keys only from this viewer or nowhere in particular,
      // so a list elsewhere (the sidebar) keeps its own Home / End.
      const t = e.target;
      if (!(
        t === document.body ||
        (t instanceof Node && hostRef.current?.contains(t))
      )) {
        return;
      }
      if (e.key === "PageDown") container.scrollTop += container.clientHeight;
      else if (e.key === "PageUp")
        container.scrollTop -= container.clientHeight;
      else if (e.key === "Home") viewer.currentPageNumber = 1;
      else if (e.key === "End") viewer.currentPageNumber = viewer.pagesCount;
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keys, pdf]);

  // Mod+wheel zooms toward the pointer. Not passive, so the page itself
  // never zooms; a plain wheel scrolls as usual.
  useEffect(() => {
    const container = containerRef.current;
    if (!pdf || !container) return;
    const { viewer } = pdf;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (!restoredRef.current) return;
      const from = viewer.currentScale;
      const to = clamp(
        e.deltaY < 0 ? from * WHEEL_STEP : from / WHEEL_STEP,
        MIN_ZOOM,
        MAX_ZOOM,
      );
      if (to === from) return;
      // pdf.js takes the pointer relative to the container's offset parent
      // (it subtracts the container's offsetLeft / offsetTop).
      const r = container.getBoundingClientRect();
      fitting.set(viewer, false);
      viewer.updateScale({
        scaleFactor: to / from,
        origin: [
          e.clientX - r.left + container.offsetLeft,
          e.clientY - r.top + container.offsetTop,
        ],
      });
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [pdf]);

  // Go to a page: only a request made while shown (a new `seq`).
  const goSeq = useRef(goToPage?.seq ?? 0);
  useEffect(() => {
    if (!goToPage || goToPage.seq === goSeq.current) return;
    goSeq.current = goToPage.seq;
    const viewer = viewerRef.current;
    if (!viewer || !restoredRef.current) return;
    viewer.currentPageNumber = clamp(
      Math.round(goToPage.page),
      1,
      viewer.pagesCount,
    );
  }, [goToPage]);

  // Zoom: only a request made while shown (a new `seq`).
  const zoomSeq = useRef(zoomRequest?.seq ?? 0);
  useEffect(() => {
    if (!zoomRequest || zoomRequest.seq === zoomSeq.current) return;
    zoomSeq.current = zoomRequest.seq;
    const viewer = viewerRef.current;
    if (!viewer || !restoredRef.current) return;
    applyZoom(viewer, zoomRequest.zoom);
    zoomedRef.current();
  }, [zoomRequest]);

  // pdf.js's match count, for the find bar.
  useEffect(() => {
    if (!pdf) return;
    const { eventBus } = pdf;
    const onCount = (e: { matchesCount?: MatchesCount }) => {
      if (e.matchesCount) setFindCount(e.matchesCount);
    };
    eventBus.on("updatefindmatchescount", onCount);
    eventBus.on("updatefindcontrolstate", onCount);
    return () => {
      eventBus.off("updatefindmatchescount", onCount);
      eventBus.off("updatefindcontrolstate", onCount);
    };
  }, [pdf]);

  /** Hands a search to pdf.js's find controller. */
  const dispatchFind = (s: PdfFindState, type: string, previous = false) =>
    pdf?.eventBus.dispatch("find", {
      source: null,
      type,
      query: s.search,
      caseSensitive: s.caseSensitive,
      entireWord: s.wholeWord,
      highlightAll: true,
      findPrevious: previous,
      matchDiacritics: false,
    });

  /** Open the find bar, or (pressed again) go back to its field. */
  const openFind = (seq: number) => {
    if (find) {
      const input = hostRef.current?.querySelector<HTMLInputElement>(
        "[data-find-bar] input",
      );
      input?.focus();
      input?.select();
      return;
    }
    // The last search shows its highlights again, without moving: only on
    // a find controller that has it. A new one (the Tab shown again, or the
    // File reloaded) would take it as a new search and go to its first
    // match, moving (and saving) the reading position.
    const last = findStates.get(tab.id);
    if (last?.search && pdf?.findController.state) {
      dispatchFind(last, "highlightallchange");
    } else {
      setFindCount(null);
    }
    setFind({ seq });
  };

  // Find: only a request made while shown (a new `seq`), so a remount never
  // replays the last one.
  const findSeq = useRef(findRequest?.seq ?? 0);
  useEffect(() => {
    if (!findRequest || findRequest.seq === findSeq.current) return;
    findSeq.current = findRequest.seq;
    openFind(findRequest.seq);
    // Acts on a new request only; openFind reads the rest as it is then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findRequest]);

  const onFindQuery = (
    s: PdfFindState,
    { again, previous }: { again: boolean; previous: boolean },
  ) => {
    findStates.set(tab.id, s);
    dispatchFind(s, again ? "again" : "", previous);
  };

  const onFindClose = (s: PdfFindState) => {
    findStates.set(tab.id, s);
    pdf?.eventBus.dispatch("findbarclose", { source: null });
    setFind(null);
    containerRef.current?.focus();
  };

  const message = missing ? null : notice;

  return (
    <div ref={hostRef} className="@container relative size-full bg-editor">
      {/* pdf.js requires an absolutely positioned scroll container. */}
      <div
        ref={containerRef}
        data-pdf-viewer=""
        // Focusable, so closing the find bar gives the keys back to it.
        tabIndex={-1}
        className={
          "zukai-pdf absolute inset-0 overflow-auto outline-none" +
          (message || missing ? " invisible" : "")
        }
      >
        <div ref={innerRef} className="pdfViewer" />
      </div>
      {pdf && !message && !missing && (
        <AnnotateBar
          tool={tool}
          onTool={setTool}
          color={
            tool === "highlight"
              ? hlColor
              : tool === "draw"
                ? inkColor
                : textColor
          }
          onColor={(hex) =>
            tool === "highlight"
              ? setHlColor(hex)
              : tool === "draw"
                ? setInkColor(hex)
                : setTextColor(hex)
          }
          thickness={thickness}
          onThickness={setThickness}
          dirty={dirty}
          saving={saving}
          saveError={saveError}
          onSave={() => void saveMarks()}
          onUndo={() => uiRef.current?.undo()}
          onRedo={() => uiRef.current?.redo()}
          mod={platform === "mac" ? "⌘" : "Ctrl"}
          findOpen={find !== null}
        />
      )}
      {find && !message && !missing && (
        <PdfFindBar
          key={find.seq}
          initial={findStates.get(tab.id) ?? EMPTY_PDF_FIND}
          count={findCount}
          onQuery={onFindQuery}
          onClose={onFindClose}
        />
      )}
      {message && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-ui-sm text-muted">
          <p>{message}</p>
          {onOpenDefault && (
            <button
              type="button"
              onClick={onOpenDefault}
              className="rounded-[6px] bg-bar-btn-bg px-2.5 py-1 font-medium text-text shadow-[0_0_0_1px_var(--z-bar-btn-ring)] hover:bg-bar-btn-hover"
            >
              Open with default app
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default PdfHost;
