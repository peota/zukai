/**
 * The rich (Milkdown) editor for one Markdown Tab. The Tab's CodeMirror view
 * stays the owner of its text: this parses that text, and writes a user's
 * edits back through the TextBridge.
 *
 * Load this module lazily (`React.lazy`): it pulls in Milkdown.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Editor,
  defaultValueCtx,
  editorViewCtx,
  editorViewOptionsCtx,
  parserCtx,
  rootCtx,
  serializerCtx,
} from "@milkdown/kit/core";
import { imageSchema } from "@milkdown/kit/preset/commonmark";
import { Slice } from "@milkdown/kit/prose/model";
import { NodeSelection, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $view } from "@milkdown/kit/utils";
import type { TextBridge } from "../editor/EditorHost";
import {
  CANT_KEEP_NOTICE,
  TOO_LARGE_NOTICE,
  tooLargeForRich,
} from "../model/markdownMode";
import { detectPlatform, matchShortcut } from "../app/shortcuts";
import { deleteSelectedTable, toggleTask, toggleTaskAt } from "./commands";
import { canKeep, richPlugins } from "./richMarkdown";
import { missingImage, showImage } from "../markdown/images";
import { PROGRAMMATIC, RichContext, type RichHandle } from "./richContext";
import { RichToolbar } from "./RichToolbar";
import { SlashMenu } from "./SlashMenu";

export { useRich, type RichHandle } from "./richContext";

/** How long typing settles before it is written to the Tab's text. */
export const RICH_DEBOUNCE_MS = 300;

const platform = detectPlatform();
const mac = platform === "mac";

export interface RichEditorProps {
  id: string;
  bridge: TextBridge;
  readOnly: boolean;
  /** Takes the keyboard when this turns true. */
  focused: boolean;
  /** The content's text size in px. */
  fontSize: number;
  /** Ctrl+click (Cmd+click on macOS) on an http(s) or mailto link. */
  onOpenLink(href: string): void;
  /** The note's path, for images beside it; absent for a Scratchpad. */
  base?: string | null;
  /** The note can't be shown here: show it as Markdown, with `notice`. */
  onFallback(notice: string): void;
  /** Bump to take the keyboard back (e.g. after a popup closed). */
  focusSignal?: number;
  /** Mod+wheel over the text: 1 bigger, -1 smaller. */
  onZoom?(dir: 1 | -1): void;
  /**
   * Tells the app about an edit not yet written, and lets it write it now
   * (before a save, close, exit or disk check). Returns the unregister.
   */
  register?(id: string, sync: RichSync): () => void;
  /**
   * The Tab's text changed from outside while an edit was pending: hold it
   * as a conflict. The edit is written right after (as its "mine").
   */
  onConflict?(): void;
  /**
   * The editor's own UI (toolbar, menus), shown above the text once the
   * editor exists; it reaches the editor through `useRich`.
   */
  children?: ReactNode;
}

/** A rich editor's edit not yet in the Tab's text. */
export interface RichSync {
  pending(): boolean;
  /** Write it now (through the Tab's change path). */
  flush(): void;
}

/** Wheel distance per zoom step, as in the plain editor. */
const ZOOM_WHEEL_STEP = 100;

/** The size bar's choices: a share of the text's width, or the image's own. */
const SIZES = [
  { label: "25%", width: "25%", title: "A quarter of the text width" },
  { label: "50%", width: "50%", title: "Half the text width" },
  { label: "75%", width: "75%", title: "Three quarters of the text width" },
  { label: "100%", width: "100%", title: "The full text width" },
  { label: "Original", width: "", title: "The image's own size" },
] as const;

/** The narrowest an image can be dragged, in px. */
const MIN_IMAGE_PX = 24;

/** A stored width as CSS: "300" is pixels, "50%" a share of the text. */
const cssWidth = (w: string) => (!w ? "" : w.endsWith("%") ? w : `${w}px`);

/**
 * Images are shown as in the preview: web and data ones as they are, local
 * ones read beside the note (`base()`); one that can't be shown gives way to
 * its alt text. A selected image can be resized from its size bar (Tab
 * reaches it) or by dragging its corner, unless `readOnly()`; the width goes
 * into the note, and the image stays selected.
 */
const imageView = (base: () => string | null, readOnly: () => boolean) =>
  $view(imageSchema.node, () => (initial, view, getPos) => {
    let node = initial;
    const dom = document.createElement("span");
    dom.className = "z-md-image";
    dom.contentEditable = "false";
    let stop = () => {};
    let controls: HTMLElement[] = [];
    let bar: HTMLElement | null = null;
    let readout: HTMLElement | null = null;
    const widthOf = () => (node.attrs.width as string | undefined) ?? "";

    const setWidth = (width: string) => {
      const pos = getPos();
      if (pos === undefined || readOnly() || width === widthOf()) return;
      const tr = view.state.tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        width,
      });
      // The new node replaces the old: keep it the one selected.
      view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
    };

    /** The width while dragging, or a set width no preset names; else hidden. */
    const showReadout = (px: number | null) => {
      if (!readout) return;
      const w = widthOf();
      const preset = SIZES.some((s) => s.width === w);
      const text =
        px !== null
          ? `${px} px`
          : preset
            ? ""
            : w.endsWith("%")
              ? w
              : `${w} px`;
      readout.textContent = text;
      readout.hidden = !text;
    };

    /** A bar wider than the image sits under it rather than over it. */
    const place = () => {
      if (!bar || !dom.classList.contains("is-selected")) return;
      dom.classList.remove("is-narrow");
      const narrow = bar.offsetWidth + 12 > dom.offsetWidth;
      dom.classList.toggle("is-narrow", narrow);
    };

    const sizeBar = () => {
      const b = document.createElement("span");
      b.className = "z-md-image-sizes";
      b.setAttribute("role", "toolbar");
      b.setAttribute("aria-label", "Image size");
      for (const size of SIZES) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = size.label;
        btn.title = size.title;
        btn.dataset.width = size.width;
        btn.tabIndex = -1;
        // Keep the image selected.
        btn.addEventListener("mousedown", (e) => e.preventDefault());
        btn.addEventListener("click", () => setWidth(size.width));
        b.append(btn);
      }
      readout = document.createElement("span");
      readout.className = "z-md-image-readout";
      readout.setAttribute("aria-live", "polite");
      b.append(readout);
      // Arrows move between the sizes; Esc goes back to the text.
      b.addEventListener("keydown", (e) => {
        const buttons = [...b.querySelectorAll("button")];
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          e.key === "ArrowRight" || e.key === "ArrowDown"
            ? at + 1
            : e.key === "ArrowLeft" || e.key === "ArrowUp"
              ? at - 1
              : e.key === "Home"
                ? 0
                : e.key === "End"
                  ? buttons.length - 1
                  : null;
        if (next !== null) {
          e.preventDefault();
          const to = buttons[(next + buttons.length) % buttons.length];
          for (const btn of buttons) btn.tabIndex = btn === to ? 0 : -1;
          to.focus();
        } else if (e.key === "Escape") {
          e.preventDefault();
          view.focus();
        }
      });
      return b;
    };

    const dragHandle = () => {
      const h = document.createElement("span");
      h.className = "z-md-image-handle";
      h.title = "Drag to resize";
      h.addEventListener("pointerdown", (e) => {
        if (readOnly() || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startW = dom.getBoundingClientRect().width;
        // The same box a percentage is a share of.
        const max = dom.parentElement?.clientWidth || Infinity;
        let w = Math.round(startW);
        dom.classList.add("is-resizing");
        showReadout(w);
        const move = (ev: PointerEvent) => {
          w = Math.round(
            Math.min(max, Math.max(MIN_IMAGE_PX, startW + ev.clientX - startX)),
          );
          dom.style.width = `${w}px`;
          showReadout(w);
        };
        const end = () => {
          h.removeEventListener("pointermove", move);
          h.removeEventListener("pointerup", end);
          h.removeEventListener("pointercancel", end);
          dom.classList.remove("is-resizing");
          if (w !== Math.round(startW)) setWidth(String(w));
          else sized();
        };
        h.setPointerCapture?.(e.pointerId);
        h.addEventListener("pointermove", move);
        h.addEventListener("pointerup", end);
        h.addEventListener("pointercancel", end);
      });
      return h;
    };

    function sized() {
      const width = widthOf();
      dom.style.width = cssWidth(width);
      dom.classList.toggle("has-width", !!width);
      const buttons = [
        ...dom.querySelectorAll<HTMLButtonElement>(".z-md-image-sizes button"),
      ];
      const pressed = buttons.find((b) => b.dataset.width === width);
      for (const b of buttons) {
        b.setAttribute("aria-pressed", String(b === pressed));
      }
      // Tab lands on the size in use, or the first.
      const focusable = pressed ?? buttons[0];
      if (!buttons.some((b) => b === document.activeElement)) {
        for (const b of buttons) b.tabIndex = b === focusable ? 0 : -1;
      }
      showReadout(null);
      place();
    }

    const draw = () => {
      stop();
      const alt = (node.attrs.alt as string | undefined) ?? "";
      const title = (node.attrs.title as string | undefined) ?? "";
      const img = document.createElement("img");
      img.alt = alt;
      if (title) img.title = title;
      img.referrerPolicy = "no-referrer";
      img.draggable = false;
      img.addEventListener("load", place);
      bar = sizeBar();
      controls = [bar, dragHandle()];
      dom.replaceChildren(img, ...controls);
      sized();
      stop = showImage(img, node.attrs.src as string, base(), () => {
        const span = missingImage(alt, node.attrs.src as string);
        controls = [];
        bar = readout = null;
        dom.style.width = "";
        dom.classList.remove("has-width", "is-narrow");
        dom.replaceChildren(span);
      });
    };
    draw();
    return {
      dom,
      update(next) {
        if (next.type !== node.type) return false;
        const same = (["src", "alt", "title"] as const).every(
          (k) => next.attrs[k] === node.attrs[k],
        );
        node = next;
        if (!same) draw();
        else if (controls.length) sized();
        return true;
      },
      selectNode: () => {
        dom.classList.add("is-selected");
        place();
      },
      deselectNode: () => dom.classList.remove("is-selected", "is-narrow"),
      stopEvent: (e) =>
        controls.some((c) => c.contains(e.target as globalThis.Node | null)),
      ignoreMutation: () => true,
      destroy: () => stop(),
    };
  });

/** Tab on a selected image moves into its size bar. */
function tabIntoImage(v: EditorView): boolean {
  const sel = v.state.selection;
  if (!(sel instanceof NodeSelection) || sel.node.type.name !== "image") {
    return false;
  }
  const dom = v.nodeDOM(sel.from) as HTMLElement | null;
  const target = dom?.querySelector<HTMLButtonElement>(
    '.z-md-image-sizes button[tabindex="0"]',
  );
  if (!target || !v.editable) return false;
  target.focus();
  return true;
}

const WEB_LINK = /^(https?:|mailto:)/i;

export function RichEditor(p: RichEditorProps) {
  const { id, bridge, readOnly, focused, fontSize, focusSignal } = p;
  const root = useRef<HTMLDivElement>(null);
  const [handle, setHandle] = useState<Omit<RichHandle, "readOnly"> | null>(
    null,
  );
  const [fellBack, setFellBack] = useState(false);
  // The latest props, for the editor's long-lived callbacks.
  const latest = useRef({
    readOnly,
    onOpenLink: p.onOpenLink,
    onFallback: p.onFallback,
    onZoom: p.onZoom,
    register: p.register,
    onConflict: p.onConflict,
    base: p.base ?? null,
  });
  useEffect(() => {
    latest.current = {
      readOnly,
      onOpenLink: p.onOpenLink,
      onFallback: p.onFallback,
      onZoom: p.onZoom,
      register: p.register,
      onConflict: p.onConflict,
      base: p.base ?? null,
    };
  });

  useEffect(() => {
    let live = true;
    let editor: Editor | null = null;
    let view: EditorView | null = null;
    /** Set once the editor exists: earlier transactions are its mount. */
    let mounted = false;
    /** A user edit not yet written. */
    let dirty = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** The text last parsed or written: its echo is nothing new. */
    let known = "";
    /** Bumped per outside change: only the newest one is shown. */
    let outsideSeq = 0;
    let off = () => {};
    /** The editor's own UI, told of every transaction. */
    const listeners = new Set<(tr: Transaction) => void>();

    const fallBack = (notice: string) => {
      if (!live) return;
      setFellBack(true);
      latest.current.onFallback(notice);
    };

    /**
     * Write a pending user edit into the Tab's text. It stays pending until
     * the text has it (a read-only Tab refuses it): never silently dropped.
     */
    const write = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!dirty || !editor || !view) return;
      const md = editor.ctx.get(serializerCtx)(view.state.doc);
      if (md !== bridge.text(id)) bridge.replace(id, md);
      if (bridge.text(id) === md) {
        dirty = false;
        known = md;
      }
    };

    function dispatchTransaction(this: EditorView, tr: Transaction) {
      const user = mounted && tr.docChanged && !tr.getMeta(PROGRAMMATIC);
      if (user && latest.current.readOnly) return;
      this.updateState(this.state.apply(tr));
      // Marked before the UI hears of it: a failing listener can't lose it.
      if (user) {
        dirty = true;
        clearTimeout(timer);
        timer = setTimeout(write, RICH_DEBOUNCE_MS);
      }
      for (const cb of [...listeners]) {
        try {
          cb(tr);
        } catch (err) {
          console.error("rich editor UI failed", err);
        }
      }
    }

    /** Show the Tab's new text; anything not yet written gives way to it. */
    const reparse = (text: string) => {
      if (!editor || !view) return;
      const doc = editor.ctx.get(parserCtx)(text);
      if (!doc) return;
      const { state } = view;
      view.dispatch(
        state.tr
          .replace(0, state.doc.content.size, new Slice(doc.content, 0, 0))
          .setMeta(PROGRAMMATIC, true)
          .setMeta("addToHistory", false),
      );
    };

    /** A pending edit met an outside change: it becomes the conflict's mine. */
    const keepAsConflict = () => {
      if (!live || !dirty) return;
      // Holding the Tab writes the edit first (the app flushes on a hold).
      latest.current.onConflict?.();
      write();
    };

    const onOutside = (text: string) => {
      if (text === known) return;
      const seq = ++outsideSeq;
      if (dirty) {
        // Not expected (a pending edit makes a disk change a conflict, and
        // in-app actions write it first), but never silent: the Tab is held
        // as a conflict and the edit written as its "mine", once the plain
        // editor's update is over (never from inside it).
        queueMicrotask(keepAsConflict);
        return;
      }
      known = text;
      void canKeep(text).then((ok) => {
        if (!live || seq !== outsideSeq) return;
        if (dirty) return keepAsConflict();
        if (ok) reparse(text);
        else fallBack(CANT_KEEP_NOTICE);
      });
    };

    const onClick = (_view: EditorView, e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!a) return false;
      // Never navigate the app's own page.
      e.preventDefault();
      if (!(mac ? e.metaKey : e.ctrlKey)) return false;
      const href = (a.getAttribute("href") ?? "").trim();
      if (WEB_LINK.test(href)) latest.current.onOpenLink(href);
      return true;
    };

    /**
     * A press on a checklist item's box (drawn before its text: on the left,
     * or on the right in a right-to-left item) ticks it.
     */
    const onMouseDown = (v: EditorView, e: MouseEvent) => {
      const li = e.target;
      if (e.button !== 0 || !(li instanceof HTMLLIElement)) return false;
      if (li.dataset.itemType !== "task") return false;
      const box = li.getBoundingClientRect();
      const rtl = getComputedStyle(li).direction === "rtl";
      if (rtl ? e.clientX <= box.right : e.clientX >= box.left) return false;
      e.preventDefault();
      if (v.editable) toggleTaskAt(v, v.posAtDOM(li, 0));
      return true;
    };

    /**
     * Tab on a selected image moves into its size bar. Mod+Enter in a
     * checklist item ticks or unticks it; Delete or
     * Backspace on a whole selected table removes it.
     */
    const onKeyDown = (v: EditorView, e: KeyboardEvent) => {
      const mod = mac ? e.metaKey : e.ctrlKey;
      const other = mac ? e.ctrlKey : e.metaKey;
      if (e.key === "Tab" && !mod && !other && !e.altKey && !e.shiftKey) {
        return tabIntoImage(v);
      }
      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        !mod &&
        !other &&
        !e.altKey &&
        !e.shiftKey
      ) {
        return v.editable && deleteSelectedTable(v);
      }
      if (e.key !== "Enter" || !mod || other || e.altKey || e.shiftKey) {
        return false;
      }
      return v.editable && toggleTask(v);
    };

    void (async () => {
      try {
        await bridge.ready(id);
      } catch {
        return; // The Tab closed, or its text couldn't load.
      }
      // Check the text the editor will show (it may change meanwhile).
      const current = () => bridge.text(id) ?? "";
      let text: string | null = null;
      while (live && text !== current()) {
        text = current();
        if (tooLargeForRich(text)) return fallBack(TOO_LARGE_NOTICE);
        if (!(await canKeep(text))) return fallBack(CANT_KEEP_NOTICE);
      }
      if (!live || text === null || !root.current) return;
      known = text;
      const made = Editor.make()
        .config((ctx) => {
          ctx.set(rootCtx, root.current);
          ctx.set(defaultValueCtx, text);
          ctx.update(editorViewOptionsCtx, (o) => ({
            ...o,
            editable: () => !latest.current.readOnly,
            attributes: {
              ...(typeof o.attributes === "object" ? o.attributes : {}),
              role: "textbox",
              "aria-multiline": "true",
              "aria-label": "Rich editor",
            },
            dispatchTransaction,
            handleKeyDown: onKeyDown,
            handleDOMEvents: {
              ...o.handleDOMEvents,
              click: onClick,
              mousedown: onMouseDown,
              blur: () => {
                write();
                return false;
              },
              // Before an app Command (save, close, switch…) reads the text.
              // Only a Command's key: AltGr characters (Ctrl+Alt) type.
              keydown: (_v, e) => {
                if (matchShortcut(e, platform)) write();
                return false;
              },
            },
          }));
        })
        .use(richPlugins())
        .use(
          imageView(
            () => latest.current.base,
            () => latest.current.readOnly,
          ),
        );
      await made.create();
      if (!live) {
        await made.destroy();
        return;
      }
      editor = made;
      view = made.ctx.get(editorViewCtx);
      mounted = true;
      const offOutside = bridge.onOutsideChange(id, onOutside);
      // A change while the editor was being made is shown now.
      const now = bridge.text(id) ?? "";
      if (now !== known) onOutside(now);
      const unregister =
        latest.current.register?.(id, { pending: () => dirty, flush: write }) ??
        (() => {});
      // A press anywhere else (a Tab's close button, the status bar) may act
      // on the text without taking the focus first.
      const onPointerDown = (e: PointerEvent) => {
        if (!view?.dom.contains(e.target as Node)) write();
      };
      document.addEventListener("pointerdown", onPointerDown, true);
      off = () => {
        offOutside();
        unregister();
        document.removeEventListener("pointerdown", onPointerDown, true);
      };
      setHandle({
        editor: made,
        view,
        subscribe: (cb) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
      });
    })().catch((err) => {
      console.error("rich editor failed", err);
      fallBack(CANT_KEEP_NOTICE);
    });

    return () => {
      live = false;
      write();
      off();
      setHandle(null);
      void editor?.destroy();
    };
  }, [id, bridge]);

  // Read-only follows the Tab (a close, a held File).
  useEffect(() => {
    handle?.view.setProps({ editable: () => !readOnly });
  }, [handle, readOnly]);

  useEffect(() => {
    if (focused && handle) handle.view.focus();
  }, [focused, handle, focusSignal]);

  // Mod+wheel zooms the text, as in the plain editor; the page never zooms.
  useEffect(() => {
    const el = root.current;
    if (!handle || !el) return;
    let sum = 0;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      // A wheel in lines or pages counts as whole notches.
      sum +=
        e.deltaMode === 0 ? e.deltaY : Math.sign(e.deltaY) * ZOOM_WHEEL_STEP;
      if (Math.abs(sum) < ZOOM_WHEEL_STEP) return;
      const dir = sum < 0 ? 1 : -1;
      sum = 0;
      latest.current.onZoom?.(dir);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [handle]);

  const rich = useMemo<RichHandle | null>(
    () => (handle ? { ...handle, readOnly } : null),
    [handle, readOnly],
  );

  if (fellBack) return null;
  return (
    <div
      className="z-rich flex size-full flex-col bg-editor"
      data-rich-editor=""
    >
      {rich && (
        <RichContext.Provider value={rich}>
          <div data-rich-toolbar="" className="shrink-0">
            <RichToolbar />
            {p.children}
          </div>
          <SlashMenu />
        </RichContext.Provider>
      )}
      <div
        ref={root}
        className="z-md min-h-0 flex-1 overflow-auto px-14 pt-8 pb-16"
        // Prose reads one step above the code editor's size (15px at 14).
        style={{ fontSize: fontSize + 1 }}
      />
    </div>
  );
}

export default RichEditor;
