import { Fragment, useEffect, useRef, useState } from "react";
import type {
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent,
  WheelEvent,
} from "react";
import { baseName, stemOf } from "../files/paths";
import type { Kind } from "../model/kinds";
import { CloseIcon, fileIcon, Icon, PlusIcon, type IconName } from "./icons";
import { Menu } from "./Menu";

export interface TabBarItem {
  id: string;
  title: string;
  active: boolean;
  /** Present for a File Tab. */
  file?: { missing: boolean; path: string };
  /** Can't be renamed (its unsaved text can't be read yet). */
  locked?: boolean;
  /** Parent folder, shown when another open File has the same name. */
  folder?: string;
  /** Kept at the start; a pin (which unpins) replaces the close button. */
  pinned?: boolean;
  /**
   * A Scratchpad's or diff Tab's Kind picks its icon (a File's comes from
   * its name).
   */
  kind?: Kind;
  /** A File with changes not yet written to disk: shows a dot. */
  unsaved?: boolean;
}

/** The quiet mark of an unsaved Tab. */
function UnsavedDot({ className = "" }: { className?: string }) {
  return (
    <span
      data-testid="unsaved-dot"
      aria-hidden="true"
      className={
        "size-2 shrink-0 rounded-full bg-[color-mix(in_srgb,var(--z-text)_70%,transparent)] " +
        className
      }
    />
  );
}

/** A File's icon follows its name; a Scratchpad's (or diff's) its Kind. */
function iconFor(tab: TabBarItem): IconName {
  if (tab.file) return fileIcon(tab.file.path);
  if (tab.kind === "diff") return "gitCompare";
  return tab.kind === "canvas" ? "canvas" : "scratchpad";
}

/** A Tab's tooltip: a File's path, what a diff shows, a Scratchpad's Title. */
function tooltipOf(tab: TabBarItem): string {
  if (tab.file) return tab.file.path;
  if (tab.kind === "diff") return "Changes since last commit";
  return tab.title;
}

export interface TabBarProps {
  /** Left room in px kept clear for the macOS traffic lights. */
  inset?: number;
  tabs: TabBarItem[];
  onActivate(id: string): void;
  onClose(id: string): void;
  onNew(): void;
  /** A new Canvas Scratchpad, from the menu beside +. */
  onNewCanvas(): void;
  /** Shortcuts shown in that menu, e.g. "Ctrl+N" and "Ctrl+Shift+N". */
  newHints?: { text: string; canvas: string };
  onMove(id: string, toIndex: number): void;
  /**
   * A Scratchpad gets its new Title; a File gets its new stem and may
   * resolve to an error message, shown inline.
   */
  onRename(id: string, name: string): void | Promise<string | null>;
  /** Right-click on a Tab, or (id null) on the empty bar. */
  onContextMenu(id: string | null, x: number, y: number): void;
  /** The pin on a pinned Tab was clicked. */
  onUnpin(id: string): void;
  /** Joined Tabs (each pair adjacent, a then b): one tab in the bar. */
  splits?: readonly { a: string; b: string; focus: "a" | "b" }[];
  /** The × (or middle-click) on a joined tab; `a` is its first member. */
  onCloseSplit(a: string): void;
  /** A dragged (ordinary) Tab's pointer is below the bar, at x, y. */
  onDragOut?(id: string, x: number, y: number): void;
  /** Bumped (with a Tab's id) to start renaming it, e.g. from its menu. */
  renameRequest?: { id: string; seq: number } | null;
  /** The dragged Tab was released below the bar. */
  onDropOut?(id: string, x: number, y: number): void;
  /** The drag ended anywhere else (or on Esc) after going below the bar. */
  onDragOutEnd?(): void;
}

/** One tab in the bar: a Tab, or two joined ones (a Split). */
interface Item {
  members: TabBarItem[];
  /** The member a click outside the titles activates. */
  focused: TabBarItem;
}

function itemsOf(
  tabs: TabBarItem[],
  splits: TabBarProps["splits"] = [],
): Item[] {
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const second = new Set(splits.map((sp) => sp.b));
  const items: Item[] = [];
  for (const t of tabs) {
    if (second.has(t.id)) continue;
    const sp = splits.find((x) => x.a === t.id);
    const b = sp && byId.get(sp.b);
    if (sp && b) {
      items.push({ members: [t, b], focused: sp.focus === "a" ? t : b });
    } else {
      items.push({ members: [t], focused: t });
    }
  }
  return items;
}

/** Pointer travel (px) before a press becomes a drag; less is a click. */
const DRAG_THRESHOLD = 4;
/** The bar's gap between Tabs (gap-0.5). */
const GAP = 2;

interface Drag {
  id: string;
  pointerId: number;
  startX: number;
  from: number;
  /** Tab centres and the dragged Tab's width, measured at the press. */
  centers: number[];
  width: number;
  dx: number;
  moving: boolean;
  /** A joined tab: already a Split, so never dragged out. */
  joined: boolean;
  /** Reported below the bar, awaiting its drop or end. */
  out: boolean;
}

/** The index among the other Tabs where the dragged one lands. */
function dropIndex(d: Drag): number {
  const center = d.centers[d.from] + d.dx;
  return d.centers.filter((c, j) => j !== d.from && c < center).length;
}

export function TabBar({
  tabs,
  onActivate,
  onClose,
  onNew,
  onNewCanvas,
  newHints,
  onMove,
  onRename,
  onContextMenu,
  onUnpin,
  splits,
  onCloseSplit,
  onDragOut,
  onDropOut,
  onDragOutEnd,
  renameRequest,
  inset = 0,
}: TabBarProps) {
  const items = itemsOf(tabs, splits);
  const barRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  /** The New menu's anchor (the + button's bottom-left), while open. */
  const [newMenu, setNewMenu] = useState<{ x: number; y: number } | null>(null);
  const plusRef = useRef<HTMLButtonElement>(null);
  const openNewMenu = () => {
    const box = plusRef.current?.getBoundingClientRect();
    setNewMenu(box ? { x: box.left, y: box.bottom + 4 } : { x: 0, y: 0 });
  };
  const activeId = tabs.find((t) => t.active)?.id;
  // The press in progress (ref, for the handlers) and its view (state).
  const drag = useRef<Drag | null>(null);
  const [dragView, setDragView] = useState<Drag | null>(null);
  const swallowClick = useRef(false);
  /** The drag ends elsewhere than below the bar: clear what it showed. */
  const dragOutEnd = useRef(onDragOutEnd);
  useEffect(() => {
    dragOutEnd.current = onDragOutEnd;
  });
  const endOut = (d: Drag | null) => {
    if (d?.out) dragOutEnd.current?.();
  };

  useEffect(() => {
    activeRef.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [activeId]);

  // Rename from outside (the Tab's menu): each new request once.
  const [seenRename, setSeenRename] = useState(renameRequest?.seq);
  if (renameRequest && renameRequest.seq !== seenRename) {
    setSeenRename(renameRequest.seq);
    if (!tabs.find((t) => t.id === renameRequest.id)?.locked) {
      setEditing(renameRequest.id);
    }
  }

  // Overflow: which ends of the strip are scrolled out of view (they fade),
  // and whether the All tabs list is needed.
  const [ends, setEnds] = useState({ left: false, right: false });
  const measure = () => {
    const el = barRef.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEnds((e) =>
      e.left === left && e.right === right ? e : { left, right },
    );
  };
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    return () => ro.disconnect();
  });
  const overflowing = ends.left || ends.right;
  const [allMenu, setAllMenu] = useState<{ x: number; y: number } | null>(null);
  const allRef = useRef<HTMLButtonElement>(null);

  const dragging = dragView?.moving ?? false;
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      endOut(drag.current);
      drag.current = null;
      setDragView(null);
      // The release that follows still clicks: don't activate on it.
      swallowClick.current = true;
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dragging]);

  // A press released outside any Tab (no capture yet) must not linger and
  // turn a later hover into a drag: the window sees every release.
  const unlisten = useRef<(() => void) | null>(null);
  useEffect(() => () => unlisten.current?.(), []);
  const watchRelease = (pointerId: number) => {
    unlisten.current?.();
    const onRelease = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      unlisten.current?.();
      const d = drag.current;
      if (!d || d.pointerId !== pointerId) return;
      drag.current = null;
      setDragView(null);
      endOut(d);
      if (d.moving) swallowClick.current = true;
    };
    window.addEventListener("pointerup", onRelease);
    window.addEventListener("pointercancel", onRelease);
    unlisten.current = () => {
      window.removeEventListener("pointerup", onRelease);
      window.removeEventListener("pointercancel", onRelease);
      unlisten.current = null;
    };
  };

  // The bar only scrolls horizontally; map the vertical wheel onto it.
  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (e.deltaY !== 0 && Math.abs(e.deltaX) < Math.abs(e.deltaY)) {
      e.currentTarget.scrollLeft += e.deltaY;
    }
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>, index: number) => {
    swallowClick.current = false;
    if (e.button !== 0 || editing === items[index].members[0].id) return;
    if ((e.target as Element).closest("button, input")) return;
    const els = barRef.current?.querySelectorAll<HTMLElement>("[role=tab]");
    if (!els) return;
    const rects = [...els].map((el) => el.getBoundingClientRect());
    drag.current = {
      id: items[index].members[0].id,
      pointerId: e.pointerId,
      startX: e.clientX,
      from: index,
      centers: rects.map((r) => r.left + r.width / 2),
      width: rects[index]?.width ?? 0,
      dx: 0,
      moving: false,
      joined: items[index].members.length === 2,
      out: false,
    };
    watchRelease(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if ((e.buttons & 1) === 0) {
      // The button is up (its release was missed): no press to drag.
      endOut(d);
      drag.current = null;
      setDragView(null);
      return;
    }
    const dx = e.clientX - d.startX;
    if (!d.moving && Math.abs(dx) < DRAG_THRESHOLD) return;
    if (!d.moving) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // No capture (e.g. the pointer is gone): the drag still works.
      }
    }
    const below =
      !d.joined &&
      e.clientY > (barRef.current?.getBoundingClientRect().bottom ?? Infinity);
    if (below) onDragOut?.(d.id, e.clientX, e.clientY);
    else endOut(d);
    const next = { ...d, dx, moving: true, out: below };
    drag.current = next;
    setDragView(next);
  };

  const endDrag = (e: PointerEvent<HTMLDivElement>, drop: boolean) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drag.current = null;
    setDragView(null);
    if (!d.moving) return;
    swallowClick.current = true;
    if (d.out) {
      if (drop) onDropOut?.(d.id, e.clientX, e.clientY);
      else onDragOutEnd?.();
      return;
    }
    if (!drop) return;
    const to = dropIndex(d);
    if (to !== d.from) onMove(d.id, to);
  };

  /** How far a non-dragged Tab shifts to open the drop slot. */
  const shiftOf = (index: number): number => {
    if (!dragView?.moving) return 0;
    if (index === dragView.from) return dragView.dx;
    const to = dropIndex(dragView);
    const step = dragView.width + GAP;
    if (dragView.from < index && index <= to) return -step;
    if (to <= index && index < dragView.from) return step;
    return 0;
  };

  /** Arrows move between tabs (and show them); Home and End to the ends. */
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>, index: number) => {
    if (e.target !== e.currentTarget) return; // the rename field
    const last = items.length - 1;
    const to =
      e.key === "ArrowRight"
        ? Math.min(index + 1, last)
        : e.key === "ArrowLeft"
          ? Math.max(index - 1, 0)
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : null;
    if (to !== null) {
      e.preventDefault();
      if (to === index) return;
      onActivate(items[to].focused.id);
      const els = barRef.current?.querySelectorAll<HTMLElement>("[role=tab]");
      els?.[to]?.focus();
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onActivate(items[index].focused.id);
    } else if (e.key === "F2") {
      const tab = items[index].members[0];
      if (items[index].members.length === 1 && !tab.locked) {
        e.preventDefault();
        setEditing(tab.id);
      }
    }
  };

  const openMenu = (e: ReactMouseEvent, id: string | null) => {
    if ((e.target as Element).closest("input")) return; // native menu
    e.preventDefault();
    e.stopPropagation();
    onContextMenu(id, e.clientX, e.clientY);
  };

  return (
    <div
      // The bar's empty space moves the window; a double-click maximizes.
      data-tauri-drag-region=""
      style={inset ? { paddingLeft: inset } : undefined}
      className="flex h-11 min-w-0 flex-1 items-end pl-2"
      onContextMenu={(e) => openMenu(e, null)}
    >
      <div
        ref={barRef}
        role="tablist"
        aria-label="Tabs"
        data-tauri-drag-region=""
        className={
          "z-tabs z-no-scrollbar flex h-full min-w-0 flex-[0_1_auto] items-end gap-0.5 overflow-x-auto overflow-y-hidden pt-2.5" +
          (ends.left ? " z-fade-start" : "") +
          (ends.right ? " z-fade-end" : "") +
          (dragging ? " is-dragging" : "")
        }
        onWheel={onWheel}
        onScroll={measure}
      >
        {items.map((item, index) => {
          const tab = item.members[0];
          const joined = item.members.length === 2;
          const active = item.members.some((m) => m.active);
          const label = item.members.map((m) => m.title).join(" | ");
          // A Split's pin is on its members that aren't diff Tabs.
          const pinnedMember = item.members.find((m) => m.pinned);
          const closeItem = () =>
            joined ? onCloseSplit(tab.id) : onClose(tab.id);
          const shift = shiftOf(index);
          const unsaved = item.members.some((m) => m.unsaved);
          const note = unsaved ? " (unsaved)" : "";
          const lifted = dragView?.moving && dragView.from === index;
          return (
            <div
              key={tab.id}
              ref={active ? activeRef : undefined}
              role="tab"
              aria-selected={active}
              // One stop in the Tab order: the active tab; arrows move on.
              tabIndex={active ? 0 : -1}
              onKeyDown={(e) => onTabKey(e, index)}
              aria-label={
                (joined
                  ? label
                  : tab.title + (tab.folder ? ` · ${tab.folder}` : "")) + note
              }
              title={(joined ? label : tooltipOf(tab)) + note}
              onClick={(e) => {
                if (swallowClick.current) {
                  swallowClick.current = false;
                  return;
                }
                // A click on a joined tab's title activates that member.
                const id = (e.target as Element).closest<HTMLElement>(
                  "[data-member]",
                )?.dataset.member;
                onActivate(id ?? item.focused.id);
              }}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault(); // no autoscroll
              }}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  closeItem();
                }
              }}
              onDoubleClick={() => {
                if (!joined && !tab.locked) setEditing(tab.id);
              }}
              onContextMenu={(e) => openMenu(e, tab.id)}
              onPointerDown={(e) => onPointerDown(e, index)}
              onPointerMove={onPointerMove}
              onPointerUp={(e) => endDrag(e, true)}
              onPointerCancel={(e) => endDrag(e, false)}
              style={
                shift !== 0
                  ? { transform: `translateX(${shift}px)` }
                  : undefined
              }
              className={
                // As wide as its name, within limits (the active tab may show
                // more of a long one); all shrink together when the bar is
                // full, the active one least (its name stays readable).
                "z-tab group relative flex h-[34px] flex-[0_1_auto] cursor-default select-none items-center gap-2 rounded-t-[8px] pr-1.5 pl-3 text-ui outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--z-focus)] " +
                (joined
                  ? active
                    ? "min-w-[200px] max-w-[440px] "
                    : "min-w-[160px] max-w-[400px] "
                  : active
                    ? "min-w-[160px] max-w-[320px] "
                    : "min-w-[96px] max-w-[240px] ") +
                (lifted ? "z-10 shadow-float " : "") +
                (active
                  ? (lifted ? "" : "z-tab-flare z-[1] ") + "bg-editor text-text"
                  : "z-tab-idle text-muted hover:text-text")
              }
            >
              <span aria-hidden="true" className="z-tab-sep" />
              {editing === tab.id && !joined ? (
                <RenameInput
                  tab={tab}
                  onSubmit={(name) => onRename(tab.id, name)}
                  onClose={() => setEditing(null)}
                />
              ) : joined ? (
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  {item.members.map((m, i) => (
                    <Fragment key={m.id}>
                      {i === 1 && (
                        <span
                          aria-hidden="true"
                          className="h-3.5 w-px shrink-0 bg-hairline-strong"
                        />
                      )}
                      <span
                        data-member={m.id}
                        className={
                          "flex min-w-0 max-w-[200px] items-center gap-1.5 " +
                          (active && m !== item.focused ? "text-muted" : "")
                        }
                      >
                        <TabIcon
                          tab={m}
                          accent={active && m === item.focused}
                          onUnpin={onUnpin}
                        />
                        <span className="min-w-0 truncate">{m.title}</span>
                      </span>
                    </Fragment>
                  ))}
                </span>
              ) : (
                <>
                  <TabIcon tab={tab} accent={active} onUnpin={onUnpin} />
                  <span className="flex min-w-0 flex-1 items-baseline">
                    <span
                      className={
                        "min-w-0 truncate " +
                        (tab.file?.missing
                          ? "line-through decoration-faint"
                          : "")
                      }
                    >
                      {tab.title}
                    </span>
                    {/* The folder tells same-named Files apart: it keeps some room. */}
                    {tab.folder && (
                      <span className="max-w-[12ch] shrink-0 truncate text-faint">
                        {`\u00a0· ${tab.folder}`}
                      </span>
                    )}
                  </span>
                </>
              )}
              {pinnedMember ? (
                // Pinned: the pin leads the name; no close here.
                unsaved && (
                  <span className="flex size-5 shrink-0 items-center justify-center">
                    <UnsavedDot />
                  </span>
                )
              ) : (
                <span className="relative flex size-5 shrink-0 items-center justify-center">
                  {unsaved && (
                    <UnsavedDot className="absolute group-hover:invisible" />
                  )}
                  <button
                    type="button"
                    aria-label={`Close ${joined ? label : tab.title}${note}`}
                    tabIndex={-1}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeItem();
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    className={
                      "flex size-5 shrink-0 items-center justify-center rounded-[4px] text-faint hover:bg-row-sel hover:text-text " +
                      (active && !unsaved
                        ? ""
                        : "invisible group-hover:visible")
                    }
                  >
                    <CloseIcon />
                  </button>
                </span>
              )}
            </div>
          );
        })}
      </div>
      {/* Outside the strip, so they stay in reach however many tabs are open:
          All tabs (only when they don't all fit), then +, which makes a text
          Tab at once; the ▾ beside it (or a right-click on +) offers a canvas. */}
      <div className="mb-[3px] ml-1 flex shrink-0 items-center gap-px">
        {overflowing && (
          <button
            ref={allRef}
            type="button"
            aria-label="All tabs"
            title="All tabs"
            aria-haspopup="menu"
            aria-expanded={allMenu !== null}
            data-z-all-tabs=""
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (allMenu) return setAllMenu(null);
              const box = allRef.current?.getBoundingClientRect();
              setAllMenu(box ? { x: box.left, y: box.bottom + 4 } : null);
            }}
            className={
              "mr-1 flex size-7 items-center justify-center rounded-[6px] hover:bg-row-hover hover:text-text " +
              (allMenu ? "bg-row-hover text-text" : "text-muted")
            }
          >
            <Icon name="bulletList" size={15} />
          </button>
        )}
        <button
          ref={plusRef}
          type="button"
          aria-label="New Tab"
          title="New Tab"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onNew}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            openNewMenu();
          }}
          className="flex size-7 items-center justify-center rounded-[6px] text-muted hover:bg-row-hover hover:text-text"
        >
          <PlusIcon />
        </button>
        <button
          type="button"
          aria-label="New Tab options"
          title="New text or canvas"
          aria-haspopup="menu"
          aria-expanded={newMenu !== null}
          data-z-new-menu=""
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => (newMenu ? setNewMenu(null) : openNewMenu())}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          className={
            "flex h-7 w-5 items-center justify-center rounded-[6px] hover:bg-row-hover hover:text-text " +
            (newMenu ? "bg-row-hover text-text" : "text-faint")
          }
        >
          <Icon name="chevronDown" size={12} strokeWidth={1.8} />
        </button>
      </div>
      {newMenu && (
        <Menu
          label="New Tab"
          x={newMenu.x}
          y={newMenu.y}
          ignoreSelector="[data-z-new-menu]"
          items={[
            { label: "New text", hint: newHints?.text, onSelect: onNew },
            {
              label: "New canvas",
              hint: newHints?.canvas,
              onSelect: onNewCanvas,
            },
          ]}
          onDismiss={() => setNewMenu(null)}
        />
      )}
      {allMenu && (
        <Menu
          label="All tabs"
          x={allMenu.x}
          y={allMenu.y}
          ignoreSelector="[data-z-all-tabs]"
          items={items.map((it) => ({
            label: it.members.map((m) => m.title).join(" | "),
            lead: (
              <Icon
                name={iconFor(it.focused)}
                size={15}
                className="text-faint"
              />
            ),
            checked: it.members.some((m) => m.active),
            onSelect: () => onActivate(it.focused.id),
          }))}
          onDismiss={() => setAllMenu(null)}
        />
      )}
    </div>
  );
}

/**
 * A Tab's icon: its Kind's, in the accent while it's the one shown; a
 * pinned Tab's is the pin, which unpins it.
 */
function TabIcon({
  tab,
  accent,
  onUnpin,
}: {
  tab: TabBarItem;
  accent: boolean;
  onUnpin(id: string): void;
}) {
  const tone = accent ? "text-accent" : "text-faint";
  if (!tab.pinned)
    return <Icon name={iconFor(tab)} size={15} className={tone} />;
  return (
    <button
      type="button"
      aria-label={`Unpin ${tab.title}`}
      title="Pinned: click to unpin"
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        onUnpin(tab.id);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={`-m-0.5 flex size-5 shrink-0 items-center justify-center rounded-[4px] hover:bg-row-sel hover:text-text ${tone}`}
    >
      <Icon name="pin" size={13} />
    </button>
  );
}

/**
 * The inline rename field. A File edits only its stem, with the extension
 * shown fixed after it; a refused rename keeps the field open with the
 * reason under it (on Enter), Esc cancels.
 */
function RenameInput({
  tab,
  onSubmit,
  onClose,
}: {
  tab: TabBarItem;
  onSubmit(name: string): void | Promise<string | null>;
  onClose(): void;
}) {
  const [split] = useState(() => {
    if (!tab.file) return { stem: tab.title, ext: "" };
    const name = baseName(tab.file.path);
    const stem = stemOf(name, tab.file.path);
    return { stem, ext: name.slice(stem.length) };
  });
  const [value, setValue] = useState(split.stem);
  const [error, setError] = useState<{
    text: string;
    left: number;
    top: number;
  } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const done = useRef(false);

  const close = () => {
    if (done.current) return;
    done.current = true;
    onClose();
  };

  const submit = async (keepOpenOnError: boolean) => {
    if (busy.current || done.current) return;
    // A File whose name didn't change: nothing to do on disk.
    if (tab.file && value.trim() === split.stem) return close();
    const pending = onSubmit(value);
    if (!pending) return close(); // a Scratchpad's Title: nothing to wait for
    busy.current = true;
    const result = await pending;
    busy.current = false;
    if (!result || !keepOpenOnError) return close();
    const r = input.current?.getBoundingClientRect();
    setError({ text: result, left: r?.left ?? 0, top: (r?.bottom ?? 0) + 6 });
    input.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation(); // keep app shortcuts out of the field
    if (e.key === "Enter") void submit(true);
    else if (e.key === "Escape") close();
  };

  return (
    <>
      <input
        ref={input}
        autoFocus
        value={value}
        aria-invalid={error !== null}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onKeyDown={onKeyDown}
        // Leaving the field submits; a refusal then shows as a notice.
        onBlur={() => void submit(false)}
        onFocus={(e) => e.currentTarget.select()}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        className="min-w-0 flex-1 bg-transparent text-text outline-none"
        spellCheck={false}
      />
      {split.ext && <span className="shrink-0 text-faint">{split.ext}</span>}
      {error && (
        <div
          role="alert"
          style={{ position: "fixed", left: error.left, top: error.top }}
          className="z-fade-in z-30 max-w-[280px] rounded-float bg-surface px-2.5 py-1.5 text-ui-sm text-danger shadow-float"
        >
          {error.text}
        </div>
      )}
    </>
  );
}
