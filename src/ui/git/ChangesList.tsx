import { useCallback, useRef, useState } from "react";
import type { Change, ChangeStatus } from "../../git/api";
import { joinRel } from "../../git/paths";
import type { DiffTarget } from "../../model/types";
import { fileIcon, Icon } from "../icons";
import { Menu, type MenuItem } from "../Menu";
import { SectionHeading } from "../SectionHeading";

/** Rows shown before "and N more files" (spec 4.3). */
export const MAX_ROWS = 500;

const LETTER: Record<ChangeStatus, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  conflicted: "U",
};

/** The status ink (`--z-git-*`), for the letter and the file name. */
const INK: Record<ChangeStatus, string> = {
  modified: "text-git-modified",
  added: "text-git-added",
  deleted: "text-git-deleted",
  renamed: "text-git-renamed",
  conflicted: "text-git-conflicted",
};

const NAME: Record<ChangeStatus, string> = {
  modified: "Modified",
  added: "Added",
  deleted: "Deleted",
  renamed: "Renamed",
  conflicted: "Conflicted",
};

export interface ChangesListProps {
  folder: string;
  /** Undefined before the first answer. */
  changes: Change[] | undefined;
  /** The open diff Tab's path in this folder: its row is marked. */
  active?: string | null;
  onOpenDiff(target: DiffTarget): void;
  /** Absolute paths. */
  onOpenFile(path: string): void;
  onCopyPath(path: string): void;
}

function split(path: string): { name: string; parent: string } {
  const i = path.lastIndexOf("/");
  return i < 0
    ? { name: path, parent: "" }
    : { name: path.slice(i + 1), parent: path.slice(0, i) };
}

function target(folder: string, c: Change): DiffTarget {
  return c.oldPath
    ? { folder, path: c.path, oldPath: c.oldPath, status: c.status }
    : { folder, path: c.path, status: c.status };
}

/**
 * CHANGES: one row per changed file against the last commit, conflicts first,
 * then by path. A row opens its diff; its menu opens the file or copies its
 * path. The open diff's row takes the selected fill.
 */
export function ChangesList({
  folder,
  changes,
  active = null,
  onOpenDiff,
  onOpenFile,
  onCopyPath,
}: ChangesListProps) {
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    items: MenuItem[];
  } | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  /** The row holding the list's one tab stop, by path. */
  const [current, setCurrent] = useState<string | null>(null);

  const closeMenu = useCallback(() => {
    setMenu(null);
    returnFocus.current?.focus({ preventScroll: true });
    returnFocus.current = null;
  }, []);

  const sorted = changes
    ? [...changes].sort(
        (a, b) =>
          Number(b.status === "conflicted") -
            Number(a.status === "conflicted") ||
          (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
      )
    : undefined;
  const shown = sorted?.slice(0, MAX_ROWS) ?? [];
  const more = (sorted?.length ?? 0) - shown.length;
  // The first row until another is focused, or when that one is gone.
  const stop = shown.some((c) => c.path === current)
    ? current
    : (shown[0]?.path ?? null);

  const showMenu = (c: Change, x: number, y: number, from: HTMLElement) => {
    const abs = joinRel(folder, c.path);
    const items: MenuItem[] = [
      ...(c.status === "deleted"
        ? []
        : [{ label: "Open file", onSelect: () => onOpenFile(abs) }]),
      { label: "Copy path", onSelect: () => onCopyPath(abs) },
    ];
    returnFocus.current = from;
    setMenu({ x, y, items });
  };

  return (
    <section
      aria-label="Changes"
      className="@container flex min-h-0 flex-1 flex-col"
    >
      <SectionHeading label="CHANGES">
        {sorted && sorted.length > 0 && (
          <span className="mr-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-row-sel px-1.5 font-medium tracking-normal text-muted tabular-nums">
            {sorted.length}
          </span>
        )}
      </SectionHeading>
      {sorted?.length === 0 && (
        <div className="px-2 py-1 text-ui text-faint">No changes</div>
      )}
      {shown.length > 0 && (
        <div className="min-h-0 overflow-y-auto pb-1">
          <ul
            role="listbox"
            aria-label="Changed files"
            className="m-0 list-none p-0"
          >
            {shown.map((c) => {
              const { name, parent } = split(c.path);
              const where = c.oldPath ? `${c.oldPath} → ${c.path}` : c.path;
              // A rename within its folder reads "old → new" in the row.
              const was = c.oldPath ? split(c.oldPath).name : null;
              const open = c.path === active;
              return (
                <li
                  key={c.path}
                  role="option"
                  aria-label={`${NAME[c.status]}: ${where}`}
                  aria-selected={open}
                  aria-current={open || undefined}
                  data-path={c.path}
                  title={where}
                  tabIndex={c.path === stop ? 0 : -1}
                  onFocus={() => setCurrent(c.path)}
                  onClick={() => {
                    setCurrent(c.path);
                    onOpenDiff(target(folder, c));
                  }}
                  onKeyDown={(e) => {
                    const li = e.currentTarget;
                    if (e.key === "Enter" || e.key === " ") {
                      onOpenDiff(target(folder, c));
                    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                      const next =
                        e.key === "ArrowDown"
                          ? li.nextElementSibling
                          : li.previousElementSibling;
                      (next as HTMLElement | null)?.focus();
                    } else if (e.key === "Home" || e.key === "End") {
                      const ul = li.parentElement;
                      const to =
                        e.key === "Home"
                          ? ul?.firstElementChild
                          : ul?.lastElementChild;
                      (to as HTMLElement | null)?.focus();
                    } else {
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const li = e.currentTarget;
                    // The context-menu key / Shift+F10 has no pointer position.
                    if (e.clientX === 0 && e.clientY === 0) {
                      const box = li.getBoundingClientRect();
                      showMenu(c, box.left, box.bottom, li);
                    } else {
                      showMenu(c, e.clientX, e.clientY, li);
                    }
                  }}
                  className={
                    "flex h-7 cursor-default items-center gap-2 rounded-[6px] pr-2 pl-2 whitespace-nowrap outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--z-focus)] " +
                    (open ? "bg-row-sel" : "hover:bg-row-hover")
                  }
                >
                  <Icon
                    name={fileIcon(name)}
                    size={15}
                    className="text-faint"
                  />
                  {/* VS Code's row: the name in its status ink, its folder
                      dim beside it, the letter at the end. */}
                  <span
                    className={
                      "min-w-0 shrink truncate " +
                      INK[c.status] +
                      (c.status === "deleted"
                        ? " line-through decoration-1"
                        : "")
                    }
                  >
                    {was && was !== name ? (
                      <>
                        {was}
                        <span className="text-faint"> → </span>
                        {name}
                      </>
                    ) : (
                      name
                    )}
                  </span>
                  {parent && (
                    // Truncated from the left: the nearest folders stay
                    // visible. Never a sliver; in a narrow panel the
                    // tooltip has it.
                    <span className="min-w-14 flex-1 truncate text-left text-ui-sm text-faint [direction:rtl] @max-[220px]:hidden">
                      <bdi>{parent}</bdi>
                    </span>
                  )}
                  <span
                    aria-hidden="true"
                    className={
                      "ml-auto w-3.5 shrink-0 text-center text-ui-sm font-semibold " +
                      INK[c.status]
                    }
                  >
                    {LETTER[c.status]}
                  </span>
                </li>
              );
            })}
          </ul>
          {more > 0 && (
            <div className="px-2 py-1 text-ui-sm text-faint">{`and ${more} more files`}</div>
          )}
        </div>
      )}
      {menu && (
        <Menu
          label="Change"
          x={menu.x}
          y={menu.y}
          items={menu.items}
          onDismiss={closeMenu}
        />
      )}
    </section>
  );
}
