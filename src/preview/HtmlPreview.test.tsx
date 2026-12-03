import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTextFeed } from "../markdown/MarkdownPreview";
import type { TabState } from "../model/types";
import type { PreviewSite, PreviewTarget } from "./api";
import { HtmlPreview } from "./HtmlPreview";
import { detectPlatform, matchShortcut } from "../app/shortcuts";

const api = vi.hoisted(() => ({
  previewOpen: vi.fn(),
  previewOverlay: vi.fn(async () => {}),
}));
vi.mock("./api", () => api);

const site = (port: number, over: Partial<PreviewSite> = {}): PreviewSite => ({
  url: `http://127.0.0.1:${port}/index.html`,
  origin: `http://127.0.0.1:${port}`,
  root: "C:\\site",
  refused: null,
  ...over,
});

const fileTab = (path = "C:\\site\\index.html") =>
  ({
    id: "h",
    kind: "text",
    title: "index.html",
    language: "html",
    preview: "split",
    file: { path, held: null },
  }) as unknown as TabState;

function setup(tab: TabState = fileTab()) {
  const onSite = vi.fn();
  const onOpenLink = vi.fn();
  const loadContent = vi.fn(async () => "<p>hi</p>");
  const feed = createTextFeed();
  const el = (t: TabState) => (
    <HtmlPreview
      tab={t}
      feed={feed}
      loadContent={loadContent}
      onSite={onSite}
      onOpenLink={onOpenLink}
    />
  );
  const r = render(el(tab));
  return {
    ...r,
    onSite,
    onOpenLink,
    loadContent,
    rerenderTab: (t: TabState) => r.rerender(el(t)),
  };
}

const frame = () => screen.getByTitle("HTML preview") as HTMLIFrameElement;

/** A message as the frame's page would post it. */
function post(data: unknown, origin: string, source?: Window | null) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data,
        origin,
        source: source === undefined ? frame().contentWindow : source,
      }),
    );
  });
}

/** `navigator.userActivation`, as WebView2 and WebKit report it. */
function activation(isActive: boolean) {
  Object.defineProperty(navigator, "userActivation", {
    value: { isActive, hasBeenActive: isActive },
    configurable: true,
  });
}

beforeEach(() => {
  // A real forwarded press: the window is focused, with a fresh gesture.
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  activation(true);
  api.previewOpen.mockReset();
  api.previewOverlay.mockClear();
  api.previewOpen.mockImplementation(async (t: PreviewTarget) =>
    site("path" in t && t.path.includes("other") ? 5002 : 5001),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  // @ts-expect-error removing the own-property stub
  delete navigator.userActivation;
});

/** Posts each key from the focused frame; the keydowns that reached the App. */
function forward(keys: Record<string, unknown>[]): KeyboardEvent[] {
  frame().focus();
  const seen: KeyboardEvent[] = [];
  const onKey = (e: KeyboardEvent) => seen.push(e);
  window.addEventListener("keydown", onKey);
  for (const k of keys) post({ zukai: "key", ...k }, site(5001).origin);
  window.removeEventListener("keydown", onKey);
  return seen;
}

const ctrlShiftV = {
  key: "V",
  code: "KeyV",
  ctrlKey: true,
  metaKey: false,
  altKey: false,
  shiftKey: true,
};

describe("HtmlPreview", () => {
  it("renders the site in a sandboxed iframe", async () => {
    const { onSite } = setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    expect(frame().getAttribute("sandbox")).toBe(
      "allow-scripts allow-same-origin allow-forms allow-modals",
    );
    expect(api.previewOpen).toHaveBeenCalledWith({
      path: "C:\\site\\index.html",
    });
    expect(onSite).toHaveBeenLastCalledWith("h", site(5001));
  });

  it("shows the editor background while the site opens", () => {
    api.previewOpen.mockReturnValue(new Promise(() => {}));
    const { container } = setup();
    expect(screen.queryByTitle("HTML preview")).toBeNull();
    expect(container.firstElementChild?.className).toContain("bg-editor");
  });

  it("reports no site on unmount", async () => {
    const { onSite, unmount } = setup();
    await waitFor(() => expect(onSite).toHaveBeenCalledWith("h", site(5001)));
    unmount();
    expect(onSite).toHaveBeenLastCalledWith("h", null);
  });

  it("opens a Scratchpad by its id, after pushing its text", async () => {
    const pad = { ...fileTab(), id: "s", file: undefined } as TabState;
    const { loadContent } = setup(pad);
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    expect(loadContent).toHaveBeenCalledWith("s");
    expect(api.previewOverlay).toHaveBeenCalledWith(
      { scratchpad: "s" },
      "<p>hi</p>",
    );
    expect(api.previewOpen).toHaveBeenCalledWith({ scratchpad: "s" });
  });

  it("shows the refused notice", async () => {
    api.previewOpen.mockResolvedValue(
      site(5001, { root: null, refused: "C:\\Users\\me\\Downloads" }),
    );
    setup();
    expect(
      await screen.findByText(
        "Local files aren't loaded from C:\\Users\\me\\Downloads. Move the page into its own folder to preview it with its files.",
      ),
    ).toBeTruthy();
    expect(frame().src).toBe(site(5001).url);
  });

  it("reopens the site when the File path changes", async () => {
    const { rerenderTab, onSite } = setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    rerenderTab(fileTab("C:\\other\\index.html"));
    await waitFor(() => expect(frame().src).toBe(site(5002).url));
    expect(api.previewOpen).toHaveBeenCalledTimes(2);
    expect(api.previewOpen).toHaveBeenLastCalledWith({
      path: "C:\\other\\index.html",
    });
    expect(onSite).toHaveBeenLastCalledWith("h", site(5002));
  });

  it("re-dispatches forwarded keys when the frame is focused", async () => {
    setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    frame().focus();
    expect(document.activeElement).toBe(frame());
    const seen: KeyboardEvent[] = [];
    const onKey = (e: KeyboardEvent) => seen.push(e);
    window.addEventListener("keydown", onKey);
    post(
      {
        zukai: "key",
        key: "V",
        code: "KeyV",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
      },
      site(5001).origin,
    );
    window.removeEventListener("keydown", onKey);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      key: "V",
      code: "KeyV",
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: true,
      bubbles: true,
    });
  });

  it("ignores forwarded keys while the frame is not focused", async () => {
    setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    expect(document.activeElement).not.toBe(frame());
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    // A page script posting a shortcut itself, with no keypress.
    post(
      { zukai: "key", key: "w", code: "KeyW", ctrlKey: true },
      site(5001).origin,
    );
    window.removeEventListener("keydown", seen);
    expect(seen).not.toHaveBeenCalled();
  });

  it("never forwards quit from the frame", async () => {
    setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    frame().focus();
    const seen: KeyboardEvent[] = [];
    const onKey = (e: KeyboardEvent) => seen.push(e);
    window.addEventListener("keydown", onKey);
    const quits = [
      { key: "q", code: "KeyQ", ctrlKey: true },
      { key: "q", code: "KeyQ", metaKey: true },
      { key: "Q", code: "KeyQ", ctrlKey: true },
    ];
    for (const k of quits) post({ zukai: "key", ...k }, site(5001).origin);
    window.removeEventListener("keydown", onKey);
    const p = detectPlatform();
    // At least one of them is this platform's quit.
    expect(
      quits.some(
        (k) =>
          matchShortcut(
            {
              shiftKey: false,
              altKey: false,
              ctrlKey: false,
              metaKey: false,
              ...k,
            },
            p,
          )?.type === "quit",
      ),
    ).toBe(true);
    expect(seen.filter((e) => matchShortcut(e, p)?.type === "quit")).toEqual(
      [],
    );
  });

  it("ignores messages from other origins", async () => {
    const { onOpenLink } = setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    // Focused, so only the origin and source checks can refuse the keys.
    frame().focus();
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    const key = { zukai: "key", key: "w", ctrlKey: true };
    post(key, "http://127.0.0.1:9999");
    post(key, "https://evil.test");
    // The right origin, but not from this frame.
    post(key, site(5001).origin, window);
    post({ zukai: "open", url: "https://x.test/" }, "https://evil.test");
    window.removeEventListener("keydown", seen);
    expect(seen).not.toHaveBeenCalled();
    expect(onOpenLink).not.toHaveBeenCalled();
  });

  it("opens popups in the system browser", async () => {
    const { onOpenLink } = setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    post({ zukai: "open", url: "https://x.test/" }, site(5001).origin);
    expect(onOpenLink).toHaveBeenCalledWith("https://x.test/");
  });

  it("ignores open for non-http urls", async () => {
    const { onOpenLink } = setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    for (const url of [
      "javascript:alert(1)",
      "file:///C:/x",
      "mailto:a@b.test",
      "not a url",
      42,
    ]) {
      post({ zukai: "open", url }, site(5001).origin);
    }
    expect(onOpenLink).not.toHaveBeenCalled();
  });

  it("ignores forwarded keys without transient user activation", async () => {
    setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    // The control: with activation the same key reaches the App.
    expect(forward([ctrlShiftV])).toHaveLength(1);
    activation(false);
    expect(forward([ctrlShiftV])).toEqual([]);
  });

  it("ignores forwarded keys while the window lacks focus", async () => {
    setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    vi.mocked(document.hasFocus).mockReturnValue(false);
    expect(forward([ctrlShiftV])).toEqual([]);
  });

  it("never forwards terminal-starting commands", async () => {
    setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    const p = detectPlatform();
    const keys = [
      // Ctrl+` (toggle terminal) and Ctrl+Shift+` (new terminal).
      { key: "`", code: "Backquote", ctrlKey: true },
      { key: "~", code: "Backquote", ctrlKey: true, shiftKey: true },
      // Mod+J (start agent menu), Mod+Shift+G (Git panel, runs git).
      { key: "j", code: "KeyJ", ctrlKey: true },
      { key: "j", code: "KeyJ", metaKey: true },
      { key: "G", code: "KeyG", ctrlKey: true, shiftKey: true },
      { key: "G", code: "KeyG", metaKey: true, shiftKey: true },
    ];
    const refused = ["newTerminal", "toggleTerminal", "agentMenu", "toggleGit"];
    const types = keys.map(
      (k) =>
        matchShortcut(
          {
            shiftKey: false,
            altKey: false,
            ctrlKey: false,
            metaKey: false,
            ...k,
          },
          p,
        )?.type,
    );
    // This platform reads each refused command from one of the keys.
    for (const t of refused) expect(types).toContain(t);
    const seen = forward(keys);
    expect(
      seen.filter((e) => refused.includes(matchShortcut(e, p)?.type ?? "")),
    ).toEqual([]);
  });

  it("ignores open without transient user activation", async () => {
    const { onOpenLink } = setup();
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    activation(false);
    post({ zukai: "open", url: "https://x.test/" }, site(5001).origin);
    activation(true);
    vi.mocked(document.hasFocus).mockReturnValue(false);
    post({ zukai: "open", url: "https://y.test/" }, site(5001).origin);
    expect(onOpenLink).not.toHaveBeenCalled();
  });

  it("shows the missing-file notice", async () => {
    // A File whose file (or folder) is gone.
    const gone = {
      ...fileTab(),
      file: { path: "C:\\site\\index.html", held: "missing" },
    } as unknown as TabState;
    const { rerenderTab, unmount } = setup(gone);
    expect(
      await screen.findByText("This page's file is missing."),
    ).toBeTruthy();
    expect(screen.queryByText("Can't start the preview")).toBeNull();
    expect(screen.queryByTitle("HTML preview")).toBeNull();
    expect(api.previewOpen).not.toHaveBeenCalled();
    // Back on disk: the page opens.
    rerenderTab(fileTab());
    await waitFor(() => expect(frame().src).toBe(site(5001).url));
    unmount();

    // A Library File whose folder is gone is no longer granted.
    api.previewOpen.mockRejectedValue({
      kind: "not_granted",
      message: "this path was not opened by the user",
    });
    setup();
    expect(
      await screen.findByText("This page's file is missing."),
    ).toBeTruthy();
    expect(screen.queryByText("Can't start the preview")).toBeNull();
    expect(screen.queryByText(/not opened by the user/)).toBeNull();
  });

  it("shows an error notice when the server can't start", async () => {
    api.previewOpen.mockRejectedValue({
      kind: "io",
      message: "address in use",
    });
    const { onSite } = setup();
    expect(await screen.findByText("Can't start the preview")).toBeTruthy();
    expect(screen.getByText("address in use")).toBeTruthy();
    expect(screen.queryByTitle("HTML preview")).toBeNull();
    expect(onSite).not.toHaveBeenCalledWith("h", expect.anything());
  });
});
