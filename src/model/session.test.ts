import { describe, expect, it } from "vitest";
import {
  CLOSED_TTL_MS,
  DEFAULT_FONT_SIZE,
  DEFAULT_SIDEBAR,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  type ScratchFile,
  parseSessionFile,
  purgeExpired,
  restoreWorkspace,
  toSessionFile,
} from "./session";
import { pathKey } from "../files/api";
import { newTabState } from "./workspace";
import { DEFAULT_SETTINGS } from "./settings";
import type { ClosedEntry, FileInfo, TabState, WorkspaceState } from "./types";

const ws: WorkspaceState = {
  tabs: [
    newTabState("a"),
    { ...newTabState("b"), title: "Notes", renamed: true },
  ],
  activeId: "b",
  closed: [{ tab: newTabState("c"), index: 1, closedAt: 1000 }],
};

const fresh = () => "fresh";
const same = (p: string) => p;
const restore = (
  file: Parameters<typeof restoreWorkspace>[0],
  ids: (string | ScratchFile)[],
  freshId: () => string,
  now: number,
  closedFiles: Parameters<typeof restoreWorkspace>[4] = null,
  granted: Parameters<typeof restoreWorkspace>[5] = null,
  keyOf: (p: string) => string = same,
) =>
  restoreWorkspace(
    file,
    ids.map((i) =>
      typeof i === "string" ? { id: i, ext: "txt" as const } : i,
    ),
    freshId,
    now,
    closedFiles,
    granted,
    keyOf,
  );

describe("session file", () => {
  it("round trips", () => {
    expect(parseSessionFile(JSON.stringify(toSessionFile(ws)))).toEqual({
      version: 3,
      ...ws,
      sidebar: DEFAULT_SIDEBAR,
      fontSize: DEFAULT_FONT_SIZE,
      settings: DEFAULT_SETTINGS,
      splits: [],
    });
  });

  it("keeps the settings, and defaults them in older Sessions", () => {
    const settings = {
      theme: "dark" as const,
      lightTheme: "solar-light" as const,
      darkTheme: "midnight" as const,
      accent: "green" as const,
      uiFontSize: 16,
      wrapNewTabs: true,
      lineNumbers: false,
      autosaveFiles: true,
      gitSync: false,
      revealActiveFile: false,
      previewSplit: 0.3,
      markdownDefault: "markdown" as const,
      terminalPosition: "bottom" as const,
      terminalHeight: 280,
      terminalWidth: 480,
      gitWidth: 380,
      diffLayout: "split" as const,
      uiScale: 1.1,
    };
    const json = JSON.stringify(
      toSessionFile(ws, DEFAULT_SIDEBAR, 13, settings),
    );
    expect(parseSessionFile(json)!.settings).toEqual(settings);
    const { settings: _gone, ...old } = toSessionFile(ws);
    void _gone;
    expect(parseSessionFile(JSON.stringify(old))!.settings).toEqual(
      DEFAULT_SETTINGS,
    );
  });

  it("keeps the editor font size, clamped and whole", () => {
    const at = (fontSize: unknown) =>
      parseSessionFile(JSON.stringify({ ...toSessionFile(ws), fontSize }))!
        .fontSize;
    expect(at(18)).toBe(18);
    expect(at(17.6)).toBe(18);
    expect(at(2)).toBe(MIN_FONT_SIZE);
    expect(at(500)).toBe(MAX_FONT_SIZE);
    expect(at("big")).toBe(DEFAULT_FONT_SIZE);
    expect(at(undefined)).toBe(DEFAULT_FONT_SIZE);
    expect(
      parseSessionFile(JSON.stringify(toSessionFile(ws, DEFAULT_SIDEBAR, 21)))!
        .fontSize,
    ).toBe(21);
  });

  it("keeps a Tab's pin, and forgets a malformed one without the Tab", () => {
    const tabs = [
      { ...newTabState("a"), pinned: true },
      { ...newTabState("b"), pinned: "yes" },
    ];
    const r = parseSessionFile(
      JSON.stringify({ ...toSessionFile(ws), tabs, activeId: "a" }),
    )!;
    expect(r.tabs.map((t) => [t.id, t.pinned])).toEqual([
      ["a", true],
      ["b", undefined],
    ]);
  });

  it("keeps a Tab's preview mode, and forgets a malformed one", () => {
    const tabs = [
      { ...newTabState("a"), preview: "split" },
      { ...newTabState("b"), preview: "only" },
      { ...newTabState("c"), preview: "sideways" },
    ];
    const r = parseSessionFile(
      JSON.stringify({ ...toSessionFile(ws), tabs, activeId: "a" }),
    )!;
    expect(r.tabs.map((t) => t.preview)).toEqual(["split", "only", undefined]);
  });

  it("keeps a Tab's hidden ranges, and forgets malformed ones", () => {
    const tabs = [
      { ...newTabState("a"), hidden: [[2, 9]] },
      { ...newTabState("b"), hidden: [[5, 3]] },
      { ...newTabState("c"), hidden: "all" },
    ];
    const r = parseSessionFile(
      JSON.stringify({ ...toSessionFile(ws), tabs, activeId: "a" }),
    )!;
    expect(r.tabs.map((t) => t.hidden)).toEqual([
      [[2, 9]],
      undefined,
      undefined,
    ]);
  });

  it("keeps a Tab's markdown mode, and forgets a malformed one", () => {
    const tabs = [
      { ...newTabState("a"), markdownMode: "rich" },
      { ...newTabState("b"), markdownMode: "markdown" },
      { ...newTabState("c"), markdownMode: "html" },
    ];
    const r = parseSessionFile(
      JSON.stringify({ ...toSessionFile(ws), tabs, activeId: "a" }),
    )!;
    expect(r.tabs.map((t) => t.markdownMode)).toEqual([
      "rich",
      "markdown",
      undefined,
    ]);
  });

  it("returns null for bad input", () => {
    expect(parseSessionFile(null)).toBeNull();
    expect(parseSessionFile("{")).toBeNull();
    expect(parseSessionFile('{"version":2}')).toBeNull();
    const noId: Partial<TabState> = newTabState("x");
    delete noId.id;
    // A malformed tab is dropped alone.
    expect(
      parseSessionFile(
        JSON.stringify({ version: 2, tabs: [noId], activeId: "x", closed: [] }),
      )?.tabs,
    ).toEqual([]);
  });
});

describe("diff tabs in the session", () => {
  const diff: TabState = {
    ...newTabState("d", "diff"),
    title: "a.md",
    diff: { folder: "C:/L", path: "a.md", status: "modified" },
  };

  it("toSessionFile drops diff tabs", () => {
    const s: WorkspaceState = {
      tabs: [newTabState("a"), diff, newTabState("b")],
      activeId: "d",
      closed: [],
      splits: [{ a: "a", b: "d", orientation: "row", ratio: 0.5, focus: "b" }],
    };
    const f = toSessionFile(s);
    expect(f.tabs.map((t) => t.id)).toEqual(["a", "b"]);
    expect(f.activeId).toBe("a");
    expect(f.splits).toEqual([]);
    // An active Tab that isn't a diff stays active.
    expect(toSessionFile({ ...s, activeId: "b" }).activeId).toBe("b");
  });

  it("parseSessionFile rejects diff entries", () => {
    const r = parseSessionFile(
      JSON.stringify({
        ...toSessionFile(ws),
        tabs: [newTabState("a"), diff],
        closed: [{ tab: diff, index: 0, closedAt: 1 }],
        activeId: "a",
      }),
    )!;
    expect(r.tabs.map((t) => t.id)).toEqual(["a"]);
    expect(r.closed).toEqual([]);
  });
});

describe("purgeExpired", () => {
  const entry = (closedAt: number): ClosedEntry => ({
    tab: newTabState("z"),
    index: 0,
    closedAt,
  });
  it("never expires a pinned Scratchpad", () => {
    const now = 10 * CLOSED_TTL_MS;
    const pin = { ...entry(0), tab: { ...newTabState("p"), pinned: true } };
    expect(purgeExpired([pin], now).kept).toEqual([pin]);
  });

  it("keeps a clean closed File forever but expires an unsaved one", () => {
    const now = 10 * CLOSED_TTL_MS;
    const old = now - 31 * 24 * 60 * 60 * 1000;
    const clean = {
      ...entry(old),
      tab: { ...newTabState("c"), file: fileInfo("/c.txt") },
    };
    const unsaved = {
      ...entry(old),
      tab: {
        ...newTabState("u"),
        file: { ...fileInfo("/u.txt"), unsaved: true as const },
      },
    };
    expect(purgeExpired([clean, unsaved], now)).toEqual({
      kept: [clean],
      expired: [unsaved],
    });
  });

  it("keeps exactly 30 days, expires 30 days + 1 ms", () => {
    const now = 10 * CLOSED_TTL_MS;
    const keep = entry(now - CLOSED_TTL_MS);
    const drop = entry(now - CLOSED_TTL_MS - 1);
    expect(purgeExpired([keep, drop], now)).toEqual({
      kept: [keep],
      expired: [drop],
    });
  });
});

describe("restoreWorkspace", () => {
  it("opens all scratchpads sorted when the session is unreadable", () => {
    const { state } = restore(
      parseSessionFile("{corrupt"),
      ["b", "a"],
      fresh,
      0,
    );
    expect(state.tabs.map((t) => t.id)).toEqual(["a", "b"]);
    expect(state.activeId).toBe("a");
  });

  it("appends orphans at the end", () => {
    const { state } = restore(toSessionFile(ws), ["o", "a", "b"], fresh, 0);
    expect(state.tabs.map((t) => t.id)).toEqual(["a", "b", "o"]);
    expect(state.activeId).toBe("b");
  });

  it("repairs a missing activeId", () => {
    const file = { ...toSessionFile(ws), activeId: "gone" };
    const { state } = restore(file, ["a", "b"], fresh, 0);
    expect(state.activeId).toBe("a");
  });

  it("purges expired closed entries", () => {
    const now = 1000 + CLOSED_TTL_MS + 1;
    const { state, expired } = restore(
      toSessionFile(ws),
      ["a", "b"],
      fresh,
      now,
    );
    expect(state.closed).toEqual([]);
    expect(expired).toHaveLength(1);
  });

  it("yields one fresh tab when empty", () => {
    const { state } = restore(null, [], fresh, 0);
    expect(state.tabs).toEqual([
      { ...newTabState("fresh"), title: "Scratchpad 1" },
    ]);
    expect(state.activeId).toBe("fresh");
  });
  it("dedupes tabs by id keeping the first", () => {
    const file = {
      ...toSessionFile(ws),
      tabs: [ws.tabs[0], { ...ws.tabs[0], title: "dup" }, ws.tabs[1]],
    };
    const { state } = restore(file, [], fresh, 0);
    expect(state.tabs).toEqual([ws.tabs[0], ws.tabs[1]]);
  });

  it("dedupes open File Tabs by path key, keeping the first", () => {
    const fileOf = (path: string): FileInfo => ({
      path,
      format: { encoding: "utf-8", bom: false, lineEnding: "lf", mixed: false },
      fingerprint: null,
      held: null,
    });
    const f1 = { ...newTabState("f1"), file: fileOf("C:\\d\\A.txt") };
    const f2 = { ...newTabState("f2"), file: fileOf("c:\\d\\a.txt") };
    const f3 = { ...newTabState("f3"), file: fileOf("C:\\d\\B.txt") };
    const file = { ...toSessionFile(ws), tabs: [f1, f2, f3], activeId: "f2" };
    const { state } = restore(file, [], fresh, 0, null, null, (p) =>
      pathKey(p, "windows"),
    );
    expect(state.tabs.map((t) => t.id)).toEqual(["f1", "f3"]);
    expect(state.activeId).toBe("f1");
  });

  it("drops closed entries that are open tabs and dedupes closed", () => {
    const e = (id: string, closedAt: number): ClosedEntry => ({
      tab: newTabState(id),
      index: 0,
      closedAt,
    });
    const file = {
      ...toSessionFile(ws),
      closed: [e("a", 5), e("c", 4), e("c", 3)],
    };
    const { state } = restore(file, [], fresh, 10);
    expect(state.closed).toEqual([e("c", 4)]);
  });

  it("handles a session file with no tabs", () => {
    const file = {
      version: 3 as const,
      tabs: [],
      activeId: "",
      closed: [],
      sidebar: DEFAULT_SIDEBAR,
      fontSize: DEFAULT_FONT_SIZE,
      settings: DEFAULT_SETTINGS,
      splits: [],
    };
    const withOrphans = restore(file, ["q"], fresh, 0).state;
    expect(withOrphans.tabs.map((t) => t.id)).toEqual(["q"]);
    expect(withOrphans.activeId).toBe("q");
    const empty = restore(file, [], fresh, 0).state;
    expect(empty.tabs.map((t) => t.id)).toEqual(["fresh"]);
    expect(empty.activeId).toBe("fresh");
  });
});

describe("restoreWorkspace with the closed/ folder", () => {
  const day = 24 * 60 * 60 * 1000;
  const now = 3 * day;

  it("turns unreferenced closed files into Recently Closed entries", () => {
    const { state } = restore(toSessionFile(ws), ["a", "b"], fresh, now, [
      { id: "c", ext: "txt", modifiedMs: 1000 },
      { id: "lost", ext: "txt", modifiedMs: now - day },
    ]);
    // Recovered entries are stamped `now` and reopen at the end of the tab bar.
    expect(state.closed.map((e) => e.tab.id)).toEqual(["lost", "c"]);
    expect(state.closed[0]).toEqual({
      tab: newTabState("lost"),
      index: 2,
      closedAt: now,
    });
  });

  it("recoveredClosedFilesAreNotPurgedOnRecovery", () => {
    const { state, expired } = restore(null, ["a"], fresh, now, [
      { id: "old", ext: "txt", modifiedMs: now - 40 * day },
    ]);
    expect(state.closed).toHaveLength(1);
    expect(state.closed[0].closedAt).toBe(now);
    expect(expired).toEqual([]);
  });

  it("recovers every closed file when session.json is unreadable", () => {
    const { state } = restore(parseSessionFile("{corrupt"), ["a"], fresh, now, [
      { id: "x", ext: "txt", modifiedMs: now - 2 },
      { id: "y", ext: "txt", modifiedMs: now - 1 },
    ]);
    expect(state.tabs.map((t) => t.id)).toEqual(["a"]);
    expect(state.closed.map((e) => e.tab.id)).toEqual(["x", "y"]);
  });

  it("drops closed entries whose file is gone, so Reopen is never stuck", () => {
    const file = {
      ...toSessionFile(ws),
      closed: [
        { tab: newTabState("c"), index: 1, closedAt: now - 2 },
        { tab: newTabState("d"), index: 0, closedAt: now - 1 },
      ],
    };
    const { state } = restore(file, ["a", "b"], fresh, now, [
      { id: "c", ext: "txt", modifiedMs: 1 },
    ]);
    expect(state.closed.map((e) => e.tab.id)).toEqual(["c"]);
    // Without a listing of closed/, the Session's list is trusted as is.
    const trusted = restore(file, ["a", "b"], fresh, now).state;
    expect(trusted.closed.map((e) => e.tab.id)).toEqual(["d", "c"]);
  });

  it("never lists an open Tab as closed", () => {
    const { state } = restore(toSessionFile(ws), ["a", "b"], fresh, now, [
      { id: "a", ext: "txt", modifiedMs: 5 },
      { id: "c", ext: "txt", modifiedMs: 5 },
    ]);
    expect(state.closed.map((e) => e.tab.id)).toEqual(["c"]);
  });
});

const fileInfo = (path: string, held: FileInfo["held"] = null): FileInfo => ({
  path,
  format: { encoding: "utf-8", bom: false, lineEnding: "lf", mixed: false },
  fingerprint: { mtimeMs: 1, size: 2, hash: "h" },
  held,
});
const fileTab = (id: string, path: string, held: FileInfo["held"] = null) => ({
  ...newTabState(id),
  file: fileInfo(path, held),
});

describe("session v3", () => {
  it("v1SessionMigratesToV3AllScratchpads", () => {
    const v1 = JSON.stringify({ ...toSessionFile(ws), version: 1 });
    const parsed = parseSessionFile(v1);
    expect(parsed).toEqual({
      version: 3,
      ...ws,
      sidebar: DEFAULT_SIDEBAR,
      fontSize: DEFAULT_FONT_SIZE,
      settings: DEFAULT_SETTINGS,
      splits: [],
    });
    expect(parsed?.tabs.every((t) => t.file === undefined)).toBe(true);
  });

  it("v3RoundTrip", () => {
    const w: WorkspaceState = {
      tabs: [fileTab("f", "/a.txt"), newTabState("a")],
      activeId: "f",
      closed: [
        { tab: fileTab("g", "/b.txt", "missing"), index: 0, closedAt: 5 },
      ],
    };
    expect(parseSessionFile(JSON.stringify(toSessionFile(w)))).toEqual({
      version: 3,
      ...w,
      sidebar: DEFAULT_SIDEBAR,
      fontSize: DEFAULT_FONT_SIZE,
      settings: DEFAULT_SETTINGS,
      splits: [],
    });
  });

  it("badFileFieldDropsOnlyThatEntry", () => {
    const parse = (file: unknown) =>
      parseSessionFile(
        JSON.stringify({
          version: 3,
          tabs: [
            { ...newTabState("f"), file },
            { ...newTabState("a"), title: "Keep", renamed: true },
          ],
          activeId: "a",
          closed: [],
        }),
      );
    expect(parse(fileInfo("p"))?.tabs).toHaveLength(2);
    const bads: unknown[] = [
      null,
      "p",
      { ...fileInfo("p"), path: 3 },
      { ...fileInfo("p"), held: "nope" },
      { ...fileInfo("p"), fingerprint: { size: 1 } },
      { ...fileInfo("p"), format: { encoding: "utf-8" } },
      {
        ...fileInfo("p"),
        format: { ...fileInfo("p").format, lineEnding: "cr" },
      },
    ];
    for (const bad of bads) {
      const r = parse(bad);
      expect(r?.tabs.map((t) => t.id)).toEqual(["a"]);
      expect(r?.tabs[0].title).toBe("Keep");
      expect(r?.activeId).toBe("a");
    }
  });

  it("round-trips an unsaved File with a diskFormat", () => {
    const f: FileInfo = {
      ...fileInfo("/a.txt"),
      unsaved: true,
      diskFormat: {
        encoding: "utf-16le",
        bom: true,
        lineEnding: "crlf",
        mixed: false,
      },
    };
    const w: WorkspaceState = {
      tabs: [{ ...newTabState("f"), file: f }],
      activeId: "f",
      closed: [],
    };
    expect(parseSessionFile(JSON.stringify(toSessionFile(w)))?.tabs).toEqual(
      w.tabs,
    );
  });

  it("rejects a malformed unsaved or diskFormat", () => {
    const parse = (file: unknown) =>
      parseSessionFile(
        JSON.stringify({
          version: 3,
          tabs: [
            { ...newTabState("f"), file },
            { ...newTabState("a"), title: "Keep", renamed: true },
          ],
          activeId: "a",
          closed: [],
        }),
      );
    for (const bad of [
      { ...fileInfo("p"), unsaved: "yes" },
      { ...fileInfo("p"), unsaved: false },
      {
        ...fileInfo("p"),
        diskFormat: { bom: false, lineEnding: "lf", mixed: false },
      },
    ]) {
      expect(parse(bad)?.tabs.map((t) => t.id)).toEqual(["a"]);
    }
  });

  it("badClosedEntryDropsOnlyThatEntry", () => {
    const good = { tab: newTabState("c"), index: 0, closedAt: 1 };
    const r = parseSessionFile(
      JSON.stringify({
        version: 3,
        tabs: [newTabState("a")],
        activeId: "a",
        closed: [
          { tab: { ...newTabState("x"), file: 5 }, index: 0, closedAt: 2 },
          good,
        ],
      }),
    );
    expect(r?.tabs).toHaveLength(1);
    expect(r?.closed).toEqual([good]);
  });

  it("top-level shape errors still return null", () => {
    const base = { version: 2, tabs: [], activeId: "", closed: [] };
    expect(parseSessionFile(JSON.stringify([]))).toBeNull();
    expect(parseSessionFile(JSON.stringify({ ...base, tabs: {} }))).toBeNull();
    expect(
      parseSessionFile(JSON.stringify({ ...base, closed: "x" })),
    ).toBeNull();
    expect(
      parseSessionFile(JSON.stringify({ ...base, version: 4 })),
    ).toBeNull();
  });
});

describe("pdf Kind", () => {
  const parse = (tab: unknown) =>
    parseSessionFile(
      JSON.stringify({
        version: 3,
        tabs: [tab],
        activeId: "p",
        closed: [],
      }),
    );

  it("a text Tab on a .pdf path becomes a pdf Tab, minus text-only fields", () => {
    const r = parse({
      ...fileTab("p", "/a/b.PDF"),
      kind: "text",
      markdownMode: "rich",
      hidden: [[1, 2]],
      preview: "split",
    });
    expect(r?.tabs[0].kind).toBe("pdf");
    expect(r?.tabs[0].markdownMode).toBeUndefined();
    expect(r?.tabs[0].hidden).toBeUndefined();
    expect(r?.tabs[0].preview).toBeUndefined();
  });

  it("a pdf Tab round-trips", () => {
    const tab = { ...fileTab("p", "/a/b.pdf"), kind: "pdf" as const };
    expect(parse(tab)?.tabs).toEqual([tab]);
  });
});

describe("table Kind", () => {
  const parse = (tab: unknown) =>
    parseSessionFile(
      JSON.stringify({ version: 3, tabs: [tab], activeId: "p", closed: [] }),
    );

  it("a text Tab on a .csv path becomes a table Tab, minus Markdown fields", () => {
    const r = parse({
      ...fileTab("p", "C:/d/x.csv"),
      kind: "text",
      markdownMode: "rich",
      preview: "split",
    });
    expect(r?.tabs[0].kind).toBe("table");
    expect(r?.tabs[0].markdownMode).toBeUndefined();
    expect(r?.tabs[0].preview).toBeUndefined();
  });

  it("a table Tab round-trips its view fields", () => {
    const tab = {
      ...fileTab("p", "/a/b.csv"),
      kind: "table" as const,
      tableView: "raw" as const,
      delimiter: ";" as const,
      header: false,
      sort: { col: 2, dir: "desc" as const },
      filter: "abc",
      colWidths: [80, 120.5],
    };
    expect(parse(tab)?.tabs).toEqual([tab]);
  });

  it("each Delimiter round-trips, tab included", () => {
    for (const delimiter of [",", ";", "\t", "|"] as const) {
      const tab = { ...fileTab("p", "/a/b.csv"), kind: "table" as const };
      expect(parse({ ...tab, delimiter })?.tabs[0].delimiter).toBe(delimiter);
    }
  });

  it("drops each malformed table field alone", () => {
    const r = parse({
      ...fileTab("p", "/a/b.csv"),
      kind: "table",
      delimiter: "x",
      sort: { col: -1, dir: "asc" },
      colWidths: ["a"],
      tableView: "pie",
      header: false,
      filter: "keep",
    });
    const t = r?.tabs[0];
    expect(t?.kind).toBe("table");
    expect(t?.delimiter).toBeUndefined();
    expect(t?.sort).toBeUndefined();
    expect(t?.colWidths).toBeUndefined();
    expect(t?.tableView).toBeUndefined();
    expect(t?.header).toBe(false);
    expect(t?.filter).toBe("keep");
  });

  it("drops bad header, filter and widths", () => {
    const t = parse({
      ...fileTab("p", "/a/b.csv"),
      kind: "table",
      header: "yes",
      filter: 3,
      colWidths: [10, 0],
      sort: { col: 1.5, dir: "asc" },
    })?.tabs[0];
    expect(t?.header).toBeUndefined();
    expect(t?.filter).toBeUndefined();
    expect(t?.colWidths).toBeUndefined();
    expect(t?.sort).toBeUndefined();
  });
});

describe("session v3 migration and sidebar", () => {
  /** A Tab as v2 wrote it: no `kind`. */
  const v2Tab = (id: string, path?: string): Record<string, unknown> => {
    const t: Record<string, unknown> = {
      ...(path ? fileTab(id, path) : newTabState(id)),
    };
    delete t.kind;
    return t;
  };

  it("v2SessionMigratesToV3WithKinds", () => {
    const r = parseSessionFile(
      JSON.stringify({
        version: 2,
        tabs: [
          v2Tab("c", "C:/x/flow.excalidraw"),
          v2Tab("i", "C:/x/a.png"),
          v2Tab("f", "C:/x/a.md"),
          v2Tab("s"),
        ],
        activeId: "c",
        closed: [
          { tab: v2Tab("z", "C:/x/Z.EXCALIDRAW"), index: 0, closedAt: 1 },
        ],
      }),
    );
    expect(r?.version).toBe(3);
    expect(r?.tabs.map((t) => t.kind)).toEqual([
      "canvas",
      "image",
      "text",
      "text",
    ]);
    expect(r?.closed[0].tab.kind).toBe("canvas");
    expect(r?.sidebar).toEqual({
      open: false,
      width: 260,
      expanded: [],
      recent: [],
    });
  });

  it("v3RoundTripKeepsSidebarAndKinds", () => {
    const sidebar = {
      open: true,
      width: 300,
      expanded: ["a", "b/c"],
      recent: ["k"],
    };
    const w: WorkspaceState = {
      tabs: [newTabState("k", "canvas"), newTabState("a")],
      activeId: "k",
      closed: [],
    };
    expect(parseSessionFile(JSON.stringify(toSessionFile(w, sidebar)))).toEqual(
      {
        version: 3,
        ...w,
        sidebar,
        fontSize: DEFAULT_FONT_SIZE,
        settings: DEFAULT_SETTINGS,
        splits: [],
      },
    );
  });

  it("v3DropsATabWithAnUnknownKindAlone", () => {
    const r = parseSessionFile(
      JSON.stringify({
        ...toSessionFile(ws),
        tabs: [{ ...newTabState("x"), kind: "video" }, newTabState("a")],
      }),
    );
    expect(r?.tabs.map((t) => t.id)).toEqual(["a"]);
  });

  it("v3BadSidebarFallsBackToDefaults", () => {
    const r = parseSessionFile(
      JSON.stringify({ ...toSessionFile(ws), sidebar: { open: "yes" } }),
    );
    expect(r?.sidebar).toEqual(DEFAULT_SIDEBAR);
  });

  it("anOldSidebarViewIsIgnored", () => {
    const r = parseSessionFile(
      JSON.stringify({
        ...toSessionFile(ws),
        sidebar: { open: true, width: 260, expanded: [], view: "git" },
      }),
    );
    expect(r?.sidebar).toEqual({
      open: true,
      width: 260,
      expanded: [],
      recent: [],
    });
  });

  it("sidebarWidthClampedOnRead", () => {
    const read = (width: number) =>
      parseSessionFile(
        JSON.stringify({
          ...toSessionFile(ws),
          sidebar: { open: true, width, expanded: [] },
        }),
      )?.sidebar.width;
    expect(read(20)).toBe(180);
    expect(read(9000)).toBe(480);
    expect(read(300.4)).toBe(300);
  });

  it("defaultSidebarIsNeverShared", () => {
    const a = parseSessionFile(JSON.stringify(toSessionFile(ws)))!.sidebar;
    const b = toSessionFile(ws).sidebar;
    a.expanded.push("x");
    expect(b.expanded).toEqual([]);
    expect(DEFAULT_SIDEBAR.expanded).toEqual([]);
    expect(Object.isFrozen(DEFAULT_SIDEBAR)).toBe(true);
  });

  it("v3KeepsACanvasViewportAndDropsABadOneAlone", () => {
    const viewport = { scrollX: -12.5, scrollY: 40, zoom: 1.25 };
    const w: WorkspaceState = {
      tabs: [{ ...newTabState("k", "canvas"), viewport }],
      activeId: "k",
      closed: [],
    };
    const r = parseSessionFile(JSON.stringify(toSessionFile(w)));
    expect(r?.tabs[0].viewport).toEqual(viewport);
    const bad = parseSessionFile(
      JSON.stringify({
        ...toSessionFile(w),
        tabs: [{ ...w.tabs[0], viewport: { scrollX: "1", zoom: 2 } }],
      }),
    );
    expect(bad?.tabs.map((t) => t.id)).toEqual(["k"]);
    expect(bad?.tabs[0]).not.toHaveProperty("viewport");
  });

  it("recoversAnOrphanCanvasScratchpadAsACanvasTab", () => {
    const { state } = restore(
      null,
      [{ id: "c1", ext: "excalidraw" }],
      fresh,
      0,
      [{ id: "c2", ext: "excalidraw", modifiedMs: 1 }],
    );
    expect(state.tabs.map((t) => [t.id, t.kind])).toEqual([["c1", "canvas"]]);
    expect(state.closed.map((e) => [e.tab.id, e.tab.kind])).toEqual([
      ["c2", "canvas"],
    ]);
  });
});

describe("purgeExpired with Files", () => {
  const old = 10 * CLOSED_TTL_MS;
  const entry = (tab: TabState): ClosedEntry => ({
    tab,
    index: 0,
    closedAt: 0,
  });

  it("closedFileNeverExpires", () => {
    const e = entry(fileTab("f", "p"));
    expect(purgeExpired([e], old)).toEqual({ kept: [e], expired: [] });
  });

  it("closedHeldFileExpiresAfter30Days", () => {
    const e = entry(fileTab("f", "p", "conflict"));
    expect(purgeExpired([e], old)).toEqual({ kept: [], expired: [e] });
    expect(purgeExpired([e], CLOSED_TTL_MS).kept).toEqual([e]);
  });
});

describe("restoreWorkspace with grantedPaths", () => {
  it("drops File Tabs and closed Files whose path is not granted", () => {
    const file = {
      version: 3 as const,
      sidebar: DEFAULT_SIDEBAR,
      fontSize: DEFAULT_FONT_SIZE,
      settings: DEFAULT_SETTINGS,
      splits: [],
      tabs: [fileTab("f1", "ok"), fileTab("f2", "bad"), newTabState("a")],
      activeId: "f2",
      closed: [
        { tab: fileTab("f3", "bad"), index: 0, closedAt: 2 },
        { tab: fileTab("f4", "ok2"), index: 0, closedAt: 1 },
      ],
    };
    const { state } = restore(
      file,
      [],
      fresh,
      10,
      null,
      new Set(["ok", "ok2"]),
    );
    expect(state.tabs.map((t) => t.id)).toEqual(["f1", "a"]);
    expect(state.activeId).toBe("f1");
    expect(state.closed.map((e) => e.tab.id)).toEqual(["f4"]);
    // null means do not filter.
    expect(restore(file, [], fresh, 10).state.tabs).toHaveLength(3);
  });
});

describe("restoreWorkspace closed File dedupe", () => {
  it("keeps the newest closed entry per path key", () => {
    const file = {
      version: 3 as const,
      sidebar: DEFAULT_SIDEBAR,
      fontSize: DEFAULT_FONT_SIZE,
      settings: DEFAULT_SETTINGS,
      splits: [],
      tabs: [newTabState("a")],
      activeId: "a",
      closed: [
        { tab: fileTab("old", "/P.txt"), index: 0, closedAt: 1 },
        { tab: fileTab("new", "/p.txt"), index: 0, closedAt: 5 },
        { tab: fileTab("other", "/q.txt"), index: 0, closedAt: 3 },
      ],
    };
    const lower = (p: string) => p.toLowerCase();
    const r = restore(file, [], fresh, 10, null, null, lower);
    const real = restore(file, [], fresh, 10, null, null, (p) =>
      pathKey(p, "windows"),
    );
    expect(real.state.closed.map((e) => e.tab.id)).toEqual(["new", "other"]);
    expect(r.state.closed.map((e) => e.tab.id)).toEqual(["new", "other"]);
    const exact = restore(file, [], fresh, 10);
    expect(exact.state.closed).toHaveLength(3);
  });
});

describe("restoreWorkspace closed Files and the closed/ folder", () => {
  it("keeps closed File entries, whose text never lives in closed/", () => {
    const file = toSessionFile({
      tabs: [newTabState("a")],
      activeId: "a",
      closed: [
        { tab: fileTab("f", "/p.txt"), index: 0, closedAt: 10 },
        { tab: newTabState("s"), index: 0, closedAt: 9 },
      ],
    });
    const { state } = restore(file, ["a"], fresh, 20, []);
    expect(state.closed.map((e) => e.tab.id)).toEqual(["f"]);
  });
});

describe("Splits in the Session", () => {
  const sp = {
    a: "a",
    b: "b",
    orientation: "column" as const,
    ratio: 0.3,
    focus: "b" as const,
  };
  const w: WorkspaceState = {
    tabs: [newTabState("a"), newTabState("b"), newTabState("x")],
    activeId: "b",
    closed: [],
    splits: [sp],
  };

  it("keepsSplitsAndDropsBrokenOnes", () => {
    const file = toSessionFile(w);
    expect(file.splits).toEqual([sp]);
    expect(parseSessionFile(JSON.stringify(file))!.splits).toEqual([sp]);
    const bad = {
      ...file,
      splits: [
        sp,
        { ...sp, a: 1 },
        { ...sp, orientation: "diagonal" },
        { ...sp, ratio: "half" },
        { ...sp, a: "x", b: "y", ratio: 0.99 },
        "nope",
      ],
    };
    const parsed = parseSessionFile(JSON.stringify(bad))!;
    expect(parsed.splits).toEqual([sp, { ...sp, a: "x", b: "y", ratio: 0.8 }]);
    const { splits: _gone, ...old } = file;
    void _gone;
    expect(parseSessionFile(JSON.stringify(old))!.splits).toEqual([]);
    expect(toSessionFile({ ...w, splits: undefined }).splits).toEqual([]);
  });

  it("restoreNormalizesSplits", () => {
    const file = {
      ...toSessionFile(w),
      tabs: [w.tabs[0], w.tabs[2], w.tabs[1]],
      splits: [sp, { ...sp, a: "a", b: "gone" }],
    };
    const { state } = restore(file, [], fresh, 0);
    expect(state.tabs.map((t) => t.id)).toEqual(["a", "b", "x"]);
    expect(state.splits).toEqual([sp]);
    expect(restore(null, [], fresh, 0).state.splits).toEqual([]);
  });
});
