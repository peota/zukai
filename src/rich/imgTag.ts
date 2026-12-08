/**
 * A resized image in a note: Markdown has no size, so one is written as an
 * HTML `<img>` with a `width` (as GitHub and most viewers read it). Only a
 * lone `<img>` with nothing but `src`, `alt`, `title` and `width` is read as
 * an image; any other HTML stays HTML.
 */

export interface ImgTag {
  src: string;
  alt: string;
  title: string;
  /** Pixels ("300") or a share of the column ("50%"); "" for none. */
  width: string;
}

/** A width the editor writes and reads: whole pixels or a whole percent. */
export const WIDTH = /^(?:[1-9]\d{0,4}|(?:[1-9]\d?|100)%)$/;

const TAG = /^<img(\s[^<>]*?)?\s*\/?>$/i;
const ATTR =
  /\s*([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
const ALLOWED = new Set(["src", "alt", "title", "width"]);

const ENTITIES: Record<string, string> = {
  amp: "&",
  quot: '"',
  lt: "<",
  gt: ">",
  apos: "'",
  "#39": "'",
};
const decode = (s: string) =>
  s.replace(/&(amp|quot|lt|gt|apos|#39);/g, (_, e: string) => ENTITIES[e]);
const encode = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** The image `html` is, or null when it's any other HTML. */
export function parseImgTag(html: string): ImgTag | null {
  const m = TAG.exec(html.trim());
  if (!m) return null;
  const rest = m[1] ?? "";
  const attrs = new Map<string, string>();
  ATTR.lastIndex = 0;
  while (ATTR.lastIndex < rest.length) {
    const start = ATTR.lastIndex;
    const a = ATTR.exec(rest);
    if (!a) {
      // Only trailing space may be left.
      if (rest.slice(start).trim()) return null;
      break;
    }
    const name = a[1].toLowerCase();
    if (!ALLOWED.has(name) || attrs.has(name)) return null;
    attrs.set(name, decode(a[2] ?? a[3] ?? a[4] ?? ""));
  }
  const src = attrs.get("src");
  const width = attrs.get("width") ?? "";
  if (!src || (width && !WIDTH.test(width))) return null;
  return {
    src,
    alt: attrs.get("alt") ?? "",
    title: attrs.get("title") ?? "",
    width,
  };
}

/** The `<img>` the editor writes for a resized image. */
export function imgTag({ src, alt, title, width }: ImgTag): string {
  const parts = [`src="${encode(src)}"`];
  if (alt) parts.push(`alt="${encode(alt)}"`);
  if (title) parts.push(`title="${encode(title)}"`);
  if (width) parts.push(`width="${width}"`);
  return `<img ${parts.join(" ")}>`;
}
