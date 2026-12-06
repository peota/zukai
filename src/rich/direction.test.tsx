import { act } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mountRich, select } from "./richTestKit";

describe("rich editor direction", () => {
  it("shows each block in the direction of its own text", async () => {
    const { view } = await mountRich(
      [
        "# כותרת",
        "",
        "hello עולם",
        "",
        "- פריט",
        "  - item",
        "",
        "```",
        "שלום",
        "```",
        "",
      ].join("\n"),
    );
    const dir = (sel: string) =>
      view.dom.querySelector(sel)?.getAttribute("dir");
    expect(dir("h1")).toBe("rtl");
    expect(dir(":scope > p")).toBe("ltr");
    expect(dir("ul")).toBe("rtl");
    expect(dir("li")).toBe("rtl");
    expect(dir("li li")).toBe("ltr");
    expect(dir("pre")).toBe("ltr");
  });

  it("follows typing", async () => {
    const { view } = await mountRich("x\n");
    const p = () => view.dom.querySelector("p")!;
    expect(p().getAttribute("dir")).toBe("ltr");
    act(() => select(view, "x"));
    act(() => view.dispatch(view.state.tr.insertText("שלום")));
    expect(p().getAttribute("dir")).toBe("rtl");
  });
});
