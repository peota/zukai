/**
 * Images in Markdown notes (the preview and the rich editor). Web and data
 * images load as they are; a local one (relative to the note, absolute, or a
 * `file:` URL) is read by Rust and shown from a blob URL.
 */
import { noteImageRead } from "../files/api";

/** The attribute holding a local image's `src` until the preview reads it. */
export const LOCAL_SRC = "data-z-src";

export type ImageSource =
  { kind: "url"; url: string } | { kind: "local"; src: string } | null;

const WEB = /^https?:\/\//i;
const DATA = /^data:image\//i;
const FILE = /^file:/i;
/** `C:\…` or `C:/…`: a Windows path, not a URL scheme. */
const DRIVE = /^[a-z]:[\\/]/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Where an image's `src` is loaded from; null for one never loaded. */
export function imageSource(src: string | null | undefined): ImageSource {
  const s = (src ?? "").trim();
  if (!s) return null;
  if (WEB.test(s) || DATA.test(s)) return { kind: "url", url: s };
  if (FILE.test(s) || DRIVE.test(s) || !SCHEME.test(s)) {
    return { kind: "local", src: s };
  }
  return null;
}

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  avif: "image/avif",
  ico: "image/x-icon",
};

function mimeOf(src: string): string {
  const name = src.split(/[?#]/)[0];
  const dot = name.lastIndexOf(".");
  return MIME[name.slice(dot + 1).toLowerCase()] ?? "application/octet-stream";
}

/** Read local images, newest last; the oldest are let go past this many. */
const CACHE_MAX = 200;
const cache = new Map<string, Promise<string>>();
/** The blob URLs read so far, to show at once (no flash on a re-render). */
const ready = new Map<string, string>();

/** Reads the local image; tests replace it. */
let reader: (base: string | null, src: string) => Promise<ArrayBuffer> =
  noteImageRead;
export function setImageReader(r: typeof reader) {
  reader = r;
  for (const p of cache.values()) {
    void p.then(URL.revokeObjectURL, () => {});
  }
  cache.clear();
  ready.clear();
}

/**
 * A blob URL for the local image `src` in the note at `base` (null for a
 * Scratchpad). Each image is read once and kept while it's used.
 */
export function localImageUrl(
  base: string | null,
  src: string,
): Promise<string> {
  const key = `${base ?? ""}\n${src}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const p = reader(base, src).then((bytes) => {
    const url = URL.createObjectURL(new Blob([bytes], { type: mimeOf(src) }));
    if (cache.get(key) === p) ready.set(key, url);
    return url;
  });
  // A failed read is tried again next time (the file may appear).
  p.catch(() => cache.delete(key));
  cache.set(key, p);
  while (cache.size > CACHE_MAX) {
    const [oldest, url] = cache.entries().next().value!;
    cache.delete(oldest);
    ready.delete(oldest);
    void url.then(URL.revokeObjectURL, () => {});
  }
  return p;
}

/** The text shown in place of an image that can't be shown. */
export function altText(alt: string | null | undefined): string {
  return alt ? `[image: ${alt}]` : "[image]";
}

/** What stands in for an image that can't be shown: its alt text, and the
 * `src` it tried on hover. */
export function missingImage(
  alt: string | null | undefined,
  src: string | null | undefined,
): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = "z-md-img";
  span.textContent = altText(alt);
  if (src) span.title = `Couldn't show ${src}`;
  return span;
}

/**
 * Shows `img` (its `src` as the note wrote it): sets its real `src`, or
 * calls `failed` when it can't be shown. Returns a cancel.
 */
export function showImage(
  img: HTMLImageElement,
  src: string | null,
  base: string | null,
  failed: () => void,
): () => void {
  let live = true;
  img.addEventListener("error", () => live && failed(), { once: true });
  const source = imageSource(src);
  if (!source) {
    failed();
  } else if (source.kind === "url") {
    img.src = source.url;
  } else {
    const known = ready.get(`${base ?? ""}\n${source.src}`);
    if (known) {
      img.src = known;
      return () => {
        live = false;
      };
    }
    localImageUrl(base, source.src).then(
      (url) => {
        if (live) img.src = url;
      },
      () => {
        if (live) failed();
      },
    );
  }
  return () => {
    live = false;
  };
}
