import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import type { ReactNode } from "react";
import type {
  FileFormat,
  ImageInfo,
  LanguageId,
  MarkdownMode,
  PdfInfo,
  PdfZoom,
  PreviewMode,
  TableInfo,
} from "../model/types";
import type { Delimiter } from "../table/parse";
import { DELIMITER_NAMES } from "../model/kinds";
import type { SaveStatus } from "../storage/autosave";
import { encodingLabel, lineEndingLabel } from "./encodings";
import { Menu } from "./Menu";
import { Radios } from "./Radios";
import { DirtyDot } from "./git/FolderPicker";
import { MAX_ZOOM, MIN_ZOOM } from "../pdf/zoom";

export type FormatKind = "beautify" | "minify";

export interface StatusBarProps {
  line: number;
  col: number;
  language: LanguageId;
  saveStatus: SaveStatus;
  onPickLanguage(): void;
  /** The language picker is open: its chip shows it. */
  languageOpen?: boolean;
  /** What a Scratchpad shows (it's always written this way). */
  platformLineEnding: "lf" | "crlf";
  /** Absent for a Scratchpad. */
  file?: { format: FileFormat; readonly: boolean };
  /** Open the menu above this chip. */
  onEncodingMenu(anchor: DOMRect): void;
  onLineEndingMenu(anchor: DOMRect): void;
  /** Which of those menus is open, to highlight its chip. */
  openMenu?: "encoding" | "lineEnding" | null;
  /** The Format chip, for JSON. */
  showFormat: boolean;
  onFormat(kind: FormatKind): void;
  /** The Format menu closed (picked or dismissed): refocus the editor. */
  onFormatClose?(): void;
  /** A short message, e.g. "Open files, not folders". */
  notice?: string;
  /** Shown next to Beautify. */
  beautifyHint?: string;
  /**
   * A Tab that isn't text (a Canvas) shows only this label: no position,
   * Language, encoding, line ending or Format.
   */
  kindLabel?: string;
  /** An Image Tab: shown in place of `kindLabel` once the image has loaded. */
  image?: ImageInfo;
  /** A PDF Tab's page, zoom and size, once a page has shown. */
  pdf?: PdfInfo;
  /** Go to this page (already clamped to 1..pages). */
  onGoToPage?(page: number): void;
  /** Zoom the PDF: a step in or out, fit width, or a scale. */
  onZoom?(zoom: PdfZoom): void;
  /** Bumped by the go to page command: opens the page input. */
  pageInputSignal?: number;
  /** A PDF Tab's quiet "Open with default app". */
  onOpenDefault?(): void;
  /**
   * A Markdown or HTML Tab's preview switch (Edit, Split, Preview); `hint` is its
   * shortcut, shown in the tooltip.
   */
  preview?: {
    /** Which preview the Tab has; Markdown when omitted. */
    kind?: "markdown" | "html";
    mode: "edit" | PreviewMode;
    /** Only for an HTML Tab in Split or Preview. */
    onOpenInBrowser?(): void;
    onChange(mode: "edit" | PreviewMode): void;
    hint?: string;
  };
  /**
   * A Markdown Tab's editor switch (Rich, Markdown); `hint` is its shortcut.
   * Rich has no preview and no line and column.
   */
  markdownMode?: {
    mode: MarkdownMode;
    onChange(mode: MarkdownMode): void;
    hint?: string;
  };
  /**
   * A Table Tab: its View switch (`viewHint` is its shortcut), Delimiter and
   * Header row. The grid has no line and column; raw text, a text editor, has.
   */
  table?: TableStatus;
  /** The gear at the far left; its tooltip shows `settingsHint`. */
  onSettings?(): void;
  /** A newer Zukai is out: the gear carries a dot. */
  updateVersion?: string | null;
  settingsHint?: string;
  /**
   * The Agent button at the far right: it opens the New terminal menu above
   * it. `open` is whether that menu is open; `hint` its shortcut.
   */
  agent?: { open: boolean; onOpen(anchor: DOMRect): void; hint: string };
  /**
   * The Git button beside Agent: shows and hides the Git panel. It names
   * the branch of the repo holding the active Tab (a short hash when HEAD
   * is detached), else just "Git". Absent while git sync is off.
   */
  git?: {
    branch?: string;
    state: "none" | "rebasing" | "merging";
    open: boolean;
    /** Some repo folder has uncommitted changes: the amber dot. */
    dirty: boolean;
    hint?: string;
    onToggle(): void;
  };
}

export interface TableStatus {
  view: "grid" | "raw";
  onView(view: "grid" | "raw"): void;
  viewHint?: string;
  /** Rows and columns, only while the last count is still the text's. */
  info?: TableInfo;
  /**
   * The grid: the Tab's Delimiter, or the one last read (absent until read).
   * Raw text: only one the user set; without it there is no Delimiter chip.
   */
  delimiter?: Delimiter;
  /** The Tab's own Delimiter (the user set it): else the shown one is a guess. */
  delimiterSet?: boolean;
  header: boolean;
  onDelimiter(delimiter: Delimiter): void;
  onHeader(on: boolean): void;
}

/**
 * Everything in the bar sits on one 24px line: chips, static items and the
 * switches' tracks. Every control is in the Tab order (a click still leaves
 * the keyboard in the editor). Narrow bars drop their least needed items
 * first (`HIDE_*`, by the bar's own width), and Git and Agent always stay.
 */
const PANEL_TOGGLE =
  "flex h-6 shrink-0 items-center gap-1.5 rounded-[5px] px-2 ";
const panelToggle = (open: boolean) =>
  PANEL_TOGGLE +
  (open ? "bg-row-sel text-text" : "hover:bg-row-hover hover:text-text");

export const LANGUAGE_LABELS: Record<LanguageId, string> = {
  plaintext: "Plain Text",
  markdown: "Markdown",
  json: "JSON",
  javascript: "JavaScript",
  typescript: "TypeScript",
  html: "HTML",
  xml: "XML",
  css: "CSS",
  sql: "SQL",
  python: "Python",
  csharp: "C#",
  yaml: "YAML",
  shell: "Shell",
};

const CHIP =
  "flex h-6 shrink-0 items-center gap-1 rounded-[5px] px-2 hover:bg-row-hover hover:text-text aria-expanded:bg-row-sel aria-expanded:text-text";
/** A static item: the chips' line and padding, so text keeps one rhythm. */
const STATIC = "flex h-6 shrink-0 items-center px-2 tabular-nums";
/** Under 860px: sizes and the second count go. */
const HIDE_WIDE = "@max-[860px]:hidden";
/** Under 720px: Git and Agent keep only their icons; long labels go. */
const HIDE_MID = "@max-[720px]:hidden";
/** Under 600px: what's left of the details goes. */
const HIDE_NARROW = "@max-[600px]:hidden";
/**
 * The middle of the bar: right-aligned, and when even the narrow bar can't
 * hold it, cut from its start (the least needed end), never over Git.
 */
const CLUSTER =
  // The padding keeps focus rings inside the clip.
  "ml-auto -mr-1 flex min-w-0 items-center justify-end gap-2 overflow-hidden py-1 pr-1 pl-1";
/** A click leaves the keyboard where it was (the editor). */
const keepFocus = (e: { preventDefault(): void }) => e.preventDefault();

export function StatusBar({
  line,
  col,
  language,
  saveStatus,
  onPickLanguage,
  languageOpen = false,
  platformLineEnding,
  file,
  onEncodingMenu,
  onLineEndingMenu,
  openMenu = null,
  showFormat,
  onFormat,
  onFormatClose,
  notice,
  beautifyHint,
  kindLabel,
  image,
  pdf,
  onGoToPage,
  onZoom,
  pageInputSignal,
  onOpenDefault,
  onSettings,
  settingsHint,
  updateVersion,
  preview,
  markdownMode,
  table,
  agent,
  git,
}: StatusBarProps) {
  const rich = markdownMode?.mode === "rich";
  const tableGrid = table?.view === "grid";
  const [delimiterAt, setDelimiterAt] = useState<DOMRect | null>(null);
  const closeDelimiter = useCallback(() => setDelimiterAt(null), []);
  // Another Tab: its Delimiter menu goes with it.
  if (delimiterAt && !table) setDelimiterAt(null);
  const [formatAt, setFormatAt] = useState<DOMRect | null>(null);
  const closeFormat = useCallback(() => {
    setFormatAt(null);
    onFormatClose?.();
  }, [onFormatClose]);
  const [zoomAt, setZoomAt] = useState<DOMRect | null>(null);
  const closeZoom = useCallback(() => setZoomAt(null), []);
  // Another Tab (or none shown): its zoom menu goes with it.
  if (zoomAt && !pdf) setZoomAt(null);
  const scratchEnding = platformLineEnding === "crlf" ? "CRLF" : "LF";

  return (
    <div className="@container flex h-8 shrink-0 select-none items-center gap-4 overflow-hidden whitespace-nowrap border-t border-hairline bg-chrome px-4 text-ui-sm text-muted">
      {onSettings && (
        <button
          type="button"
          onMouseDown={keepFocus}
          aria-label={
            updateVersion
              ? `Settings, Zukai ${updateVersion} available`
              : "Settings"
          }
          title={
            (settingsHint ? `Settings (${settingsHint})` : "Settings") +
            (updateVersion ? ` · Zukai ${updateVersion} is available` : "")
          }
          onClick={onSettings}
          className="relative -ml-1 flex size-6 shrink-0 items-center justify-center rounded-[5px] text-faint hover:bg-row-hover hover:text-text"
        >
          <Icon name="settings" size={14} />
          {updateVersion && (
            <span
              data-testid="update-dot"
              className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-accent shadow-[0_0_0_1.5px_var(--z-chrome)]"
            />
          )}
        </button>
      )}
      {kindLabel === undefined && !rich && !tableGrid ? (
        <span className="shrink-0 tabular-nums">
          {file?.readonly ? "Read-only" : `Ln ${line}, Col ${col}`}
        </span>
      ) : (
        // An image or a PDF is only ever viewed: no need to say so.
        file?.readonly &&
        !image &&
        !pdf && <span className="shrink-0">Read-only</span>
      )}
      {saveStatus === "error" && (
        <span
          role="status"
          title="The last write to disk failed"
          className="shrink-0 text-danger"
        >
          Not saved
        </span>
      )}
      {notice && (
        <span role="status" className="min-w-0 truncate text-muted">
          {notice}
        </span>
      )}
      {kindLabel !== undefined && image ? (
        <div className={CLUSTER}>
          <span className={`${STATIC} ${HIDE_NARROW}`}>
            {`${image.width} × ${image.height}`}
          </span>
          <span className={STATIC}>{image.format}</span>
          <span className={`${STATIC} ${HIDE_WIDE}`}>
            {fileSize(image.bytes)}
          </span>
        </div>
      ) : kindLabel !== undefined && pdf ? (
        <div className={CLUSTER}>
          <span className={`${STATIC} ${HIDE_MID} text-faint`}>
            {kindLabel}
          </span>
          <div className="flex shrink-0 items-center gap-0.5">
            <StepButton
              label="Previous page"
              icon="chevronLeft"
              disabled={pdf.page <= 1}
              onClick={() => onGoToPage?.(pdf.page - 1)}
            />
            <PageField
              pdf={pdf}
              onGoToPage={onGoToPage}
              signal={pageInputSignal}
            />
            <StepButton
              label="Next page"
              icon="chevronRight"
              disabled={pdf.page >= pdf.pages}
              onClick={() => onGoToPage?.(pdf.page + 1)}
            />
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <StepButton
              label="Zoom out"
              icon="minus"
              disabled={pdf.zoom <= MIN_ZOOM + ZOOM_EPSILON}
              onClick={() => onZoom?.("out")}
            />
            <button
              type="button"
              onMouseDown={keepFocus}
              data-menu-anchor="zoom"
              aria-label="Zoom"
              aria-haspopup="menu"
              aria-expanded={zoomAt !== null}
              title="Zoom"
              onClick={(e) =>
                zoomAt
                  ? closeZoom()
                  : setZoomAt(e.currentTarget.getBoundingClientRect())
              }
              className={`${CHIP} min-w-[6ch] justify-center tabular-nums`}
            >
              {`${Math.round(pdf.zoom * 100)}%`}
            </button>
            <StepButton
              label="Zoom in"
              icon="plus"
              disabled={pdf.zoom >= MAX_ZOOM - ZOOM_EPSILON}
              onClick={() => onZoom?.("in")}
            />
          </div>
          <span className={`${STATIC} ${HIDE_WIDE}`}>
            {fileSize(pdf.bytes)}
          </span>
          {onOpenDefault && (
            <button
              type="button"
              onMouseDown={keepFocus}
              onClick={onOpenDefault}
              aria-label="Open with default app"
              title="Open with default app"
              className={CHIP}
            >
              <Icon
                name="externalLink"
                size={13}
                className="text-faint @min-[721px]:hidden"
              />
              <span className={HIDE_MID}>Open with default app</span>
            </button>
          )}
        </div>
      ) : kindLabel !== undefined ? (
        <span className={`${STATIC} ml-auto text-faint`}>{kindLabel}</span>
      ) : table ? (
        // The View switch comes after everything that differs between the
        // Views or changes with the Filter, so it never moves sideways.
        <div className={CLUSTER}>
          <span className={`${STATIC} ${HIDE_MID} text-faint`}>Table</span>
          {table.info && (
            <>
              <span className={`${STATIC} ${HIDE_NARROW}`}>
                {rowCount(table.info.rows, table.info.shown)}
              </span>
              <span className={`${STATIC} ${HIDE_WIDE}`}>
                {count(table.info.cols, "column")}
              </span>
            </>
          )}
          {(tableGrid || table.delimiter) && (
            <Chip
              anchor="delimiter"
              label="Delimiter"
              title={
                table.delimiterSet
                  ? "Delimiter: set by you"
                  : "Delimiter: guessed from the file, click to change"
              }
              expanded={delimiterAt !== null}
              onClick={(r) =>
                delimiterAt ? closeDelimiter() : setDelimiterAt(r)
              }
            >
              {table.delimiter ? DELIMITER_NAMES[table.delimiter] : "Delimiter"}
            </Chip>
          )}
          {/* Header row changes only the grid: none in raw text. */}
          {tableGrid && (
            <button
              type="button"
              aria-pressed={table.header}
              onMouseDown={keepFocus}
              onClick={() => table.onHeader(!table.header)}
              className={CHIP}
            >
              Header row
              {table.header && (
                <Icon name="check" size={12} className="text-accent" />
              )}
            </button>
          )}
          <Sep />
          <ViewSwitch
            mode={table.view}
            onChange={table.onView}
            hint={table.viewHint}
          />
          {file && (
            <>
              <Sep />
              <FormatChips
                format={file.format}
                openMenu={openMenu}
                onEncodingMenu={onEncodingMenu}
                onLineEndingMenu={onLineEndingMenu}
              />
            </>
          )}
        </div>
      ) : (
        <div className={CLUSTER}>
          {markdownMode && <ModeSwitch {...markdownMode} />}
          {markdownMode && preview && !rich && <Sep />}
          {preview && !rich && <PreviewSwitch {...preview} />}
          {preview?.onOpenInBrowser && !rich && (
            <button
              type="button"
              onMouseDown={keepFocus}
              aria-label="Open in browser"
              title="Open in browser"
              onClick={preview.onOpenInBrowser}
              className="flex size-6 shrink-0 items-center justify-center rounded-[5px] text-faint hover:bg-row-hover hover:text-text"
            >
              <Icon name="externalLink" size={14} />
            </button>
          )}
          {(markdownMode || preview) && <Sep />}
          {showFormat && (
            <Chip
              anchor="format"
              label="Format"
              chevron={false}
              expanded={formatAt !== null}
              onClick={(r) => (formatAt ? closeFormat() : setFormatAt(r))}
            >
              <Icon name="data" size={13} className="text-faint" />
              Format
            </Chip>
          )}
          {/* The Rich editor is Markdown by its nature: no Language there. */}
          {!rich && (
            <button
              type="button"
              data-language-button
              onMouseDown={keepFocus}
              aria-label={`Language: ${LANGUAGE_LABELS[language]}`}
              aria-haspopup="dialog"
              aria-expanded={languageOpen}
              title="Language"
              onClick={onPickLanguage}
              className={CHIP}
            >
              {LANGUAGE_LABELS[language]}
              <Chevron />
            </button>
          )}
          {file ? (
            <FormatChips
              format={file.format}
              openMenu={openMenu}
              onEncodingMenu={onEncodingMenu}
              onLineEndingMenu={onLineEndingMenu}
            />
          ) : (
            <span
              className={STATIC}
              title={`A Scratchpad is saved as UTF-8 with ${scratchEnding} line endings`}
            >
              {`UTF-8 · ${scratchEnding}`}
            </span>
          )}
        </div>
      )}
      {(git || agent) && (
        <>
          <Sep />
          {/* Git (its panel docks above it) and the agent menu. */}
          <div className="-mr-1 flex min-w-0 shrink-0 items-center gap-1">
            {git && (
              <button
                type="button"
                onMouseDown={keepFocus}
                data-git-chip
                aria-label={
                  "Git" +
                  (git.branch ? `: ${git.branch}` : "") +
                  (git.state !== "none" ? `, ${git.state}` : "")
                }
                aria-pressed={git.open}
                title={
                  (git.branch ? `${git.branch}: Git` : "Git") +
                  (git.hint ? ` (${git.hint})` : "")
                }
                onClick={git.onToggle}
                className={panelToggle(git.open)}
              >
                <Icon
                  name="gitBranch"
                  size={13}
                  className={git.open ? "text-accent" : "text-faint"}
                />
                <span className={`max-w-[16ch] truncate ${HIDE_MID}`}>
                  {git.branch ?? "Git"}
                </span>
                {git.state !== "none" && (
                  <span className={HIDE_MID}>{git.state}</span>
                )}
                {git.dirty && <DirtyDot />}
              </button>
            )}
            {agent && (
              <button
                type="button"
                onMouseDown={keepFocus}
                aria-label="Agent"
                data-z-agent-menu="status"
                aria-haspopup="menu"
                aria-expanded={agent.open}
                title={`Agent (${agent.hint})`}
                onClick={(e) =>
                  agent.onOpen(e.currentTarget.getBoundingClientRect())
                }
                className={panelToggle(agent.open)}
              >
                <Icon
                  name="agent"
                  size={14}
                  className={agent.open ? "text-accent" : "text-faint"}
                />
                <span className={HIDE_MID}>Agent</span>
              </button>
            )}
          </div>
        </>
      )}
      {zoomAt && pdf && (
        <Menu
          label="Zoom"
          x={zoomAt.left}
          y={zoomAt.top - 4}
          side="above"
          ignoreSelector='[data-menu-anchor="zoom"]'
          onDismiss={closeZoom}
          items={[
            {
              label: "Fit width",
              checked: pdf.fitted,
              onSelect: () => onZoom?.("fit"),
            },
            ...ZOOMS.map((z, i) => ({
              label: `${Math.round(z * 100)}%`,
              separated: i === 0,
              checked:
                !pdf.fitted &&
                Math.round(pdf.zoom * 100) === Math.round(z * 100),
              onSelect: () => onZoom?.(z),
            })),
          ]}
        />
      )}
      {delimiterAt && table && (
        <Menu
          label="Delimiter"
          x={delimiterAt.left}
          y={delimiterAt.top - 4}
          side="above"
          ignoreSelector='[data-menu-anchor="delimiter"]'
          onDismiss={closeDelimiter}
          items={DELIMITERS.map((d) => ({
            label: DELIMITER_NAMES[d],
            checked: d === table.delimiter,
            onSelect: () => table.onDelimiter(d),
          }))}
        />
      )}
      {formatAt && kindLabel === undefined && (
        <Menu
          label="Format"
          x={formatAt.right}
          y={formatAt.top - 4}
          side="above"
          align="end"
          ignoreSelector='[data-menu-anchor="format"]'
          onDismiss={closeFormat}
          items={[
            {
              label: "Beautify",
              hint: beautifyHint,
              onSelect: () => onFormat("beautify"),
            },
            { label: "Minify", onSelect: () => onFormat("minify") },
          ]}
        />
      )}
    </div>
  );
}

/** "512 B", "1.5 KB", "10 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Number(kb.toFixed(1))} KB`;
  return `${Number((kb / 1024).toFixed(1))} MB`;
}

/** "1 row", "52,113 rows". */
function count(n: number, noun: string): string {
  return `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;
}

/** "52,113 rows", or "1,204 of 52,113 rows" under a Filter. */
function rowCount(rows: number, shown: number): string {
  return shown < rows
    ? `${shown.toLocaleString("en-US")} of ${count(rows, "row")}`
    : count(rows, "row");
}

/** The Delimiter menu's order. */
const DELIMITERS = Object.keys(DELIMITER_NAMES) as Delimiter[];

/** A zoom this close to a limit is at it (scales come back inexact). */
const ZOOM_EPSILON = 1e-3;

/** The zoom menu's scales, under Fit width. */
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

/** A small, quiet icon button: a PDF's page and zoom steps. */
function StepButton({
  label,
  icon,
  disabled = false,
  onClick,
}: {
  label: string;
  icon: "chevronLeft" | "chevronRight" | "minus" | "plus";
  disabled?: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      onMouseDown={keepFocus}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-6 shrink-0 items-center justify-center rounded-[5px] text-faint hover:bg-row-hover hover:text-text disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-faint"
    >
      <Icon name={icon} size={14} />
    </button>
  );
}

/** "Page 12 / 340": a click (or the go to page command) turns it into an input. */
function PageField({
  pdf,
  onGoToPage,
  signal,
}: {
  pdf: PdfInfo;
  onGoToPage?(page: number): void;
  signal?: number;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const seen = useRef(signal);
  useEffect(() => {
    if (signal === seen.current) return;
    seen.current = signal;
    setDraft(String(pdf.page));
    setEditing(true);
  }, [signal, pdf.page]);
  if (!editing) {
    return (
      <button
        type="button"
        onMouseDown={keepFocus}
        title="Go to page"
        onClick={() => {
          setDraft(String(pdf.page));
          setEditing(true);
        }}
        className={`${CHIP} tabular-nums`}
      >
        {`Page ${pdf.page} / ${pdf.pages}`}
      </button>
    );
  }
  const commit = () => {
    const n = Math.round(Number(draft));
    setEditing(false);
    if (draft.trim() !== "" && Number.isFinite(n)) {
      onGoToPage?.(Math.min(Math.max(n, 1), pdf.pages));
    }
  };
  return (
    <span className="flex h-6 shrink-0 items-center gap-1.5 px-2">
      Page
      <input
        type="number"
        aria-label="Go to page"
        autoFocus
        min={1}
        max={pdf.pages}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            setEditing(false);
          }
        }}
        className="h-5 w-14 rounded-[4px] border border-hairline-strong bg-transparent px-1 text-text outline-none focus:border-accent"
      />
      {`/ ${pdf.pages}`}
    </span>
  );
}

/** A 16px strong hairline between the bar's groups. */
function Sep() {
  return (
    <span aria-hidden="true" className="h-4 w-px shrink-0 bg-hairline-strong" />
  );
}

/** The faint chevron of a chip that opens a menu or a picker. */
function Chevron() {
  return <Icon name="chevronDown" size={12} className="text-faint" />;
}

/** A File's encoding and line ending chips: each opens its menu above it. */
function FormatChips({
  format,
  openMenu,
  onEncodingMenu,
  onLineEndingMenu,
}: {
  format: FileFormat;
  openMenu: "encoding" | "lineEnding" | null;
  onEncodingMenu(anchor: DOMRect): void;
  onLineEndingMenu(anchor: DOMRect): void;
}) {
  return (
    <>
      <Chip
        anchor="encoding"
        label="Encoding"
        title="Encoding: reopen or convert"
        expanded={openMenu === "encoding"}
        onClick={onEncodingMenu}
      >
        {encodingLabel(format)}
      </Chip>
      <Chip
        anchor="lineEnding"
        label="Line ending"
        title="Line ending: convert"
        expanded={openMenu === "lineEnding"}
        onClick={onLineEndingMenu}
      >
        {lineEndingLabel(format)}
      </Chip>
    </>
  );
}

/**
 * A chip that opens a menu above it, named "`label`: value" for screen
 * readers. In the Tab order; a mouse click leaves focus where it was.
 */
function Chip({
  anchor,
  label,
  expanded,
  onClick,
  title,
  chevron = true,
  children,
}: {
  anchor: string;
  label: string;
  expanded: boolean;
  onClick(rect: DOMRect): void;
  title?: string;
  chevron?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onMouseDown={keepFocus}
      title={title ?? label}
      data-menu-anchor={anchor}
      aria-haspopup="menu"
      aria-expanded={expanded}
      aria-label={
        typeof children === "string" && children !== label
          ? `${label}: ${children}`
          : undefined
      }
      onClick={(e) => onClick(e.currentTarget.getBoundingClientRect())}
      className={CHIP}
    >
      {children}
      {chevron && <Chevron />}
    </button>
  );
}

const MARKDOWN_MODES: { id: MarkdownMode; label: string }[] = [
  { id: "rich", label: "Rich" },
  { id: "markdown", label: "Markdown" },
];

/** The rich editor or the Markdown source, for a Markdown Tab. */
function ModeSwitch({
  mode,
  onChange,
  hint,
}: NonNullable<StatusBarProps["markdownMode"]>) {
  return (
    <Radios
      label="Markdown editor"
      hint={hint}
      value={mode}
      options={MARKDOWN_MODES}
      onChange={onChange}
    />
  );
}

const TABLE_VIEWS: { id: "grid" | "raw"; label: string }[] = [
  { id: "grid", label: "Grid" },
  { id: "raw", label: "Raw text" },
];

/** The grid or the raw text, for a Table Tab. */
function ViewSwitch({
  mode,
  onChange,
  hint,
}: {
  mode: "grid" | "raw";
  onChange(mode: "grid" | "raw"): void;
  hint?: string;
}) {
  return (
    <Radios
      label="Table view"
      hint={hint}
      value={mode}
      options={TABLE_VIEWS}
      onChange={onChange}
    />
  );
}

const PREVIEW_MODES: { id: "edit" | PreviewMode; label: string }[] = [
  { id: "edit", label: "Edit" },
  { id: "split", label: "Split" },
  { id: "only", label: "Preview" },
];

/** Edit, Split or Preview for a Markdown or HTML Tab. */
function PreviewSwitch({
  kind,
  mode,
  onChange,
  hint,
}: NonNullable<StatusBarProps["preview"]>) {
  return (
    <Radios
      label={kind === "html" ? "HTML preview" : "Markdown preview"}
      hint={hint}
      value={mode}
      options={PREVIEW_MODES}
      onChange={onChange}
    />
  );
}
