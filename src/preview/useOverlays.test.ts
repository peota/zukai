import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTextFeed } from "../markdown/MarkdownPreview";
import type { TabState } from "../model/types";
import { OVERLAY_DEBOUNCE_MS, useOverlays } from "./useOverlays";

const api = vi.hoisted(() => ({
  previewOverlay: vi.fn(async () => {}),
  previewOpen: vi.fn(),
}));
vi.mock("./api", () => api);

const fileTab = (unsaved: boolean, path = "/site/a.css") =>
  ({
    id: "f",
    kind: "text",
    title: "a.css",
    language: "css",
    file: { path, held: null, ...(unsaved ? { unsaved: true } : {}) },
  }) as unknown as TabState;

const scratchpad = {
  id: "s",
  kind: "text",
  title: "Untitled",
  language: "html",
  preview: "split",
} as unknown as TabState;

/** An HTML Tab "h" shown in Split or Preview: Files' overlays apply. */
const shown = new Set(["h"]);

/** Lets the hook's promise chains (loadContent, previewOverlay) settle. */
const settle = () => act(async () => {});

function setup(tabs: TabState[], previewing = new Set<string>()) {
  const feed = createTextFeed();
  const loadContent = vi.fn(async (id: string) => `loaded ${id}`);
  const r = renderHook(
    (p: { tabs: TabState[]; previewing: Set<string> }) =>
      useOverlays(p.tabs, feed, p.previewing, loadContent),
    { initialProps: { tabs, previewing } },
  );
  return { ...r, feed, loadContent };
}

beforeEach(() => {
  api.previewOverlay.mockClear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("useOverlays", () => {
  it("pushes overlays once per quiet period", async () => {
    const { feed } = setup([fileTab(true)], shown);
    // An unsaved Tab is pushed as it's first seen (a restored Session).
    await settle();
    api.previewOverlay.mockClear();
    for (let i = 1; i <= 5; i++) {
      act(() => feed.publish("f", `text ${i}`));
      act(() => vi.advanceTimersByTime(50));
    }
    expect(api.previewOverlay).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(OVERLAY_DEBOUNCE_MS - 51));
    expect(api.previewOverlay).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    await settle();
    expect(api.previewOverlay).toHaveBeenCalledTimes(1);
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { path: "/site/a.css" },
      "text 5",
    );
  });

  it("does not push a clean File Tab", async () => {
    const { feed, loadContent } = setup([fileTab(false)], shown);
    act(() => feed.publish("f", "edited"));
    act(() => vi.advanceTimersByTime(OVERLAY_DEBOUNCE_MS * 2));
    await settle();
    expect(api.previewOverlay).not.toHaveBeenCalled();
    expect(loadContent).not.toHaveBeenCalled();
  });

  it("pushes a File Tab's text when it becomes unsaved", async () => {
    const { rerender } = setup([fileTab(false)], shown);
    rerender({ tabs: [fileTab(true)], previewing: shown });
    await settle();
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { path: "/site/a.css" },
      "loaded f",
    );
  });

  it("clears the overlay when the Tab is saved", async () => {
    const { rerender } = setup([fileTab(true)], shown);
    await settle();
    api.previewOverlay.mockClear();
    rerender({ tabs: [fileTab(false)], previewing: shown });
    await settle();
    expect(api.previewOverlay).toHaveBeenCalledTimes(1);
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { path: "/site/a.css" },
      null,
    );
  });

  it("drops a pending push when the Tab is saved", async () => {
    const { feed, rerender } = setup([fileTab(true)], shown);
    await settle();
    act(() => feed.publish("f", "late"));
    rerender({ tabs: [fileTab(false)], previewing: shown });
    await settle();
    api.previewOverlay.mockClear();
    act(() => vi.advanceTimersByTime(OVERLAY_DEBOUNCE_MS));
    await settle();
    expect(api.previewOverlay).not.toHaveBeenCalled();
  });

  it("clears on close", async () => {
    const { rerender } = setup([fileTab(true)], shown);
    await settle();
    api.previewOverlay.mockClear();
    rerender({ tabs: [], previewing: shown });
    await settle();
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { path: "/site/a.css" },
      null,
    );
  });

  it("moves the overlay when an unsaved Tab's path changes", async () => {
    const { rerender } = setup([fileTab(true)], shown);
    await settle();
    api.previewOverlay.mockClear();
    rerender({ tabs: [fileTab(true, "/site/b.css")], previewing: shown });
    await settle();
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { path: "/site/a.css" },
      null,
    );
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { path: "/site/b.css" },
      "loaded f",
    );
  });

  it("pushes a previewed HTML Scratchpad on open and on edit", async () => {
    const { feed, rerender, loadContent } = setup([scratchpad]);
    act(() => feed.publish("s", "not previewed"));
    act(() => vi.advanceTimersByTime(OVERLAY_DEBOUNCE_MS));
    await settle();
    expect(api.previewOverlay).not.toHaveBeenCalled();

    rerender({ tabs: [scratchpad], previewing: new Set(["s"]) });
    await settle();
    expect(loadContent).toHaveBeenCalledWith("s");
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { scratchpad: "s" },
      "loaded s",
    );

    api.previewOverlay.mockClear();
    act(() => feed.publish("s", "<p>edited</p>"));
    act(() => vi.advanceTimersByTime(OVERLAY_DEBOUNCE_MS));
    await settle();
    expect(api.previewOverlay).toHaveBeenCalledTimes(1);
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { scratchpad: "s" },
      "<p>edited</p>",
    );
  });

  it("pushes a Scratchpad's newer text when its preview opens again", async () => {
    const { feed, rerender } = setup([scratchpad], new Set(["s"]));
    await settle();
    rerender({ tabs: [scratchpad], previewing: new Set() });
    await settle();
    // Its page stays on its site (Open in browser may still show it).
    expect(api.previewOverlay).not.toHaveBeenCalledWith(
      { scratchpad: "s" },
      null,
    );
    act(() => feed.publish("s", "while hidden"));
    act(() => vi.advanceTimersByTime(OVERLAY_DEBOUNCE_MS));
    await settle();
    api.previewOverlay.mockClear();
    rerender({ tabs: [scratchpad], previewing: new Set(["s"]) });
    await settle();
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { scratchpad: "s" },
      "loaded s",
    );
    // Closing it clears the page it left.
    api.previewOverlay.mockClear();
    rerender({ tabs: [], previewing: new Set() });
    await settle();
    expect(api.previewOverlay).toHaveBeenCalledWith({ scratchpad: "s" }, null);
  });

  it("never pushes a Scratchpad that isn't HTML", async () => {
    const md = { ...scratchpad, language: "markdown" } as TabState;
    const { feed } = setup([md], new Set(["s"]));
    act(() => feed.publish("s", "# hi"));
    act(() => vi.advanceTimersByTime(OVERLAY_DEBOUNCE_MS));
    await settle();
    expect(api.previewOverlay).not.toHaveBeenCalled();
  });

  it("does not push dirty Files while nothing is previewed", async () => {
    const { feed, rerender, loadContent } = setup([fileTab(true)]);
    await settle();
    act(() => feed.publish("f", "edited"));
    act(() => vi.advanceTimersByTime(OVERLAY_DEBOUNCE_MS * 2));
    await settle();
    // Nor when another File becomes unsaved.
    const other = { ...fileTab(true, "/site/b.css"), id: "g" } as TabState;
    rerender({ tabs: [fileTab(true), other], previewing: new Set() });
    await settle();
    expect(api.previewOverlay).not.toHaveBeenCalled();
    expect(loadContent).not.toHaveBeenCalled();
  });

  it("pushes dirty Files when the first preview opens", async () => {
    const { rerender } = setup([fileTab(true)]);
    await settle();
    expect(api.previewOverlay).not.toHaveBeenCalled();
    rerender({ tabs: [fileTab(true)], previewing: shown });
    await settle();
    expect(api.previewOverlay).toHaveBeenCalledTimes(1);
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { path: "/site/a.css" },
      "loaded f",
    );
  });

  it("clears File overlays when the last preview closes", async () => {
    const { feed, rerender } = setup([fileTab(true)], shown);
    await settle();
    act(() => feed.publish("f", "late"));
    api.previewOverlay.mockClear();
    rerender({ tabs: [fileTab(true)], previewing: new Set() });
    await settle();
    expect(api.previewOverlay).toHaveBeenCalledTimes(1);
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { path: "/site/a.css" },
      null,
    );
    // The edit pending at the close is dropped, not pushed.
    act(() => vi.advanceTimersByTime(OVERLAY_DEBOUNCE_MS));
    await settle();
    expect(api.previewOverlay).toHaveBeenCalledTimes(1);
  });

  it("swallows overlay errors", async () => {
    api.previewOverlay.mockRejectedValueOnce({ kind: "not_granted" });
    const { rerender } = setup([fileTab(true)], shown);
    await settle();
    rerender({ tabs: [], previewing: shown });
    await settle();
    expect(api.previewOverlay).toHaveBeenLastCalledWith(
      { path: "/site/a.css" },
      null,
    );
  });
});
