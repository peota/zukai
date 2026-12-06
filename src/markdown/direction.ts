/**
 * Right-to-left text in Markdown. Each block takes the direction of its
 * first letter, as `dir="auto"` would. The value is written out explicitly
 * because `auto` skips nested elements that have their own `dir`, so a list
 * item whose paragraph had `dir` would find no text of its own.
 */

/** Letters of the right-to-left scripts. */
const RTL_LETTER =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}\p{Script=Yezidi}]/u;
const LETTER = /\p{L}/u;

/** `text`'s direction from its first letter, or null if it has none. */
export function textDirection(text: string): "rtl" | "ltr" | null {
  const m = LETTER.exec(text);
  if (!m) return null;
  return RTL_LETTER.test(m[0]) ? "rtl" : "ltr";
}

/** HTML blocks that take their own direction from their text. */
export const DIRECTED_TAGS: ReadonlySet<string> = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "UL",
  "OL",
  "LI",
  "BLOCKQUOTE",
  "TABLE",
  "TH",
  "TD",
  "DL",
  "DT",
  "DD",
]);
