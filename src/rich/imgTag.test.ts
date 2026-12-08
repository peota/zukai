import { describe, expect, it } from "vitest";
import { imgTag, parseImgTag } from "./imgTag";
import { canKeep, roundTrip } from "./richMarkdown";

describe("parseImgTag", () => {
  it("reads a lone img with a width", () => {
    expect(
      parseImgTag(`<img width=300 src='a b.png' alt="a &amp; b" />`),
    ).toEqual({ src: "a b.png", alt: "a & b", title: "", width: "300" });
    expect(parseImgTag('<IMG SRC="x.png" WIDTH="50%">')?.width).toBe("50%");
  });

  it("leaves any other HTML as HTML", () => {
    for (const html of [
      '<img src="x.png" style="float:left">',
      '<img src="x.png" width="300" height="20">',
      '<img alt="no src">',
      '<img src="x.png" width="12em">',
      '<img src="a.png"><img src="b.png">',
      '<img src="x.png" src="y.png">',
      "<p>x</p>",
    ]) {
      expect(parseImgTag(html), html).toBeNull();
    }
  });

  it("writes what it reads", () => {
    const img = { src: 'a"b.png', alt: "<cat>", title: "t", width: "40%" };
    expect(parseImgTag(imgTag(img))).toEqual(img);
  });
});

describe("resized images in the rich editor", () => {
  it("keep their tag, however it was spelled", async () => {
    for (const text of [
      '<img src="cat.png" alt="a cat" width="300">\n',
      "Look <img width=120 src=cat.png> here.\n",
      "![plain](cat.png)\n",
    ]) {
      expect(await canKeep(text), text).toBe(true);
    }
    expect(await roundTrip("<img width=300 src=cat.png>\n")).toBe(
      '<img src="cat.png" width="300">\n',
    );
  });
});
