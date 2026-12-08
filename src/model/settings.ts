import type { MarkdownMode } from "./types";

/** "system" follows the OS light or dark mode, live. */
export type ThemePref = "system" | "light" | "dark";

/** The palettes shown in Light mode (and for a light OS under System). */
export type LightTheme = "paper" | "solar-light";
/** The palettes shown in Dark mode (and for a dark OS under System). */
export type DarkTheme = "graphite" | "midnight" | "solar-dark";
/** The accent: selection, focus, links and checks, on every theme. */
export type Accent = "blue" | "violet" | "green" | "orange" | "pink";

/** A diff Tab's layout: the two sides in columns (as VS Code), or one inline column. */
export type DiffLayout = "split" | "unified";
export const DIFF_LAYOUTS: readonly DiffLayout[] = ["split", "unified"];

export const LIGHT_THEMES: readonly LightTheme[] = ["paper", "solar-light"];
export const DARK_THEMES: readonly DarkTheme[] = [
  "graphite",
  "midnight",
  "solar-dark",
];
export const ACCENTS: readonly Accent[] = [
  "blue",
  "violet",
  "green",
  "orange",
  "pink",
];

/** The user's preferences; saved in the Session. */
export interface Settings {
  theme: ThemePref;
  lightTheme: LightTheme;
  darkTheme: DarkTheme;
  accent: Accent;
  /** The base text size of the app's chrome (sidebar, tabs, menus, dialogs), in px. */
  uiFontSize: number;
  /**
   * The whole window's scale, as a browser's zoom: text, spacing and icons
   * alike (1.25 is 125%). One of UI_SCALES.
   */
  uiScale: number;
  /** New and newly opened Tabs start with word wrap on (Alt+Z per Tab). */
  wrapNewTabs: boolean;
  /** The line-number gutter in the text editor. */
  lineNumbers: boolean;
  /** Files (not Scratchpads) save themselves as you type; off, they save on Ctrl+S. */
  autosaveFiles: boolean;
  /** Git status, Pull, Commit and Push for library folders. */
  gitSync: boolean;
  /** The active Tab's File is shown in the Library tree: its folders open, its row scrolled into view. */
  revealActiveFile: boolean;
  /** The editor's share of the row beside a Markdown or HTML preview (the preview has the rest). */
  previewSplit: number;
  /** How a Markdown file (or a picked-Markdown Scratchpad) opens. */
  markdownDefault: MarkdownMode;
  /** Where the terminal panel docks: under the editor or beside it. */
  terminalPosition: TerminalPosition;
  /** The terminal panel's height when docked at the bottom, in px. */
  terminalHeight: number;
  /** The terminal panel's width when docked at the side, in px. */
  terminalWidth: number;
  /** The Git panel's width in px. */
  gitWidth: number;
  /** How a diff Tab lays out the last commit and the disk. */
  diffLayout: DiffLayout;
}

export type TerminalPosition = "bottom" | "side";
export const TERMINAL_POSITIONS: readonly TerminalPosition[] = [
  "bottom",
  "side",
];

export const TERMINAL_MIN_HEIGHT = 120;
export const TERMINAL_MIN_WIDTH = 240;
export const GIT_MIN_WIDTH = 280;
/** The Git panel's old default width: a session still on it gets the new one. */
const OLD_GIT_WIDTH = 320;

/** A terminal size in whole pixels, at least `min` and at most 70% of `available`. */
export function clampTerminalSize(
  px: number,
  min: number,
  available: number,
): number {
  const max = 0.7 * available;
  if (max < min) return min;
  return Math.min(max, Math.max(min, Math.round(px)));
}

export const DEFAULT_UI_FONT_SIZE = 14;
export const MIN_UI_FONT_SIZE = 11;
export const MAX_UI_FONT_SIZE = 18;

/** A UI font size in whole pixels within MIN_UI_FONT_SIZE–MAX_UI_FONT_SIZE. */
export function clampUiFontSize(px: number): number {
  return Math.min(MAX_UI_FONT_SIZE, Math.max(MIN_UI_FONT_SIZE, Math.round(px)));
}

/** The Interface size choices; 110% reads comfortably on a desktop screen. */
export const UI_SCALES: readonly number[] = [0.9, 1, 1.1, 1.25, 1.5];
export const DEFAULT_UI_SCALE = 1.1;

/** The Interface size nearest `v` (a malformed one is the default). */
export function clampUiScale(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return DEFAULT_UI_SCALE;
  return UI_SCALES.reduce((best, s) =>
    Math.abs(s - v) < Math.abs(best - v) ? s : best,
  );
}

export const SPLIT_MIN = 0.2;
export const SPLIT_MAX = 0.8;

/** A split share kept within 20–80%, to the nearest 0.1%. */
export function clampSplit(r: number): number {
  return Math.round(Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, r)) * 1000) / 1000;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  theme: "system",
  lightTheme: "paper",
  darkTheme: "graphite",
  accent: "blue",
  uiFontSize: DEFAULT_UI_FONT_SIZE,
  uiScale: DEFAULT_UI_SCALE,
  wrapNewTabs: false,
  lineNumbers: true,
  autosaveFiles: false,
  gitSync: true,
  revealActiveFile: true,
  previewSplit: 0.5,
  markdownDefault: "rich",
  terminalPosition: "bottom",
  terminalHeight: 280,
  terminalWidth: 480,
  gitWidth: 380,
  diffLayout: "split",
});

const THEMES: readonly string[] = ["system", "light", "dark"];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function oneOf<T extends string>(v: unknown, all: readonly T[], d: T): T {
  return typeof v === "string" && (all as readonly string[]).includes(v)
    ? (v as T)
    : d;
}

function storedSize(v: unknown, min: number, d: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= min
    ? Math.round(v)
    : d;
}

/** Settings from a Session: each malformed or missing value is its default. */
export function parseSettings(v: unknown): Settings {
  const d = DEFAULT_SETTINGS;
  if (!isObject(v)) return { ...d };
  return {
    theme:
      typeof v.theme === "string" && THEMES.includes(v.theme)
        ? (v.theme as ThemePref)
        : d.theme,
    lightTheme: oneOf(v.lightTheme, LIGHT_THEMES, d.lightTheme),
    darkTheme: oneOf(v.darkTheme, DARK_THEMES, d.darkTheme),
    accent: oneOf(v.accent, ACCENTS, d.accent),
    uiFontSize:
      typeof v.uiFontSize === "number" && Number.isFinite(v.uiFontSize)
        ? clampUiFontSize(v.uiFontSize)
        : d.uiFontSize,
    uiScale: clampUiScale(v.uiScale),
    wrapNewTabs:
      typeof v.wrapNewTabs === "boolean" ? v.wrapNewTabs : d.wrapNewTabs,
    lineNumbers:
      typeof v.lineNumbers === "boolean" ? v.lineNumbers : d.lineNumbers,
    autosaveFiles:
      typeof v.autosaveFiles === "boolean" ? v.autosaveFiles : d.autosaveFiles,
    gitSync: typeof v.gitSync === "boolean" ? v.gitSync : d.gitSync,
    revealActiveFile:
      typeof v.revealActiveFile === "boolean"
        ? v.revealActiveFile
        : d.revealActiveFile,
    previewSplit:
      typeof v.previewSplit === "number" && Number.isFinite(v.previewSplit)
        ? clampSplit(v.previewSplit)
        : d.previewSplit,
    markdownDefault:
      v.markdownDefault === "rich" || v.markdownDefault === "markdown"
        ? v.markdownDefault
        : d.markdownDefault,
    terminalPosition: oneOf(
      v.terminalPosition,
      TERMINAL_POSITIONS,
      d.terminalPosition,
    ),
    terminalHeight: storedSize(
      v.terminalHeight,
      TERMINAL_MIN_HEIGHT,
      d.terminalHeight,
    ),
    terminalWidth: storedSize(
      v.terminalWidth,
      TERMINAL_MIN_WIDTH,
      d.terminalWidth,
    ),
    gitWidth:
      v.gitWidth === OLD_GIT_WIDTH
        ? d.gitWidth
        : storedSize(v.gitWidth, GIT_MIN_WIDTH, d.gitWidth),
    diffLayout: oneOf(v.diffLayout, DIFF_LAYOUTS, d.diffLayout),
  };
}
