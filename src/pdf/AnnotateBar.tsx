// SPIKE: the mark-up bar for pdf.js's annotation editors (highlight, draw,
// text). Anchored top left, the tools never move: the style chip and Save sit
// after them, and the find bar keeps the top right.
import { useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "../ui/icons";

export type Tool = "select" | "highlight" | "draw" | "text";

export interface Swatch {
  name: string;
  hex: string;
}

/** pdf.js's highlight palette: tuned to stay legible over black text. */
export const HIGHLIGHT_COLORS: Swatch[] = [
  { name: "Yellow", hex: "#FFFF98" },
  { name: "Green", hex: "#53FFBC" },
  { name: "Blue", hex: "#80EBFF" },
  { name: "Pink", hex: "#FFCBE6" },
  { name: "Red", hex: "#FF4F5F" },
];

/** Pen and note ink: what reads on a white page. */
export const INK_COLORS: Swatch[] = [
  { name: "Black", hex: "#1F1F1F" },
  { name: "Red", hex: "#E5322D" },
  { name: "Blue", hex: "#1D5FD1" },
  { name: "Green", hex: "#1E8E3E" },
  { name: "Orange", hex: "#F08C00" },
];

export const THICKNESSES = [
  { name: "Thin", value: 1, bar: 1.5 },
  { name: "Medium", value: 3, bar: 3 },
  { name: "Thick", value: 6, bar: 5 },
];

const TOOLS: { tool: Tool; label: string; key: string; icon: IconName }[] = [
  { tool: "select", label: "Select", key: "V", icon: "pointer" },
  { tool: "highlight", label: "Highlight", key: "H", icon: "highlighter" },
  { tool: "draw", label: "Draw", key: "D", icon: "pen" },
  { tool: "text", label: "Text", key: "T", icon: "textTool" },
];

const button =
  "flex h-7 min-w-7 items-center justify-center rounded-[6px] px-1 disabled:pointer-events-none";
const plain = `${button} text-muted hover:bg-row-hover hover:text-text`;
const pressed = `${button} bg-accent-tint text-accent`;

/** The selection ring the accent picker uses: text ink, off the shape. */
const RING_ON = "0 0 0 2px var(--z-surface), 0 0 0 3.5px var(--z-text)";
/** Every swatch is outlined, so black still shows on a dark bar. */
const RING_OFF = "0 0 0 1px color-mix(in srgb, var(--z-text) 28%, transparent)";

const Divider = () => (
  <span aria-hidden="true" className="mx-1 h-4 w-px bg-hairline" />
);

export interface AnnotateBarProps {
  tool: Tool;
  onTool(t: Tool): void;
  color: string;
  onColor(hex: string): void;
  thickness: number;
  onThickness(v: number): void;
  dirty: boolean;
  saving: boolean;
  /** The last save's failure, until the next try. */
  saveError: string | null;
  onSave(): void;
  onUndo(): void;
  onRedo(): void;
  /** Mod+ in the key hints: Ctrl or ⌘. */
  mod: string;
  /** The find bar is open: in a narrow pane the bar moves below it. */
  findOpen: boolean;
}

export function AnnotateBar(p: AnnotateBarProps) {
  const [popover, setStyleOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const colors =
    p.tool === "highlight"
      ? HIGHLIGHT_COLORS
      : p.tool === "draw" || p.tool === "text"
        ? INK_COLORS
        : null;
  const current = colors?.find((c) => c.hex === p.color) ?? colors?.[0];
  /** Open only while the tool has styles to pick. */
  const styleOpen = popover && colors !== null;

  // The style popover closes on Escape (before the viewer's keys see it), a
  // press outside, or the window losing focus.
  useEffect(() => {
    if (!styleOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setStyleOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setStyleOpen(false);
    };
    const onBlur = () => setStyleOpen(false);
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [styleOpen]);

  const toolName = TOOLS.find((t) => t.tool === p.tool)?.label ?? "";
  const showSave = p.dirty || p.saving || p.saveError !== null;

  return (
    <div
      ref={rootRef}
      role="toolbar"
      aria-label="Mark up"
      data-annotate-bar=""
      className={
        "absolute left-3 z-10 flex items-center rounded-float bg-surface p-1 text-ui text-text shadow-float " +
        // Find takes the top right; where both don't fit, drop below it.
        (p.findOpen ? "top-3 @max-[800px]:top-[64px]" : "top-3")
      }
      // Presses on the bar never start a stroke or drop a selection.
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-0.5">
        {TOOLS.map((t) => (
          <button
            key={t.tool}
            type="button"
            title={`${t.label} (${t.key})`}
            aria-label={t.label}
            aria-pressed={p.tool === t.tool}
            onClick={() => {
              setStyleOpen(false);
              p.onTool(t.tool);
            }}
            className={p.tool === t.tool ? pressed : plain}
          >
            <Icon name={t.icon} />
          </button>
        ))}
      </div>
      <Divider />
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          title={`Undo (${p.mod}+Z)`}
          aria-label="Undo"
          onClick={p.onUndo}
          className={plain}
        >
          <Icon name="undo" />
        </button>
        <button
          type="button"
          title={`Redo (${p.mod}+Shift+Z)`}
          aria-label="Redo"
          onClick={p.onRedo}
          className={plain}
        >
          <Icon name="redo" />
        </button>
      </div>
      {colors && current && (
        <>
          <Divider />
          <div className="relative">
            <button
              type="button"
              title={`${toolName} style`}
              aria-label={`${toolName} style: ${current.name}`}
              aria-haspopup="dialog"
              aria-expanded={styleOpen}
              onClick={() => setStyleOpen((o) => !o)}
              className={`${styleOpen ? pressed : plain} gap-1.5 px-1.5`}
            >
              <span
                className="block size-3.5 rounded-full"
                style={{ background: current.hex, boxShadow: RING_OFF }}
              />
              {p.tool === "draw" && (
                <span
                  className="block w-3.5 rounded-full bg-current"
                  style={{
                    height:
                      THICKNESSES.find((t) => t.value === p.thickness)?.bar ??
                      3,
                  }}
                />
              )}
              <Icon name="chevronDown" size={12} />
            </button>
            {styleOpen && (
              <div
                role="dialog"
                aria-label={`${toolName} style`}
                className="z-fade-in absolute top-[calc(100%+8px)] left-0 z-20 flex flex-col gap-2 rounded-float bg-surface p-2 shadow-float"
              >
                <div role="group" aria-label="Colour" className="flex gap-1">
                  {colors.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      title={c.name}
                      aria-label={c.name}
                      aria-pressed={p.color === c.hex}
                      onClick={() => {
                        p.onColor(c.hex);
                        if (p.tool !== "draw") setStyleOpen(false);
                      }}
                      className="flex size-7 items-center justify-center rounded-[6px] hover:bg-row-hover"
                    >
                      <span
                        className="block size-4 rounded-full"
                        style={{
                          background: c.hex,
                          boxShadow: p.color === c.hex ? RING_ON : RING_OFF,
                        }}
                      />
                    </button>
                  ))}
                </div>
                {p.tool === "draw" && (
                  <div
                    role="group"
                    aria-label="Thickness"
                    className="flex gap-1"
                  >
                    {THICKNESSES.map((t) => (
                      <button
                        key={t.value}
                        type="button"
                        title={t.name}
                        aria-label={t.name}
                        aria-pressed={p.thickness === t.value}
                        onClick={() => p.onThickness(t.value)}
                        className="flex h-7 flex-1 items-center justify-center rounded-[6px] text-text hover:bg-row-hover"
                        style={{
                          boxShadow:
                            p.thickness === t.value
                              ? "inset 0 0 0 1.5px var(--z-text)"
                              : undefined,
                        }}
                      >
                        <span
                          className="block w-5 rounded-full bg-current"
                          style={{ height: t.bar }}
                        />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
      {showSave && (
        <>
          <Divider />
          <button
            type="button"
            title={
              p.saveError
                ? `Couldn't save the marks: ${p.saveError}. Try again (${p.mod}+S)`
                : `Save the marks into the PDF (${p.mod}+S)`
            }
            disabled={p.saving}
            onClick={p.onSave}
            className={`${button} gap-1.5 px-2 text-ui-sm font-medium hover:bg-row-hover ${
              p.saveError ? "text-danger" : "text-accent"
            }`}
          >
            {p.saving ? (
              <Icon name="spinner" size={14} className="animate-spin" />
            ) : (
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${p.saveError ? "bg-danger" : "bg-accent"}`}
              />
            )}
            <span aria-live="polite">
              {p.saving ? "Saving" : p.saveError ? "Save failed" : "Save"}
            </span>
          </button>
        </>
      )}
    </div>
  );
}
