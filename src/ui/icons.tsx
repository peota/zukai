import {
  IconArrowBackUp,
  IconArrowBarToDown,
  IconArrowBarUp,
  IconArrowDown,
  IconArrowForwardUp,
  IconArrowUp,
  IconBallpen,
  IconBlockquote,
  IconBold,
  IconBraces,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconCode,
  IconDatabase,
  IconDots,
  IconExternalLink,
  IconFile,
  IconFileCode,
  IconFilePlus,
  IconFileSpreadsheet,
  IconFileText,
  IconFold,
  IconFolder,
  IconFolderOpen,
  IconFolderPlus,
  IconGitBranch,
  IconGitCompare,
  IconH1,
  IconH2,
  IconH3,
  IconHighlight,
  IconItalic,
  IconLayoutBottombar,
  IconLayoutSidebar,
  IconLayoutSidebarRight,
  IconLink,
  IconList,
  IconListCheck,
  IconListNumbers,
  IconLoader2,
  IconMinus,
  IconNotebook,
  IconPencil,
  IconPhoto,
  IconPilcrow,
  IconPin,
  IconPlus,
  IconPointer,
  IconRobot,
  IconSearch,
  IconSettings,
  IconSourceCode,
  IconStrikethrough,
  IconTable,
  IconTerminal2,
  IconTrash,
  IconTypography,
  IconX,
  type Icon as TablerIcon,
} from "@tabler/icons-react";
import { CANVAS_EXT, IMAGE_EXTS, PDF_EXT } from "../model/kinds";

/** The app's line icons (Tabler, one stroke weight throughout). */
export type IconName =
  | "agent"
  | "arrowDown"
  | "arrowUp"
  | "check"
  | "folder"
  | "folderOpen"
  | "markdown"
  | "canvas"
  | "image"
  | "pdf"
  | "data"
  | "table"
  | "code"
  | "text"
  | "other"
  | "scratchpad"
  | "link"
  | "pin"
  | "close"
  | "plus"
  | "minus"
  | "shell"
  | "database"
  | "more"
  | "search"
  | "settings"
  | "sidebar"
  // The terminal panel's header.
  | "trash"
  | "panelBottom"
  | "panelRight"
  | "chevronDown"
  | "chevronLeft"
  | "chevronRight"
  // The rich editor's toolbar.
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "bold"
  | "italic"
  | "strike"
  | "inlineCode"
  | "codeBlock"
  | "bulletList"
  | "numberedList"
  | "checklist"
  | "quote"
  | "insertTable"
  | "rule"
  // The Git view.
  | "gitBranch"
  | "gitPull"
  | "gitPush"
  // A diff Tab.
  | "gitCompare"
  | "externalLink"
  | "spinner"
  // A PDF's mark-up bar.
  | "pointer"
  | "highlighter"
  | "pen"
  | "textTool"
  | "undo"
  | "redo";

const DATA_EXTS = [".json", ".jsonc", ".yaml", ".yml", ".xml", ".toml"];
const TABLE_EXTS = [".csv", ".tsv"];
const CODE_EXTS = [
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".sh",
  ".bash",
  ".ps1",
  ".sql",
  ".css",
  ".html",
  ".rs",
  ".go",
  ".java",
  ".cs",
  ".c",
  ".cpp",
  ".h",
  ".rb",
];
const SHELL_EXTS = [".sh", ".bash", ".zsh", ".ps1", ".bat", ".cmd"];
const TEXT_EXTS = [".txt", ".log", ".text"];

/** The icon for a file name, by extension (case-insensitive). */
export function fileIcon(name: string): IconName {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "text";
  const ext = name.slice(dot).toLowerCase();
  if (ext === ".md" || ext === ".markdown") return "markdown";
  if (ext === CANVAS_EXT) return "canvas";
  if (ext === PDF_EXT) return "pdf";
  if (IMAGE_EXTS.includes(ext)) return "image";
  if (TABLE_EXTS.includes(ext)) return "table";
  if (DATA_EXTS.includes(ext)) return "data";
  if (SHELL_EXTS.includes(ext)) return "shell";
  if (ext === ".sql") return "database";
  if (CODE_EXTS.includes(ext)) return "code";
  return TEXT_EXTS.includes(ext) ? "text" : "other";
}

const ICONS: Record<IconName, TablerIcon> = {
  agent: IconRobot,
  arrowDown: IconArrowDown,
  arrowUp: IconArrowUp,
  check: IconCheck,
  folder: IconFolder,
  folderOpen: IconFolderOpen,
  markdown: IconFileText,
  canvas: IconBallpen,
  image: IconPhoto,
  pdf: IconFileText,
  data: IconBraces,
  table: IconFileSpreadsheet,
  code: IconFileCode,
  text: IconFileText,
  other: IconFile,
  scratchpad: IconNotebook,
  link: IconLink,
  pin: IconPin,
  close: IconX,
  plus: IconPlus,
  minus: IconMinus,
  shell: IconTerminal2,
  database: IconDatabase,
  more: IconDots,
  search: IconSearch,
  settings: IconSettings,
  sidebar: IconLayoutSidebar,
  trash: IconTrash,
  panelBottom: IconLayoutBottombar,
  panelRight: IconLayoutSidebarRight,
  chevronDown: IconChevronDown,
  chevronLeft: IconChevronLeft,
  chevronRight: IconChevronRight,
  paragraph: IconPilcrow,
  h1: IconH1,
  h2: IconH2,
  h3: IconH3,
  bold: IconBold,
  italic: IconItalic,
  strike: IconStrikethrough,
  inlineCode: IconCode,
  codeBlock: IconSourceCode,
  bulletList: IconList,
  numberedList: IconListNumbers,
  checklist: IconListCheck,
  quote: IconBlockquote,
  insertTable: IconTable,
  rule: IconMinus,
  gitBranch: IconGitBranch,
  gitPull: IconArrowBarToDown,
  gitPush: IconArrowBarUp,
  gitCompare: IconGitCompare,
  externalLink: IconExternalLink,
  spinner: IconLoader2,
  pointer: IconPointer,
  highlighter: IconHighlight,
  pen: IconPencil,
  textTool: IconTypography,
  undo: IconArrowBackUp,
  redo: IconArrowForwardUp,
};

export function Icon({
  name,
  size = 16,
  strokeWidth = 1.6,
  className = "",
}: {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  const C = ICONS[name];
  return (
    <C
      data-icon={name}
      size={size}
      // Below 16px keep the stroke's on-screen width (Lucide's absoluteStrokeWidth).
      stroke={size < 16 ? (strokeWidth * 24) / size : strokeWidth}
      aria-hidden="true"
      className={"shrink-0 " + className}
    />
  );
}

/** A folder's disclosure arrow; rotates when open. */
export function Chevron({ open }: { open: boolean }) {
  return (
    <IconChevronRight
      size={14}
      stroke={2}
      aria-hidden="true"
      className={
        "shrink-0 transition-transform duration-150 ease-out " +
        (open ? "rotate-90" : "")
      }
    />
  );
}

export function PlusIcon() {
  return <IconPlus size={15} stroke={1.8} aria-hidden="true" />;
}

/** The Library heading's quick actions: New file, New folder, New canvas. */
export function NewFileIcon() {
  return <IconFilePlus size={15} stroke={1.8} aria-hidden="true" />;
}

export function NewFolderIcon() {
  return <IconFolderPlus size={15} stroke={1.8} aria-hidden="true" />;
}

/** A Canvas's pen with a small + at its lower right, like the two above. */
export function NewCanvasIcon() {
  return (
    <span aria-hidden="true" className="relative inline-flex size-[15px]">
      <IconBallpen size={13} stroke={1.8} />
      <IconPlus
        size={9}
        stroke={2.6}
        className="absolute -right-0.5 -bottom-0.5"
      />
    </span>
  );
}

/** The Library heading's Collapse all. */
export function CollapseAllIcon() {
  return <IconFold size={15} stroke={1.8} aria-hidden="true" />;
}

/** ⋯: a heading's menu. */
export function MoreIcon() {
  return <IconDots size={15} stroke={1.8} aria-hidden="true" />;
}

export function SearchIcon({ size = 14 }: { size?: number }) {
  return <IconSearch size={size} stroke={1.8} aria-hidden="true" />;
}

export function CloseIcon({ size = 14 }: { size?: number }) {
  return <IconX size={size} stroke={1.8} aria-hidden="true" />;
}
