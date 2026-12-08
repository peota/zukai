import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Change } from "../../git/api";
import { ChangesList } from "./ChangesList";

const FOLDER = "C:\\Lib";

function setup(
  changes: Change[] | undefined,
  over: { active?: string | null } = {},
) {
  const p = {
    folder: FOLDER,
    changes,
    onOpenDiff: vi.fn(),
    onOpenFile: vi.fn(),
    onCopyPath: vi.fn(),
    ...over,
  };
  render(<ChangesList {...p} />);
  return p;
}

const rows = () => screen.getAllByRole("option");
const menuItems = () =>
  within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((el) => el.textContent);

describe("ChangesList", () => {
  it("shows the heading with the count and rows sorted by path", () => {
    setup([
      { path: "standup.md", status: "modified" },
      { path: "ideas/rust.md", status: "added" },
      { path: "a/b/old.txt", status: "deleted" },
    ]);
    expect(screen.getByText("CHANGES")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    const r = rows();
    expect(r.map((li) => li.getAttribute("data-path"))).toEqual([
      "a/b/old.txt",
      "ideas/rust.md",
      "standup.md",
    ]);
    expect(within(r[1]).getByText("A")).toBeTruthy();
    expect(within(r[1]).getByText("rust.md")).toBeTruthy();
    expect(within(r[1]).getByText("ideas")).toBeTruthy();
    expect(within(r[0]).getByText("D")).toBeTruthy();
    expect(within(r[0]).getByText("a/b")).toBeTruthy();
    expect(within(r[2]).getByText("M")).toBeTruthy();
  });

  it("click and Enter open the diff", () => {
    const p = setup([
      { path: "notes/new.md", oldPath: "old.md", status: "renamed" },
      { path: "x.md", status: "modified" },
    ]);
    fireEvent.click(rows()[0]);
    expect(p.onOpenDiff).toHaveBeenCalledWith({
      folder: FOLDER,
      path: "notes/new.md",
      oldPath: "old.md",
      status: "renamed",
    });
    fireEvent.keyDown(rows()[1], { key: "Enter" });
    expect(p.onOpenDiff).toHaveBeenLastCalledWith({
      folder: FOLDER,
      path: "x.md",
      status: "modified",
    });
    expect(rows()[0].title).toBe("old.md → notes/new.md");
  });

  it("context menu has Open file and Copy path, no Open file for deleted", () => {
    const p = setup([
      { path: "gone.md", status: "deleted" },
      { path: "notes/here.md", status: "modified" },
    ]);
    fireEvent.contextMenu(rows()[1], { clientX: 10, clientY: 10 });
    expect(menuItems()).toEqual(["Open file", "Copy path"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Open file" }));
    expect(p.onOpenFile).toHaveBeenCalledWith("C:\\Lib\\notes\\here.md");

    fireEvent.contextMenu(rows()[0], { clientX: 10, clientY: 10 });
    expect(menuItems()).toEqual(["Copy path"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy path" }));
    expect(p.onCopyPath).toHaveBeenCalledWith("C:\\Lib\\gone.md");
  });

  it("empty shows No changes", () => {
    setup([]);
    expect(screen.getByText("No changes")).toBeTruthy();
    expect(screen.queryAllByRole("option")).toEqual([]);
  });

  it("names each row by its status and path", () => {
    setup([
      { path: "notes/new.md", oldPath: "old.md", status: "renamed" },
      { path: "x.md", status: "modified" },
    ]);
    expect(screen.getByRole("listbox", { name: "Changed files" })).toBeTruthy();
    expect(rows().map((r) => r.getAttribute("aria-label"))).toEqual([
      "Renamed: old.md → notes/new.md",
      "Modified: x.md",
    ]);
  });

  it("the tab stop follows the focused row", () => {
    setup([
      { path: "a.md", status: "added" },
      { path: "b.md", status: "added" },
      { path: "c.md", status: "added" },
    ]);
    const stops = () => rows().map((r) => r.tabIndex);
    expect(stops()).toEqual([0, -1, -1]);
    rows()[0].focus();
    fireEvent.keyDown(rows()[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows()[1]);
    expect(stops()).toEqual([-1, 0, -1]);
    fireEvent.click(rows()[2]);
    expect(stops()).toEqual([-1, -1, 0]);
    // Home and End jump to the ends.
    fireEvent.keyDown(rows()[2], { key: "Home" });
    expect(document.activeElement).toBe(rows()[0]);
    fireEvent.keyDown(rows()[0], { key: "End" });
    expect(document.activeElement).toBe(rows()[2]);
  });

  it("marks the open diff's row and lists conflicts first", () => {
    setup(
      [
        { path: "a.md", status: "added" },
        { path: "b.md", status: "modified" },
        { path: "z.md", status: "conflicted" },
      ],
      { active: "b.md" },
    );
    expect(rows().map((r) => r.dataset.path)).toEqual(["z.md", "a.md", "b.md"]);
    const open = rows()[2];
    expect(open.getAttribute("aria-selected")).toBe("true");
    expect(open.className).toContain("bg-row-sel");
    expect(rows()[1].getAttribute("aria-selected")).toBe("false");
  });

  it("shows the first 500 rows, then how many more", () => {
    const many: Change[] = Array.from({ length: 501 }, (_, i) => ({
      path: `f${String(i).padStart(4, "0")}.md`,
      status: "added",
    }));
    setup(many);
    expect(rows()).toHaveLength(500);
    expect(screen.getByText("and 1 more files")).toBeTruthy();
  });

  it("inks each status's letter and name in its own color", () => {
    setup([
      { path: "a.md", status: "conflicted" },
      { path: "b.md", status: "modified" },
      { path: "c.md", status: "added" },
      { path: "d.md", status: "deleted" },
      { path: "e.md", oldPath: "x.md", status: "renamed" },
    ]);
    const ink = ["conflicted", "modified", "added", "deleted", "renamed"];
    rows().forEach((li, i) => {
      const letter = within(li).getByText("UMADR"[i]);
      const name = within(li).getByText((_, el) =>
        Boolean(
          el?.matches("span.min-w-0") &&
          el.textContent?.endsWith("abcde"[i] + ".md"),
        ),
      );
      expect(letter.className).toContain(`text-git-${ink[i]}`);
      expect(name.className).toContain(`text-git-${ink[i]}`);
    });
    // A deleted file's name is struck through, as in VS Code.
    expect(within(rows()[3]).getByText("d.md").className).toContain(
      "line-through",
    );
    expect(within(rows()[1]).getByText("b.md").className).not.toContain(
      "line-through",
    );
  });

  it("lists odd names verbatim", () => {
    const p = setup([{ path: 'notes/日本 plan "v2".md', status: "added" }]);
    expect(screen.getByText('日本 plan "v2".md')).toBeTruthy();
    fireEvent.click(rows()[0]);
    expect(p.onOpenDiff).toHaveBeenCalledWith({
      folder: FOLDER,
      path: 'notes/日本 plan "v2".md',
      status: "added",
    });
  });
});
