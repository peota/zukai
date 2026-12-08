import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RepoStatus } from "../../git/api";
import { defaultCommitMessage } from "../../git/messages";
import type { GitSyncApi } from "../../git/useGitSync";
import { CommitBox } from "./CommitBox";
import { REPO, fakeGit, gitError } from "./testing";

const FOLDER = "C:\\Lib";

function props(git: GitSyncApi, status: Partial<RepoStatus> = {}, unsaved = 0) {
  return {
    git,
    folder: FOLDER,
    status: { ...REPO, dirty: true, ...status },
    unsaved,
    onSaveAll: vi.fn(),
  };
}

function setup(status: Partial<RepoStatus> = {}, unsaved = 0) {
  const git = fakeGit();
  const p = props(git, status, unsaved);
  const utils = render(<CommitBox {...p} />);
  return { git, p, ...utils };
}

const field = () =>
  screen.getByLabelText("Commit message") as HTMLTextAreaElement;
const button = (name: RegExp = /^(Commit|Push|Sync)/) =>
  screen.getByRole("button", { name }) as HTMLButtonElement;
const off = (b: HTMLElement) => b.getAttribute("aria-disabled") === "true";

describe("CommitBox", () => {
  it("placeholder is the default message; an empty submit uses it", () => {
    const { git } = setup();
    expect(field().placeholder).toBe(defaultCommitMessage(new Date()));
    expect(field().value).toBe("");
    fireEvent.click(button());
    expect(git.commit).toHaveBeenCalledWith(
      FOLDER,
      defaultCommitMessage(new Date()),
    );
  });

  it("Ctrl+Enter and Meta+Enter commit; plain Enter does not", () => {
    const { git } = setup();
    fireEvent.change(field(), { target: { value: "first line" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(git.commit).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true });
    expect(git.commit).toHaveBeenCalledWith(FOLDER, "first line");
    fireEvent.keyDown(field(), { key: "Enter", metaKey: true });
    expect(git.commit).toHaveBeenCalledTimes(2);
  });

  it("is multi-line", () => {
    setup();
    expect(field().tagName).toBe("TEXTAREA");
  });

  it("reads Commit & push with origin, Commit without", () => {
    const { unmount } = setup();
    expect(button().textContent).toBe("Commit & push");
    unmount();
    setup({ origin: false, upstream: false });
    expect(button().textContent).toBe("Commit");
  });

  it("is unavailable, but focusable, when there's nothing to do", () => {
    const { git } = setup({ dirty: false, ahead: 0 });
    expect(off(button())).toBe(true);
    expect(button().disabled).toBe(false);
    expect(button().title).toBe("Nothing to commit");
    fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true });
    fireEvent.click(button());
    expect(git.commit).not.toHaveBeenCalled();
  });

  it("pushes unpushed commits from a clean tree", () => {
    const { git } = setup({ dirty: false, ahead: 2 });
    expect(button().textContent).toBe("Push");
    fireEvent.click(button());
    expect(git.commit).toHaveBeenCalled();
  });

  it("reads sync when the remote is ahead", () => {
    const { unmount } = setup({ behind: 1 });
    expect(button().textContent).toBe("Commit & sync");
    expect(button().title).toMatch(
      /^Commit & sync: pulls the remote's commit first/,
    );
    unmount();
    setup({ dirty: false, ahead: 1, behind: 2 });
    expect(button().textContent).toBe("Sync");
  });

  it("is unavailable while an op runs and during a rebase", () => {
    const git = fakeGit({ runningOf: { [FOLDER]: "pull" } });
    const { rerender } = render(<CommitBox {...props(git)} />);
    expect(off(button())).toBe(true);
    rerender(<CommitBox {...props(fakeGit(), { state: "rebasing" })} />);
    expect(off(button())).toBe(true);
    expect(button().title).toBe("Finish the rebase in a terminal first");
  });

  it("Esc goes back to the editor; app shortcuts pass through", () => {
    const onFocusEditor = vi.fn();
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <CommitBox {...props(fakeGit())} onFocusEditor={onFocusEditor} />
      </div>,
    );
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(onFocusEditor).toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: "G", ctrlKey: true, shiftKey: true });
    expect(outer).toHaveBeenCalledTimes(1);
    // Typing and editing keys stay in the field.
    fireEvent.keyDown(field(), { key: "a" });
    fireEvent.keyDown(field(), { key: "z", ctrlKey: true, shiftKey: true });
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("clears the message after a successful commit", () => {
    const git = fakeGit();
    const { rerender } = render(<CommitBox {...props(git)} />);
    fireEvent.change(field(), { target: { value: "work" } });
    fireEvent.click(button());
    const done = fakeGit({ doneOf: { [FOLDER]: "commit" } });
    rerender(<CommitBox {...props(done, { dirty: false })} />);
    expect(field().value).toBe("");
  });

  it("clears it when the commit landed but the push failed", () => {
    const git = fakeGit();
    const { rerender } = render(<CommitBox {...props(git)} />);
    fireEvent.change(field(), { target: { value: "work" } });
    fireEvent.click(button());
    const failed = fakeGit({
      errors: { [FOLDER]: gitError({ kind: "network", committed: true }) },
    });
    rerender(<CommitBox {...props(failed, { dirty: false })} />);
    expect(field().value).toBe("");
  });

  it("is read-only while the commit runs, so nothing typed is lost", () => {
    const git = fakeGit();
    const { rerender } = render(<CommitBox {...props(git)} />);
    fireEvent.change(field(), { target: { value: "work" } });
    fireEvent.click(button());
    const running = fakeGit({ runningOf: { [FOLDER]: "commit" } });
    rerender(<CommitBox {...props(running)} />);
    expect(field().readOnly).toBe(true);
    const done = fakeGit({ doneOf: { [FOLDER]: "commit" } });
    rerender(<CommitBox {...props(done, { dirty: false })} />);
    expect(field().readOnly).toBe(false);
    expect(field().value).toBe("");
  });

  it("keeps the message after a failed commit", () => {
    const git = fakeGit();
    const { rerender } = render(<CommitBox {...props(git)} />);
    fireEvent.change(field(), { target: { value: "work" } });
    fireEvent.click(button());
    const failed = fakeGit({ errors: { [FOLDER]: gitError() } });
    rerender(<CommitBox {...props(failed)} />);
    expect(field().value).toBe("work");
  });

  it("notes unsaved files with Save all", () => {
    const { p } = setup({}, 2);
    expect(screen.getByText("2 unsaved files won't be included")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save all" }));
    expect(p.onSaveAll).toHaveBeenCalledTimes(1);
  });

  it("says nothing about unsaved files when there are none", () => {
    setup({}, 0);
    expect(screen.queryByText(/unsaved/)).toBeNull();
  });
});
