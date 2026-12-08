import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorView } from "@milkdown/kit/prose/view";
import { NodeSelection } from "@milkdown/kit/prose/state";
import type { TextBridge } from "../editor/EditorHost";
import RichEditor, { useRich, type RichEditorProps } from "./RichEditor";
import { setImageReader } from "../markdown/images";

const hook = vi.hoisted(() => ({
  /** Runs as the editor is being built (after its last text check). */
  building: null as null | (() => void),
}));

vi.mock("./richMarkdown", async (orig) => {
  const m = await orig<typeof import("./richMarkdown")>();
  return {
    ...m,
    richPlugins: () => {
      hook.building?.();
      return m.richPlugins();
    },
  };
});

/** A TextBridge over plain strings, with a way to change a text "outside". */
function fakeBridge(texts: Record<string, string>) {
  const listeners = new Map<string, Set<(text: string) => void>>();
  const bridge = {
    text: (id: string) => texts[id] ?? null,
    replace: vi.fn((id: string, text: string) => {
      texts[id] = text;
    }),
    onOutsideChange: (id: string, cb: (text: string) => void) => {
      const set = listeners.get(id) ?? new Set();
      listeners.set(id, set);
      set.add(cb);
      return () => set.delete(cb);
    },
    change: vi.fn(),
    undo: () => false,
    redo: () => false,
    clearHistory: vi.fn(),
    hidden: () => [],
    readOnly: () => false,
    ready: async () => {},
    /** A reload, or anything else not written by the rich editor. */
    outside(id: string, text: string) {
      texts[id] = text;
      for (const cb of listeners.get(id) ?? []) cb(text);
    },
  };
  return bridge satisfies TextBridge;
}

/** Hands the test each editor's ProseMirror view, by Tab id. */
const views = new Map<string, EditorView>();
function Grab({ id }: { id: string }) {
  const rich = useRich();
  if (rich) views.set(id, rich.view);
  return null;
}

function mount(
  bridge: TextBridge,
  over: Partial<RichEditorProps> = {},
  id = "a",
) {
  const props: RichEditorProps = {
    id,
    bridge,
    readOnly: false,
    focused: true,
    fontSize: 14,
    onOpenLink: vi.fn(),
    onFallback: vi.fn(),
    ...over,
  };
  const r = render(
    <RichEditor {...props}>
      <Grab id={id} />
      {over.children}
    </RichEditor>,
  );
  return { ...r, props };
}

async function viewOf(id = "a"): Promise<EditorView> {
  const view = await waitFor(() => {
    const v = views.get(id);
    expect(v).toBeDefined();
    return v!;
  });
  // The view is seen while rendering: let its effects (wheel, focus) run.
  await act(async () => {});
  return view;
}

const settle = () => new Promise((r) => setTimeout(r, 450));

describe("RichEditor", () => {
  beforeEach(() => {
    views.clear();
    hook.building = null;
  });

  it("opening_does_not_write", async () => {
    const bridge = fakeBridge({ a: "# Hi\n\n* a\n" });
    const r = mount(bridge);
    await viewOf();
    await waitFor(() => expect(r.container.textContent).toContain("Hi"));
    await act(settle);
    r.unmount();
    expect(bridge.replace).not.toHaveBeenCalled();
  });

  it("typing_writes_markdown", async () => {
    const bridge = fakeBridge({ a: "# Hi\n\n* a\n" });
    mount(bridge);
    const view = await viewOf();
    act(() => view.dispatch(view.state.tr.insertText("Oh ", 1)));
    await waitFor(() =>
      expect(bridge.replace).toHaveBeenCalledWith(
        "a",
        expect.stringContaining("# Oh Hi"),
      ),
    );
    expect(bridge.replace).toHaveBeenCalledTimes(1);
  });

  it("an_app_shortcut_or_a_press_elsewhere_writes_at_once", async () => {
    const bridge = fakeBridge({ a: "# Hi\n" });
    mount(bridge);
    const view = await viewOf();
    act(() => view.dispatch(view.state.tr.insertText("Oh ", 1)));
    // Mod+S reads the text right after this key: it can't wait.
    fireEvent.keyDown(view.dom, { key: "s", code: "KeyS", ctrlKey: true });
    expect(bridge.replace).toHaveBeenCalledWith("a", "# Oh Hi\n");
    act(() => view.dispatch(view.state.tr.insertText("!", 6)));
    fireEvent.pointerDown(document.body);
    expect(bridge.replace).toHaveBeenLastCalledWith("a", "# Oh Hi!\n");
  });

  it("outside_change_rerenders_without_writing", async () => {
    const bridge = fakeBridge({ a: "# Hi\n" });
    const r = mount(bridge);
    await viewOf();
    act(() => bridge.outside("a", "# Reloaded\n\nfrom disk\n"));
    await waitFor(() => expect(r.container.textContent).toContain("Reloaded"));
    await act(settle);
    r.unmount();
    expect(bridge.replace).not.toHaveBeenCalled();
  });

  it("read_only_refuses_edits", async () => {
    const bridge = fakeBridge({ a: "# Hi\n" });
    mount(bridge, { readOnly: true });
    const view = await viewOf();
    expect(view.dom.getAttribute("contenteditable")).toBe("false");
    act(() => view.dispatch(view.state.tr.insertText("Oh ", 1)));
    expect(view.state.doc.textContent).toBe("Hi");
    await act(settle);
    expect(bridge.replace).not.toHaveBeenCalled();
  });

  it("ctrl_click_opens_link", async () => {
    const bridge = fakeBridge({ a: "[site](https://example.com)\n" });
    const r = mount(bridge);
    await viewOf();
    const link = await waitFor(() => r.container.querySelector("a")!);
    fireEvent.click(link, { ctrlKey: true, metaKey: true });
    expect(r.props.onOpenLink).toHaveBeenCalledWith("https://example.com");
  });

  it("plain_click_does_not", async () => {
    const bridge = fakeBridge({ a: "[site](https://example.com)\n" });
    const r = mount(bridge);
    await viewOf();
    const link = await waitFor(() => r.container.querySelector("a")!);
    fireEvent.click(link);
    expect(r.props.onOpenLink).not.toHaveBeenCalled();
  });

  it("image_beside_the_note_is_shown", async () => {
    const read = vi.fn(async () => new ArrayBuffer(4));
    setImageReader(read);
    URL.createObjectURL ??= () => "";
    const blob = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:cat");
    const bridge = fakeBridge({ a: "![a cat](img/cat.png)\n" });
    const r = mount(bridge, { base: "C:/notes/a.md" });
    await viewOf();
    const img = await waitFor(() => {
      const el = r.container.querySelector<HTMLImageElement>(".z-md-image img");
      expect(el?.getAttribute("src")).toBe("blob:cat");
      return el!;
    });
    expect(img.alt).toBe("a cat");
    expect(read).toHaveBeenCalledWith("C:/notes/a.md", "img/cat.png");
    blob.mockRestore();
  });

  it("image_that_cant_be_read_shows_alt_text", async () => {
    setImageReader(async () => {
      throw new Error("not granted");
    });
    const bridge = fakeBridge({ a: "![a cat](cat.png)\n" });
    const r = mount(bridge);
    await viewOf();
    await waitFor(() =>
      expect(r.container.textContent).toContain("[image: a cat]"),
    );
  });

  it("web_image_loads_as_is", async () => {
    const bridge = fakeBridge({ a: "![](https://example.com/cat.png)\n" });
    const r = mount(bridge);
    await viewOf();
    const img = await waitFor(() =>
      r.container.querySelector<HTMLImageElement>(".z-md-image img")!,
    );
    expect(img.getAttribute("src")).toBe("https://example.com/cat.png");
  });

  it("image_size_bar_writes_a_width", async () => {
    const bridge = fakeBridge({ a: "![a cat](https://x/cat.png)\n" });
    const r = mount(bridge);
    await viewOf();
    const half = await waitFor(() =>
      r.container.querySelector<HTMLButtonElement>(
        '.z-md-image-sizes button[data-width="50%"]',
      )!,
    );
    fireEvent.click(half);
    await waitFor(() =>
      expect(bridge.text("a")).toBe(
        '<img src="https://x/cat.png" alt="a cat" width="50%">\n',
      ),
    );
    expect(half.getAttribute("aria-pressed")).toBe("true");
    expect(
      r.container.querySelector<HTMLElement>(".z-md-image")!.style.width,
    ).toBe("50%");
    // Original takes the size away: Markdown again.
    fireEvent.click(
      r.container.querySelector('.z-md-image-sizes button[data-width=""]')!,
    );
    await waitFor(() =>
      expect(bridge.text("a")).toBe("![a cat](https://x/cat.png)\n"),
    );
  });

  it("image_corner_drag_writes_pixels", async () => {
    const bridge = fakeBridge({
      a: '<img src="https://x/cat.png" width="200">\n',
    });
    const r = mount(bridge);
    await viewOf();
    const box = await waitFor(() =>
      r.container.querySelector<HTMLElement>(".z-md-image")!,
    );
    expect(box.style.width).toBe("200px");
    box.getBoundingClientRect = () => ({ width: 200 }) as DOMRect;
    const handle = box.querySelector(".z-md-image-handle")!;
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 160, pointerId: 1 });
    const readout = box.querySelector<HTMLElement>(".z-md-image-readout")!;
    expect(readout.textContent).toBe("260 px");
    fireEvent.pointerUp(handle, { clientX: 160, pointerId: 1 });
    await waitFor(() =>
      expect(bridge.text("a")).toBe(
        '<img src="https://x/cat.png" width="260">\n',
      ),
    );
    // A pixel width isn't a preset: the bar says what it is.
    expect(readout.textContent).toBe("260 px");
    expect(readout.hidden).toBe(false);
    expect(box.querySelector('[aria-pressed="true"]')).toBeNull();
  });

  it("image_stays_selected_after_resizing", async () => {
    const bridge = fakeBridge({ a: "![a cat](https://x/cat.png)\n" });
    const r = mount(bridge);
    const view = await viewOf();
    const box = await waitFor(() =>
      r.container.querySelector<HTMLElement>(".z-md-image")!,
    );
    act(() => {
      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)),
      );
    });
    expect(box.classList.contains("is-selected")).toBe(true);
    fireEvent.click(box.querySelector('button[data-width="25%"]')!);
    const sel = view.state.selection;
    expect(sel instanceof NodeSelection && sel.node.attrs.width).toBe("25%");
    expect(
      r.container
        .querySelector(".z-md-image")!
        .classList.contains("is-selected"),
    ).toBe(true);
  });

  it("tab_moves_into_a_selected_images_size_bar", async () => {
    const bridge = fakeBridge({
      a: '<img src="https://x/cat.png" width="50%">\n',
    });
    const r = mount(bridge);
    const view = await viewOf();
    await waitFor(() => r.container.querySelector(".z-md-image")!);
    act(() => {
      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)),
      );
    });
    fireEvent.keyDown(view.dom, { key: "Tab" });
    const half = r.container.querySelector('button[data-width="50%"]');
    expect(document.activeElement).toBe(half);
    // Arrows move between the sizes; Esc goes back to the text.
    fireEvent.keyDown(half!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(
      r.container.querySelector('button[data-width="75%"]'),
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(view.state.selection).toBeInstanceOf(NodeSelection);
  });

  it("image_cant_be_resized_read_only", async () => {
    const bridge = fakeBridge({ a: "![](https://x/cat.png)\n" });
    const r = mount(bridge, { readOnly: true });
    await viewOf();
    const b = await waitFor(() =>
      r.container.querySelector<HTMLButtonElement>(
        '.z-md-image-sizes button[data-width="50%"]',
      )!,
    );
    fireEvent.click(b);
    await new Promise((done) => setTimeout(done, 400));
    expect(bridge.text("a")).toBe("![](https://x/cat.png)\n");
  });

  it("unkeepable_note_falls_back", async () => {
    const bridge = fakeBridge({
      a: "See [the docs][1].\n\n[1]: https://example.com/docs\n",
    });
    const r = mount(bridge);
    await waitFor(() =>
      expect(r.props.onFallback).toHaveBeenCalledWith(
        "This note uses Markdown the rich editor can't keep",
      ),
    );
    expect(r.container.querySelector(".ProseMirror")).toBeNull();
    expect(bridge.replace).not.toHaveBeenCalled();
  });

  it("two_rich_tabs_in_a_split_are_independent", async () => {
    const bridge = fakeBridge({ a: "# One\n", b: "# Two\n" });
    mount(bridge, {}, "a");
    mount(bridge, { focused: false }, "b");
    const [va, vb] = await Promise.all([viewOf("a"), viewOf("b")]);
    expect(va).not.toBe(vb);
    act(() => vb.dispatch(vb.state.tr.insertText("Second ", 1)));
    await waitFor(() =>
      expect(bridge.replace).toHaveBeenCalledWith(
        "b",
        expect.stringContaining("# Second Two"),
      ),
    );
    expect(bridge.replace).not.toHaveBeenCalledWith("a", expect.anything());
    act(() => bridge.outside("a", "# Changed\n"));
    await waitFor(() => expect(va.state.doc.textContent).toBe("Changed"));
    expect(vb.state.doc.textContent).toBe("Second Two");
  });

  it("outside_change_during_create_is_shown_and_not_reverted", async () => {
    const bridge = fakeBridge({ a: "# Before\n" });
    hook.building = () => {
      hook.building = null;
      bridge.outside("a", "# After\n");
    };
    mount(bridge);
    const view = await viewOf();
    await waitFor(() => expect(view.state.doc.textContent).toBe("After"));
    await act(settle);
    expect(bridge.replace).not.toHaveBeenCalled();
    expect(bridge.text("a")).toBe("# After\n");
  });

  it("altgr_keys_do_nothing_structural", async () => {
    const bridge = fakeBridge({ a: "Hi\n" });
    mount(bridge);
    const view = await viewOf();
    // AltGr+7 is "{" on a German layout; AltGr+C is "ć" in Polish.
    for (const [key, code, keyCode] of [
      ["{", "Digit7", 55],
      ["[", "Digit8", 56],
      ["}", "Digit0", 48],
      ["²", "Digit2", 50],
      ["ć", "KeyC", 67],
      ["ź", "KeyX", 88],
    ] as const) {
      fireEvent.keyDown(view.dom, {
        key,
        code,
        keyCode,
        ctrlKey: true,
        altKey: true,
      });
    }
    expect(view.state.doc.childCount).toBe(1);
    expect(view.state.doc.firstChild!.type.name).toBe("paragraph");
    view.state.doc.descendants((n) => {
      expect(n.marks.map((m) => m.type.name)).toEqual([]);
    });
  });

  it("mod_wheel_zooms", async () => {
    const bridge = fakeBridge({ a: "Hi\n" });
    const onZoom = vi.fn();
    mount(bridge, { onZoom });
    const view = await viewOf();
    fireEvent.wheel(view.dom, { deltaY: -100, ctrlKey: true });
    expect(onZoom).toHaveBeenCalledWith(1);
    fireEvent.wheel(view.dom, { deltaY: 100, ctrlKey: true });
    expect(onZoom).toHaveBeenLastCalledWith(-1);
    // A plain wheel just scrolls.
    fireEvent.wheel(view.dom, { deltaY: 100 });
    expect(onZoom).toHaveBeenCalledTimes(2);
  });

  it("a_pending_edit_is_registered_and_flushed_on_request", async () => {
    const bridge = fakeBridge({ a: "# Hi\n" });
    type Sync = { pending(): boolean; flush(): void };
    let sync: Sync | null = null;
    const off = vi.fn();
    const register = vi.fn((_id: string, s: Sync) => {
      sync = s;
      return off;
    });
    const r = mount(bridge, { register });
    const view = await viewOf();
    expect(register).toHaveBeenCalledWith("a", expect.anything());
    expect(sync!.pending()).toBe(false);
    act(() => view.dispatch(view.state.tr.insertText("Oh ", 1)));
    expect(sync!.pending()).toBe(true);
    sync!.flush();
    expect(sync!.pending()).toBe(false);
    expect(bridge.replace).toHaveBeenCalledWith("a", "# Oh Hi\n");
    r.unmount();
    expect(off).toHaveBeenCalled();
  });

  it("turning_read_only_keeps_a_pending_edit", async () => {
    const bridge = fakeBridge({ a: "# Hi\n" });
    const r = mount(bridge);
    const view = await viewOf();
    act(() => view.dispatch(view.state.tr.insertText("Oh ", 1)));
    r.rerender(
      <RichEditor {...r.props} readOnly>
        <Grab id="a" />
      </RichEditor>,
    );
    // Written if the Tab's text still takes it; never silently dropped.
    await waitFor(() =>
      expect(bridge.replace).toHaveBeenCalledWith("a", "# Oh Hi\n"),
    );
  });

  it("an_outside_change_never_drops_a_pending_edit", async () => {
    const bridge = fakeBridge({ a: "# Hi\n" });
    const onConflict = vi.fn();
    mount(bridge, { onConflict });
    const view = await viewOf();
    act(() => view.dispatch(view.state.tr.insertText("Oh ", 1)));
    act(() => bridge.outside("a", "# Other\n"));
    // The edit is kept as the conflict's "mine": the app holds the Tab
    // first, then the edit is written (never cleared, never silent).
    await waitFor(() =>
      expect(bridge.replace).toHaveBeenCalledWith("a", "# Oh Hi\n"),
    );
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(onConflict.mock.invocationCallOrder[0]).toBeLessThan(
      bridge.replace.mock.invocationCallOrder[0],
    );
    expect(view.state.doc.textContent).toBe("Oh Hi");
  });

  it("a_throwing_ui_listener_never_loses_an_edit", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      function Thrower() {
        const rich = useRich();
        useEffect(
          () =>
            rich?.subscribe(() => {
              throw new Error("listener broke");
            }),
          [rich],
        );
        return null;
      }
      const bridge = fakeBridge({ a: "# Hi\n" });
      mount(bridge, { children: <Thrower /> });
      const view = await viewOf();
      act(() => view.dispatch(view.state.tr.insertText("Oh ", 1)));
      await waitFor(() =>
        expect(bridge.replace).toHaveBeenCalledWith("a", "# Oh Hi\n"),
      );
    } finally {
      error.mockRestore();
    }
  });

  it("only_an_app_shortcut_writes_at_once", async () => {
    const bridge = fakeBridge({ a: "# Hi\n" });
    mount(bridge);
    const view = await viewOf();
    act(() => view.dispatch(view.state.tr.insertText("Oh ", 1)));
    // AltGr+E is "ę" in Polish (Ctrl+Alt on Windows): a character, not a
    // Command, so it waits for the debounce like typing.
    fireEvent.keyDown(view.dom, {
      key: "ę",
      code: "KeyE",
      ctrlKey: true,
      altKey: true,
    });
    fireEvent.keyDown(view.dom, {
      key: "Control",
      code: "ControlLeft",
      ctrlKey: true,
    });
    expect(bridge.replace).not.toHaveBeenCalled();
    fireEvent.keyDown(view.dom, { key: "s", code: "KeyS", ctrlKey: true });
    expect(bridge.replace).toHaveBeenCalledWith("a", "# Oh Hi\n");
  });

  it("the_editable_area_is_a_named_textbox", async () => {
    const bridge = fakeBridge({ a: "# Hi\n" });
    mount(bridge);
    const view = await viewOf();
    expect(view.dom.getAttribute("role")).toBe("textbox");
    expect(view.dom.getAttribute("aria-multiline")).toBe("true");
    expect(view.dom.getAttribute("aria-label")).toBe("Rich editor");
  });
});
