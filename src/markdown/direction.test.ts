import { describe, expect, it } from "vitest";
import { textDirection } from "./direction";

describe("textDirection", () => {
  it("follows the first letter", () => {
    expect(textDirection("שלום world")).toBe("rtl");
    expect(textDirection("hello עולם")).toBe("ltr");
    expect(textDirection("مرحبا")).toBe("rtl");
    expect(textDirection("Привет")).toBe("ltr");
  });

  it("skips digits, punctuation and spaces", () => {
    expect(textDirection("1. — «שלום»")).toBe("rtl");
    expect(textDirection("  42 ")).toBeNull();
    expect(textDirection("")).toBeNull();
  });
});
