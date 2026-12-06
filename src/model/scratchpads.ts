/** How many Scratchpads the sidebar lists before "Show N more". */
export const SCRATCHPADS_SHOWN = 5;

/** The longest hint kept; the row truncates it further to fit. */
const HINT_MAX = 80;

/**
 * A Scratchpad's first non-blank line, for the sidebar to show after an
 * automatic title: leading Markdown and comment markers are dropped and
 * runs of whitespace folded. "" when there's nothing worth showing.
 */
export function firstLineHint(text: string): string {
  for (const raw of text.split(/\r?\n/, 50)) {
    const line = raw
      .replace(
        /^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|>\s*|\/\/+\s*|--\s+)/,
        "",
      )
      .replace(/\s+/g, " ")
      .trim();
    if (line) return line.slice(0, HINT_MAX);
  }
  return "";
}

/**
 * `items` ordered by `order` (ids, most recently active first); items it
 * doesn't name keep their relative order after the rest.
 */
export function byRecency<T extends { id: string }>(
  items: readonly T[],
  order: readonly string[],
): T[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  const at = (t: T) => rank.get(t.id) ?? order.length;
  return items
    .map((t, i) => ({ t, i }))
    .sort((a, b) => at(a.t) - at(b.t) || a.i - b.i)
    .map(({ t }) => t);
}

/**
 * The rows the collapsed list shows: the first `limit`, with the active one
 * swapped in for the last if it would otherwise be hidden.
 */
export function visibleScratchpads<T extends { id: string }>(
  items: readonly T[],
  activeId: string | null,
  limit = SCRATCHPADS_SHOWN,
): T[] {
  // One hidden row isn't worth a "Show 1 more" row in its place.
  if (items.length <= limit + 1) return [...items];
  const head = items.slice(0, limit);
  if (activeId === null || head.some((t) => t.id === activeId)) return head;
  const active = items.find((t) => t.id === activeId);
  return active ? [...head.slice(0, limit - 1), active] : head;
}
