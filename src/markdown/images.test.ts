import { describe, expect, it } from "vitest";
import { imageSource } from "./images";

describe("imageSource", () => {
  it("loads web and data images as they are", () => {
    for (const url of [
      "https://example.com/a.png",
      "HTTP://x/y.gif",
      "data:image/png;base64,AAAA",
    ]) {
      expect(imageSource(url)).toEqual({ kind: "url", url });
    }
  });

  it("reads local paths and file: URLs through Rust", () => {
    for (const src of [
      "img/a.png",
      "./a b.png",
      "../shared/a.svg",
      "/home/me/a.png",
      "C:\\pics\\a.png",
      "C:/pics/a.png",
      "file:///C:/pics/a.png",
    ]) {
      expect(imageSource(src)).toEqual({ kind: "local", src });
    }
  });

  it("never loads anything else", () => {
    for (const src of [
      "",
      "  ",
      null,
      "javascript:alert(1)",
      "data:text/html,x",
      "ftp://x/a.png",
    ]) {
      expect(imageSource(src)).toBeNull();
    }
  });
});
