import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import client from "../../src-tauri/src/preview/client.js?raw";

let post: ReturnType<typeof vi.fn>;
let reload: ReturnType<typeof vi.fn>;
let added: [string, EventListenerOrEventListenerObject, unknown][] = [];

function key(init: KeyboardEventInit & { altGr?: boolean }) {
  const { altGr, ...rest } = init;
  const e = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...rest,
  });
  if (altGr) e.getModifierState = (s) => s === "AltGraph";
  document.body.dispatchEvent(e);
  return e;
}

beforeEach(() => {
  post = vi.fn();
  reload = vi.fn();
  added = [];
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((t, l, o) => {
    added.push([t, l, o]);
    add(t, l, o);
  });
  vi.stubGlobal(
    "EventSource",
    class {
      addEventListener() {}
    },
  );
  Object.defineProperty(window, "top", { value: {}, configurable: true });
  Object.defineProperty(window, "parent", {
    value: { postMessage: post },
    configurable: true,
  });
  vi.stubGlobal("open", window.open);
  const loc = {
    href: location.href,
    origin: location.origin,
    reload,
  };
  new Function("location", client)(loc);
});

afterEach(() => {
  for (const [t, l, o] of added) window.removeEventListener(t, l, o as boolean);
  vi.restoreAllMocks();
  // @ts-expect-error restoring the own-property shadow
  delete window.top;
  // @ts-expect-error restoring the own-property shadow
  delete window.parent;
  vi.unstubAllGlobals();
});

describe("preview client script", () => {
  it("forwards Ctrl+Shift+V", () => {
    const e = key({ key: "V", code: "KeyV", ctrlKey: true, shiftKey: true });
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        zukai: "key",
        key: "V",
        ctrlKey: true,
        shiftKey: true,
      }),
      "*",
    );
    expect(e.defaultPrevented).toBe(true);
  });

  it("does not forward Ctrl+C", () => {
    const e = key({ key: "c", code: "KeyC", ctrlKey: true });
    expect(post).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("does not forward plain typing", () => {
    key({ key: "a", code: "KeyA" });
    key({ key: "A", code: "KeyA", shiftKey: true });
    expect(post).not.toHaveBeenCalled();
  });

  it("routes target=_blank to open", () => {
    document.body.innerHTML = '<a id="l" href="/x.html" target="_blank">x</a>';
    const e = new MouseEvent("click", { bubbles: true, cancelable: true });
    document.getElementById("l")!.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(post).toHaveBeenCalledWith(
      { zukai: "open", url: new URL("/x.html", location.href).href },
      "*",
    );
  });

  it("window.open posts open with absolute url", () => {
    const r = window.open("/y.html");
    expect(r).toBeNull();
    expect(post).toHaveBeenCalledWith(
      { zukai: "open", url: new URL("/y.html", location.href).href },
      "*",
    );
  });

  it("forwards Ctrl+Shift+V exactly once", () => {
    key({ key: "V", code: "KeyV", ctrlKey: true, shiftKey: true });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("does not forward AltGr characters", () => {
    const e = key({ key: "@", ctrlKey: true, altKey: true, altGr: true });
    key({ key: "AltGraph", altKey: true, ctrlKey: true });
    expect(post).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("does not forward Option-only characters", () => {
    const e = key({ key: "™", altKey: true });
    expect(post).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("Ctrl+Shift+Z is left to the page", () => {
    const e = key({ key: "Z", ctrlKey: true, shiftKey: true });
    expect(post).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("Ctrl+Shift+R reloads", () => {
    const e = key({ key: "R", ctrlKey: true, shiftKey: true });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });

  it("F5 reloads", () => {
    key({ key: "F5" });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
  });

  it("Ctrl+P is forwarded and prevented", () => {
    // Quick Open, and never the page's print dialog.
    const a = key({ key: "p", code: "KeyP", ctrlKey: true });
    const b = key({ key: "P", code: "KeyP", ctrlKey: true, shiftKey: true });
    expect(a.defaultPrevented && b.defaultPrevented).toBe(true);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ zukai: "key", key: "p", ctrlKey: true }),
      "*",
    );
  });

  it("Ctrl+Tab is forwarded", () => {
    const a = key({ key: "Tab", code: "Tab", ctrlKey: true });
    const b = key({ key: "Tab", code: "Tab", ctrlKey: true, shiftKey: true });
    expect(a.defaultPrevented && b.defaultPrevented).toBe(true);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        zukai: "key",
        key: "Tab",
        code: "Tab",
        ctrlKey: true,
        shiftKey: true,
      }),
      "*",
    );
  });

  it("plain Tab is left to the page", () => {
    const a = key({ key: "Tab", code: "Tab" });
    const b = key({ key: "Tab", code: "Tab", shiftKey: true });
    // Ctrl+Alt+Tab and Cmd+Tab are the system's.
    const c = key({ key: "Tab", code: "Tab", ctrlKey: true, altKey: true });
    const d = key({ key: "Tab", code: "Tab", metaKey: true });
    expect(post).not.toHaveBeenCalled();
    expect([a, b, c, d].some((e) => e.defaultPrevented)).toBe(false);
  });

  it("Ctrl+Backspace and Ctrl+ArrowLeft are left to the page", () => {
    const a = key({ key: "Backspace", ctrlKey: true });
    const b = key({ key: "ArrowLeft", ctrlKey: true });
    expect(post).not.toHaveBeenCalled();
    expect(a.defaultPrevented || b.defaultPrevented).toBe(false);
  });

  it("F2 is forwarded", () => {
    const e = key({ key: "F2", code: "F2" });
    expect(post).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });
});
