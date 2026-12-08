import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type Settings } from "../model/settings";
import { SettingsDialog, type SettingsDialogProps } from "./SettingsDialog";
import type { Updater } from "../app/useUpdater";
import { FEEDBACK_URL, ISSUES_URL, REPO_URL } from "../app/links";

function openSection(name: string) {
  fireEvent.click(screen.getByRole("tab", { name }));
}

function setup(over: Partial<SettingsDialogProps> = {}) {
  const props: SettingsDialogProps = {
    settings: { ...DEFAULT_SETTINGS } as Settings,
    fontSize: 13,
    platform: "windows",
    onSettings: vi.fn(),
    onFontSize: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
  const r = render(<SettingsDialog {...props} />);
  return { ...r, props };
}

describe("SettingsDialog", () => {
  it("shows the current settings, section by section", () => {
    setup({
      settings: {
        theme: "dark",
        lightTheme: "paper",
        darkTheme: "graphite",
        accent: "blue",
        uiFontSize: 14,
        uiScale: 1.25,
        wrapNewTabs: true,
        lineNumbers: false,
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
      },
      fontSize: 18,
    });
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByRole("radio", { name: "Dark" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("radio", { name: "System" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(
      screen.getByRole("spinbutton", { name: "Editor font size" }),
    ).toHaveValue(18);
    openSection("Editor");
    expect(
      screen.getByRole("checkbox", { name: "Word wrap in new tabs" }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Line numbers" }),
    ).not.toBeChecked();
    openSection("Files");
    const autosave = screen.getByRole("checkbox", {
      name: "Save files automatically",
    });
    expect(autosave).not.toBeChecked();
    expect(autosave).toHaveAccessibleDescription(
      "Scratchpads always save themselves. When off, a file changes on disk only when you save it.",
    );
  });

  it("chooses how Markdown notes open", () => {
    const { props } = setup();
    openSection("Editor");
    expect(
      screen.getByRole("radiogroup", { name: "Open Markdown notes in" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Rich editor" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByRole("radio", { name: "Markdown" }));
    expect(props.onSettings).toHaveBeenCalledWith({
      markdownDefault: "markdown",
    });
  });

  it("changes apply right away", () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(props.onSettings).toHaveBeenCalledWith({ theme: "light" });
    openSection("Editor");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Word wrap in new tabs" }),
    );
    expect(props.onSettings).toHaveBeenCalledWith({ wrapNewTabs: true });
    fireEvent.click(screen.getByRole("checkbox", { name: "Line numbers" }));
    expect(props.onSettings).toHaveBeenCalledWith({ lineNumbers: false });
    openSection("Files");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Save files automatically" }),
    );
    expect(props.onSettings).toHaveBeenCalledWith({ autosaveFiles: true });
  });

  it("the font size steps, takes a typed number, and resets", () => {
    const { props, rerender } = setup({ fontSize: 15 });
    fireEvent.click(
      screen.getByRole("button", { name: "Editor font size larger" }),
    );
    expect(props.onFontSize).toHaveBeenLastCalledWith(16);
    fireEvent.click(
      screen.getByRole("button", { name: "Editor font size smaller" }),
    );
    expect(props.onFontSize).toHaveBeenLastCalledWith(14);
    const input = screen.getByRole("spinbutton", { name: "Editor font size" });
    fireEvent.change(input, { target: { value: "21" } });
    expect(props.onFontSize).toHaveBeenLastCalledWith(21);
    // A half-typed value isn't applied.
    vi.mocked(props.onFontSize).mockClear();
    fireEvent.change(input, { target: { value: "" } });
    expect(props.onFontSize).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Reset editor font size" }),
    );
    expect(props.onFontSize).toHaveBeenLastCalledWith(14);
    rerender(<SettingsDialog {...props} fontSize={14} />);
    expect(
      screen.getByRole("button", { name: "Reset editor font size" }),
    ).toBeDisabled();
  });

  it("the interface font size steps and resets through Settings", () => {
    const { props, rerender } = setup();
    const input = screen.getByRole("spinbutton", {
      name: "Interface font size",
    });
    expect(input).toHaveValue(14);
    fireEvent.click(
      screen.getByRole("button", { name: "Interface font size larger" }),
    );
    expect(props.onSettings).toHaveBeenLastCalledWith({ uiFontSize: 15 });
    fireEvent.change(input, { target: { value: "17" } });
    expect(props.onSettings).toHaveBeenLastCalledWith({ uiFontSize: 17 });
    fireEvent.change(input, { target: { value: "40" } });
    expect(props.onSettings).not.toHaveBeenLastCalledWith({ uiFontSize: 40 });
    rerender(
      <SettingsDialog
        {...props}
        settings={{ ...props.settings, uiFontSize: 16 }}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Reset interface font size" }),
    );
    expect(props.onSettings).toHaveBeenLastCalledWith({ uiFontSize: 14 });
  });

  it("moves between sections with the arrow keys", () => {
    setup();
    const appearance = screen.getByRole("tab", { name: "Appearance" });
    expect(appearance).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(appearance, { key: "ArrowDown" });
    expect(screen.getByRole("tab", { name: "Editor" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(screen.getByRole("tab", { name: "Editor" }), {
      key: "ArrowUp",
    });
    fireEvent.keyDown(appearance, { key: "ArrowUp" });
    expect(screen.getByRole("tab", { name: "About" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("lists shortcuts for the platform, searchable", () => {
    setup({ platform: "windows" });
    fireEvent.click(screen.getByRole("tab", { name: "Keyboard shortcuts" }));
    const row = screen.getByRole("row", { name: /Reopen closed tab/ });
    expect(within(row).getByText("Ctrl+Shift+T")).toBeInTheDocument();
    const search = screen.getByRole("searchbox", { name: "Search shortcuts" });
    fireEvent.change(search, { target: { value: "sidebar" } });
    expect(screen.queryByRole("row", { name: /Reopen closed tab/ })).toBeNull();
    expect(
      screen.getByRole("row", { name: /Show \/ hide sidebar/ }),
    ).toBeTruthy();
    // By keys too.
    fireEvent.change(search, { target: { value: "ctrl+shift+t" } });
    expect(screen.getByRole("row", { name: /Reopen closed tab/ })).toBeTruthy();
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText(/No shortcut matches/)).toBeInTheDocument();
    // Esc clears the search before it closes anything.
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    fireEvent.change(search, { target: { value: "tab" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(search).toHaveValue("");
  });

  it("closes on Esc from an empty shortcut search", () => {
    const { props } = setup();
    openSection("Keyboard shortcuts");
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(props.onClose).toHaveBeenCalled();
  });

  it("each choice group is one Tab stop, and the arrows choose", () => {
    const { props } = setup();
    const system = screen.getByRole("radio", { name: "System" });
    expect(system).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "Dark" })).toHaveAttribute(
      "tabindex",
      "-1",
    );
    fireEvent.keyDown(system, { key: "ArrowRight" });
    expect(props.onSettings).toHaveBeenLastCalledWith({ theme: "light" });
    fireEvent.keyDown(system, { key: "ArrowLeft" });
    expect(props.onSettings).toHaveBeenLastCalledWith({ theme: "dark" });

    const blue = screen.getByRole("radio", { name: "Blue" });
    expect(blue).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(blue, { key: "ArrowRight" });
    expect(props.onSettings).toHaveBeenLastCalledWith({ accent: "violet" });

    const paper = screen.getByRole("radio", { name: "Paper" });
    expect(paper).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(paper, { key: "ArrowRight" });
    expect(props.onSettings).toHaveBeenLastCalledWith({
      lightTheme: "solar-light",
    });
  });

  it("Tab wraps inside the dialog", () => {
    setup();
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    const close = screen.getByRole("button", { name: "Close settings" });
    const reset = screen.getByRole("button", {
      name: "Reset editor font size",
    });
    // The last stop (the editor size's Reset, as 13px isn't the default).
    reset.focus();
    fireEvent.keyDown(reset, { key: "Tab" });
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Appearance" }),
    );
    fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(reset);
    expect(dialog.contains(close)).toBe(true);
  });

  it("hands focus back when something outside takes it", () => {
    setup();
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    expect(document.activeElement).toBe(
      screen.getByRole("dialog", { name: "Settings" }),
    );
    outside.remove();
  });

  it("arrowing into Keyboard shortcuts leaves the keyboard in the list", () => {
    setup({ initialSection: "files" });
    const files = screen.getByRole("tab", { name: "Files" });
    files.focus();
    fireEvent.keyDown(files, { key: "ArrowDown" });
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Keyboard shortcuts" }),
    );
  });

  it("has no AI tab", () => {
    setup();
    expect(screen.queryByRole("tab", { name: "AI" })).toBeNull();
  });

  it("shows macOS keys on a Mac", () => {
    setup({ platform: "mac" });
    fireEvent.click(screen.getByRole("tab", { name: "Keyboard shortcuts" }));
    const row = screen.getByRole("row", { name: /Reopen closed tab/ });
    expect(within(row).getByText("⇧⌘T")).toBeInTheDocument();
  });

  it("Escape, the close button and a click outside close it", () => {
    const { props } = setup();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(props.onClose).toHaveBeenCalledTimes(2);
    fireEvent.mouseDown(screen.getByTestId("settings-backdrop"));
    expect(props.onClose).toHaveBeenCalledTimes(3);
    // A click inside doesn't.
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(props.onClose).toHaveBeenCalledTimes(3);
  });

  it("keeps app shortcuts out while open", () => {
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    setup();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "w", ctrlKey: true });
    window.removeEventListener("keydown", onWindowKey);
    expect(onWindowKey).not.toHaveBeenCalled();
  });
});

describe("SettingsDialog About", () => {
  const updater = (over: Partial<Updater> = {}): Updater => ({
    status: "idle",
    currentVersion: "0.1.0",
    newVersion: null,
    progress: null,
    error: null,
    canInstall: true,
    checkNow: vi.fn(() => Promise.resolve()),
    install: vi.fn(() => Promise.resolve()),
    ...over,
  });

  it("shows the version and checks on request", () => {
    const u = updater();
    setup({ updater: u, initialSection: "about" });
    expect(screen.getByText("0.1.0")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(u.checkNow).toHaveBeenCalledWith(true);
  });

  it("marks About and installs an available update", () => {
    const u = updater({ status: "available", newVersion: "0.2.0" });
    setup({ updater: u });
    const tab = screen.getByRole("tab", { name: /About/ });
    expect(within(tab).getByLabelText("Update available")).toBeInTheDocument();
    fireEvent.click(tab);
    expect(screen.getByText(/Zukai 0\.2\.0 is available/)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Install and restart" }),
    );
    expect(u.install).toHaveBeenCalled();
  });

  it("sends a package-manager install to the release page", () => {
    const onOpenReleases = vi.fn();
    setup({
      updater: updater({
        status: "available",
        newVersion: "0.2.0",
        canInstall: false,
      }),
      onOpenReleases,
      initialSection: "about",
    });
    expect(
      screen.queryByRole("button", { name: "Install and restart" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open release page" }));
    expect(onOpenReleases).toHaveBeenCalled();
  });

  it("links to feedback, bug reports and the repo", () => {
    const onOpenLink = vi.fn();
    setup({ updater: updater(), onOpenLink, initialSection: "about" });
    fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
    expect(onOpenLink).toHaveBeenLastCalledWith(FEEDBACK_URL);
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    expect(onOpenLink).toHaveBeenLastCalledWith(ISSUES_URL);
    fireEvent.click(screen.getByRole("button", { name: "Star on GitHub" }));
    expect(onOpenLink).toHaveBeenLastCalledWith(REPO_URL);
  });

  it("hides the feedback links when there's no way to open them", () => {
    setup({ updater: updater(), initialSection: "about" });
    expect(screen.queryByRole("button", { name: "Send feedback" })).toBeNull();
  });

  it("shows download progress", () => {
    setup({
      updater: updater({
        status: "downloading",
        newVersion: "0.2.0",
        progress: 0.42,
      }),
      initialSection: "about",
    });
    expect(screen.getByText("Downloading 0.2.0… 42%")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Install and restart" }),
    ).toBeDisabled();
  });
});

describe("SettingsDialog Interface size", () => {
  it("offers the sizes, shows the current one and sets another", () => {
    const { props } = setup();
    const group = screen.getByRole("radiogroup", { name: "Interface size" });
    const choices = within(group).getAllByRole("radio");
    expect(choices.map((c) => c.textContent)).toEqual([
      "90%",
      "100%",
      "110%",
      "125%",
      "150%",
    ]);
    expect(within(group).getByRole("radio", { name: "110%" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(group).getByRole("radio", { name: "100%" }));
    expect(props.onSettings).toHaveBeenCalledWith({ uiScale: 1 });
  });
});
