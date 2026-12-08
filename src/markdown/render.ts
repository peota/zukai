import DOMPurify from "dompurify";
import { Marked } from "marked";
import { DIRECTED_TAGS, textDirection } from "./direction";
import { imageSource, LOCAL_SRC } from "./images";

const md = new Marked({ gfm: true, breaks: false, async: false });
// A resized image on a line of its own (`<img … width>`) sits in a paragraph,
// as in the rich editor: the same prose measure for its width, and the same
// spacing around it.
md.use({
  renderer: {
    html({ text, block }) {
      return block && /^\s*<img\b[^<>]*>\s*$/i.test(text)
        ? `<p>${text.trim()}</p>\n`
        : false;
    },
  },
});

/**
 * A link the preview may open: web and mail links (in the browser) and
 * links to a heading of the same page. Anything else (a file path,
 * `javascript:`) is shown but does nothing.
 */
export function linkKind(href: string): "web" | "anchor" | null {
  const h = href.trim();
  if (h.startsWith("#")) return "anchor";
  return /^(https?:\/\/|mailto:)/i.test(h) ? "web" : null;
}

/** A heading's anchor id, as GitHub makes them ("Hello, World" → "hello-world"). */
export function slug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s/g, "-");
}

const purifier = DOMPurify();
purifier.addHook("beforeSanitizeAttributes", (node) => {
  // Web and data images load as they are; a local one (beside the note) is
  // read by Rust later, so its path is kept aside (the sanitizer would drop
  // a `C:\…` path). Anything else never loads.
  if (node.tagName !== "IMG") return;
  const src = node.getAttribute("src");
  node.removeAttribute(LOCAL_SRC);
  const source = imageSource(src);
  if (source?.kind !== "url") node.removeAttribute("src");
  if (source?.kind === "local") node.setAttribute(LOCAL_SRC, source.src);
});
purifier.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "IMG") {
    node.setAttribute("referrerpolicy", "no-referrer");
    return;
  }
  // A task list's box ("- [x] done") stays, read-only; no other input does.
  if (node.tagName === "INPUT") {
    if (node.getAttribute("type") === "checkbox") {
      node.setAttribute("disabled", "");
    } else {
      node.remove();
    }
    return;
  }
  if (/^H[1-6]$/.test(node.tagName) && !node.id) {
    node.id = slug(node.textContent ?? "");
  }
  if (node.tagName === "A") node.setAttribute("rel", "noreferrer");
  // Each block reads in the direction of its own text (Hebrew, Arabic…),
  // unless the note's own HTML says otherwise; code reads left to right.
  if (node.hasAttribute("dir")) return;
  if (node.tagName === "PRE") {
    node.setAttribute("dir", "ltr");
  } else if (DIRECTED_TAGS.has(node.tagName)) {
    const dir = textDirection(node.textContent ?? "");
    if (dir) node.setAttribute("dir", dir);
  }
});

/**
 * `text` as safe HTML: GitHub-flavored Markdown, with raw HTML in it kept
 * only to a harmless subset (no scripts, event handlers, styles, frames or
 * forms).
 */
export function renderMarkdown(text: string): string {
  const html = md.parse(text) as string;
  return purifier.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "button", "iframe", "textarea", "select"],
    FORBID_ATTR: ["style"],
  });
}
