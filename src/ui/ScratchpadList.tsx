import { useState } from "react";
import type { Kind } from "../model/kinds";
import { visibleScratchpads } from "../model/scratchpads";
import { Highlight } from "./Highlight";
import { Icon } from "./icons";
import { SectionHeading } from "./SectionHeading";
import type { PointerHandlers } from "./useFolderDrag";

export interface ScratchpadItem {
  id: string;
  title: string;
  kind: Kind;
  /** Its first line, shown faint after an automatic title ("" for none). */
  hint?: string;
}

export interface ScratchpadListProps {
  items: ScratchpadItem[];
  activeId: string | null;
  onActivate(id: string): void;
  /** `from` gets the keyboard back when the menu closes. */
  onContextMenu(id: string, x: number, y: number, from: HTMLElement): void;
  dragHandlers(id: string): PointerHandlers;
  /** The item a drag in progress carries: it dims, lifted out. */
  draggedId?: string | null;
  swallowClick(): boolean;
  /** A search in progress: its match is marked in titles and first lines. */
  query?: string;
}

/**
 * The open Scratchpads, below the Library tree (spec 5.2), most recently
 * active first. Past a handful it shows the first few and a "Show N more"
 * row, so the Library above keeps the room.
 */
export function ScratchpadList({
  items,
  activeId,
  onActivate,
  onContextMenu,
  dragHandlers,
  draggedId = null,
  swallowClick,
  query,
}: ScratchpadListProps) {
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0) return null;
  // A search shows every match: no cap to look past.
  const capped = query ? items : visibleScratchpads(items, activeId);
  const hidden = items.length - capped.length;
  const togglable = hidden > 0;
  const shown = expanded ? items : capped;
  // One stop in the Tab order: the active Scratchpad, else the first.
  const stop = shown.some((i) => i.id === activeId) ? activeId : shown[0].id;
  return (
    // Docked at the sidebar's foot under a full-width hairline: these live
    // outside the Library, and the tree scrolls behind the edge.
    <section className="-mx-2 mt-1 flex max-h-[40%] min-h-0 shrink-0 flex-col border-t border-hairline px-2 [&>div:first-child]:mt-3">
      <SectionHeading label="SCRATCHPADS">
        {togglable && (
          <span
            className="px-1.5 font-normal tracking-normal tabular-nums"
            aria-label={`${items.length} scratchpads`}
          >
            {items.length}
          </span>
        )}
      </SectionHeading>
      <ul
        aria-label="Scratchpads"
        className={
          "flex min-h-0 flex-col gap-px overflow-y-auto [scrollbar-gutter:stable] " +
          (togglable ? "" : "pb-3")
        }
      >
        {shown.map((item) => {
          const active = item.id === activeId;
          return (
            <li
              key={item.id}
              aria-current={active ? "true" : undefined}
              title={
                item.hint
                  ? `${item.title}
${item.hint}`
                  : item.title
              }
              tabIndex={item.id === stop ? 0 : -1}
              onKeyDown={(e) => {
                const li = e.currentTarget;
                if (e.key === "Enter" || e.key === " ") {
                  onActivate(item.id);
                } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  const next =
                    e.key === "ArrowDown"
                      ? li.nextElementSibling
                      : li.previousElementSibling;
                  (next as HTMLElement | null)?.focus();
                } else {
                  return;
                }
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={() => {
                if (swallowClick()) return;
                onActivate(item.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const li = e.currentTarget;
                // The context-menu key / Shift+F10 has no pointer position.
                if (e.clientX === 0 && e.clientY === 0) {
                  const box = li.getBoundingClientRect();
                  onContextMenu(item.id, box.left, box.bottom, li);
                } else {
                  onContextMenu(item.id, e.clientX, e.clientY, li);
                }
              }}
              {...dragHandlers(item.id)}
              className={
                "flex h-8 shrink-0 cursor-default items-center gap-2 rounded-[6px] px-2 whitespace-nowrap text-muted outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--z-focus)] " +
                (active ? "bg-row-sel text-text " : "hover:bg-row-hover ") +
                (item.id === draggedId ? "opacity-40" : "")
              }
            >
              <span className="w-3.5 shrink-0" />
              <Icon
                name={item.kind === "canvas" ? "canvas" : "scratchpad"}
                className={active ? "text-accent" : "text-muted"}
              />
              <span className="min-w-0 flex-1 truncate">
                <Highlight text={item.title} query={query} />
                {item.hint && (
                  <span className="ml-2 text-faint">
                    <Highlight text={item.hint} query={query} />
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {togglable && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((x) => !x)}
          className="mt-px mb-3 flex h-8 shrink-0 cursor-default items-center gap-2 rounded-[6px] px-2 text-left text-faint outline-none hover:bg-row-hover hover:text-muted focus-visible:shadow-[inset_0_0_0_1px_var(--z-focus)]"
        >
          <span className="w-3.5 shrink-0" />
          <Icon
            name="chevronDown"
            className={expanded ? "rotate-180" : undefined}
          />
          <span className="min-w-0 flex-1 truncate">
            {expanded ? "Show fewer" : `Show ${hidden} more`}
          </span>
        </button>
      )}
    </section>
  );
}
