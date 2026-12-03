import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import client from "../../src-tauri/src/preview/client.js?raw";

let post: ReturnType<typeof vi.fn>;

function key(init: KeyboardEventInit) {
  const e = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  document.body.dispatchEvent(e);
  return e;
}

beforeEach(() => {
  post = vi.fn();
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
  new Function(client)();
});

afterEach(() => {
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
});
