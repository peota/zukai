import { describe, expect, it } from "vitest";
import { linkKind, renderMarkdown, slug } from "./render";

const dom = (text: string) => {
  const div = document.createElement("div");
  div.innerHTML = renderMarkdown(text);
  return div;
};

describe("renderMarkdown", () => {
  it("renders GitHub-flavored Markdown", () => {
    const d = dom(
      [
        "# Func",
        "* add **zoom**",
        "",
        "| a | b |",
        "|---|---|",
        "| 1 | 2 |",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
        "~~gone~~",
      ].join("\n"),
    );
    expect(d.querySelector("h1")?.textContent).toBe("Func");
    expect(d.querySelector("h1")?.id).toBe("func");
    expect(d.querySelector("li strong")?.textContent).toBe("zoom");
    expect(d.querySelectorAll("table td")).toHaveLength(2);
    expect(d.querySelector("pre code")?.textContent).toBe("const x = 1;\n");
    expect(d.querySelector("del")?.textContent).toBe("gone");
  });

  it("keeps harmless raw HTML and drops anything that could run or load", () => {
    const d = dom(
      [
        "<b>bold</b>",
        '<script>alert(1)</script><img src=x onerror="alert(2)">',
        '<a href="javascript:alert(3)">x</a>',
        '<iframe src="https://example.com"></iframe>',
        '<p style="color:red" onclick="alert(4)">p</p>',
        "<form><input></form>",
      ].join("\n\n"),
    );
    expect(d.querySelector("b")?.textContent).toBe("bold");
    expect(d.querySelector("script, iframe, form, input")).toBeNull();
    // An image stays, without its handler (a local `src` waits for Rust).
    expect(d.querySelector("img")?.getAttribute("src")).toBeNull();
    // HTML only: no SVG or MathML (their own script and link paths).
    expect(
      dom('<svg><a href="#x"><text>t</text></a></svg>').querySelector("svg"),
    ).toBeNull();
    // Task lists keep their boxes, which can't be ticked.
    const tasks = dom("- [x] done\n- [ ] todo");
    const boxes = tasks.querySelectorAll("input");
    expect(boxes).toHaveLength(2);
    expect([...boxes].every((b) => b.type === "checkbox" && b.disabled)).toBe(
      true,
    );
    expect((boxes[0] as HTMLInputElement).checked).toBe(true);
    expect(d.innerHTML).not.toMatch(/onerror|onclick|javascript:|style=/i);
  });

  it("loads web and data images, and keeps a local one's path aside", () => {
    const d = dom(
      "![a cat](https://example.com/cat.png) ![](img/local.png) " +
        "![x](data:image/png;base64,AAAA) ![](C:/pics/a.png) " +
        "![bad](javascript:alert(1))",
    );
    const imgs = [...d.querySelectorAll("img")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual([
      "https://example.com/cat.png",
      null,
      "data:image/png;base64,AAAA",
      null,
      null,
    ]);
    expect(imgs.map((i) => i.getAttribute("data-z-src"))).toEqual([
      null,
      "img/local.png",
      null,
      "C:/pics/a.png",
      null,
    ]);
    expect(imgs[0].getAttribute("alt")).toBe("a cat");
  });

  it("shows a resized image at its width", () => {
    const d = dom('<img src="img/cat.png" alt="cat" width="50%">');
    const img = d.querySelector("img")!;
    expect(img.getAttribute("width")).toBe("50%");
    // In a paragraph, as in the rich editor: the same width and spacing.
    expect(img.parentElement?.tagName).toBe("P");
    expect(img.getAttribute("data-z-src")).toBe("img/cat.png");
  });

  it("never takes a local path from raw HTML's own attribute", () => {
    const d = dom('<img src="https://x/y.png" data-z-src="secret.png">');
    expect(d.querySelector("img")?.getAttribute("data-z-src")).toBeNull();
  });
});

describe("links", () => {
  it("knows which links it may open", () => {
    expect(linkKind("https://zukai.app")).toBe("web");
    expect(linkKind("HTTP://x")).toBe("web");
    expect(linkKind("mailto:a@b.c")).toBe("web");
    expect(linkKind("#design")).toBe("anchor");
    expect(linkKind("javascript:alert(1)")).toBeNull();
    expect(linkKind("C:/notes/a.md")).toBeNull();
    expect(linkKind("file:///etc/passwd")).toBeNull();
  });

  it("slugs headings like GitHub", () => {
    expect(slug("Hello, World")).toBe("hello-world");
    expect(slug("  Zoom in / out ")).toBe("zoom-in--out");
  });
});

describe("renderMarkdown direction", () => {
  it("gives each block the direction of its own text", () => {
    const d = dom(
      [
        "# כותרת",
        "",
        "English first, then עברית.",
        "",
        "- פריט ראשון",
        "  - nested item",
        "",
        "> ציטוט",
        "",
        "```",
        "שלום = 1",
        "```",
      ].join("\n"),
    );
    expect(d.querySelector("h1")?.getAttribute("dir")).toBe("rtl");
    expect(d.querySelector("p")?.getAttribute("dir")).toBe("ltr");
    expect(d.querySelector("ul")?.getAttribute("dir")).toBe("rtl");
    expect(d.querySelector("li")?.getAttribute("dir")).toBe("rtl");
    expect(d.querySelector("li li")?.getAttribute("dir")).toBe("ltr");
    expect(d.querySelector("blockquote")?.getAttribute("dir")).toBe("rtl");
    expect(d.querySelector("pre")?.getAttribute("dir")).toBe("ltr");
  });

  it("keeps a dir written in the note's own HTML", () => {
    const d = dom('<p dir="rtl">plain English</p>');
    expect(d.querySelector("p")?.getAttribute("dir")).toBe("rtl");
  });
});
