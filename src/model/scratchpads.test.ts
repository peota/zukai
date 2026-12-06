import { describe, expect, it } from "vitest";
import { byRecency, firstLineHint, visibleScratchpads } from "./scratchpads";

describe("firstLineHint", () => {
  it("takes the first non-blank line, trimmed", () => {
    expect(firstLineHint("\n\n   SELECT *  FROM orders\nWHERE 1")).toBe(
      "SELECT * FROM orders",
    );
  });

  it("drops leading Markdown and comment markers", () => {
    expect(firstLineHint("# Hiring loop")).toBe("Hiring loop");
    expect(firstLineHint("- [ ] call Dana")).toBe("call Dana");
    expect(firstLineHint("> quoted")).toBe("quoted");
    expect(firstLineHint("// TODO fix")).toBe("TODO fix");
    expect(firstLineHint("-- a query")).toBe("a query");
  });

  it("keeps a bare marker's line when nothing follows it", () => {
    expect(firstLineHint("#\nnext")).toBe("#");
  });

  it("is empty for blank text and caps long lines", () => {
    expect(firstLineHint(" \n\t\n")).toBe("");
    expect(firstLineHint("x".repeat(200))).toHaveLength(80);
  });
});

const items = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe("byRecency", () => {
  it("orders by the list, unknown ones after in their own order", () => {
    expect(ids(byRecency(items("a", "b", "c", "d"), ["c", "a"]))).toEqual([
      "c",
      "a",
      "b",
      "d",
    ]);
  });
});

describe("visibleScratchpads", () => {
  const seven = items("a", "b", "c", "d", "e", "f", "g");

  it("shows all when at most one would be hidden", () => {
    expect(
      ids(visibleScratchpads(items("a", "b", "c", "d", "e", "f"), null)),
    ).toHaveLength(6);
  });

  it("shows the first five", () => {
    expect(ids(visibleScratchpads(seven, "b"))).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });

  it("keeps a hidden active one in the last slot", () => {
    expect(ids(visibleScratchpads(seven, "g"))).toEqual([
      "a",
      "b",
      "c",
      "d",
      "g",
    ]);
  });
});
