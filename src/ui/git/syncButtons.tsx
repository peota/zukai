import type { RepoStatus } from "../../git/api";
import type { GitOp } from "../../git/useGitSync";
import { Icon, type IconName } from "../icons";

export const NO_REMOTE = "No remote set up for this folder";
export const REBASE_FIRST = "Finish the rebase in a terminal first";
export const PUSH_FIRST = "Push first to connect this folder to its remote.";
export const COMMIT_FIRST = "Commit first, then pull (Commit & sync does both)";

export interface ButtonRule {
  title: string;
  /** Truly disabled: nothing can happen. */
  disabled: boolean;
  /** Looks disabled and ignores clicks, but keeps its tooltip. */
  inert: boolean;
}

/**
 * What the commit button does and says: a commit with changes, a push of
 * unpushed commits without, and with "sync" when the remote is ahead (the
 * push rebases onto it first).
 */
export function commitLabel(status: RepoStatus): string {
  if (!status.origin) return "Commit";
  // Mid-rebase the counts aren't the branch's.
  const sync = status.upstream && status.behind > 0 && status.state === "none";
  if (!status.dirty && status.ahead > 0) return sync ? "Sync" : "Push";
  return sync ? "Commit & sync" : "Commit & push";
}

/**
 * Pull, Commit and Push enablement and tooltips (sync spec 4.4–4.6): one op
 * at a time, nothing during a rebase or merge, Pull needs an upstream, Push
 * needs `origin`, and an action with nothing to do keeps saying so.
 */
export function syncRules(
  status: RepoStatus,
  running: GitOp | null,
): { pull: ButtonRule; commit: ButtonRule; push: ButtonRule } {
  const inProgress = status.state !== "none";
  const busy = running !== null || inProgress;
  const noOrigin = !status.origin;
  const nothingToPush = !status.dirty && status.upstream && status.ahead === 0;
  const nothingToCommit = !status.dirty && status.ahead === 0;
  return {
    pull: {
      title: inProgress
        ? REBASE_FIRST
        : noOrigin
          ? NO_REMOTE
          : !status.upstream
            ? PUSH_FIRST
            : status.dirty
              ? COMMIT_FIRST
              : "Pull",
      disabled: busy || noOrigin || !status.upstream,
      // Git won't pull over uncommitted changes: say so instead of failing.
      inert: status.dirty,
    },
    commit: {
      title: inProgress
        ? REBASE_FIRST
        : nothingToCommit
          ? "Nothing to commit"
          : "Commit",
      disabled: busy,
      inert: nothingToCommit,
    },
    push: {
      title: inProgress
        ? REBASE_FIRST
        : noOrigin
          ? NO_REMOTE
          : nothingToPush
            ? "Nothing to push"
            : "Push",
      disabled: busy || noOrigin,
      inert: nothingToPush,
    },
  };
}

const BASE =
  "relative flex h-6 min-w-6 shrink-0 items-center justify-center rounded-[5px] text-faint hover:bg-row-hover hover:text-muted aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-faint";

/**
 * A 24px git icon button that spins while its op runs and shows a check for
 * a moment after. `count` (commits to pull or push) sits inside it, so each
 * number reads with its action. Unavailable, it stays focusable
 * (aria-disabled): an op finishing never drops the keyboard.
 */
export function GitButton({
  label,
  icon,
  op,
  running,
  justDone,
  rule,
  count = 0,
  onClick,
}: {
  label: string;
  icon: IconName;
  op: GitOp;
  running: GitOp | null;
  justDone: GitOp | null;
  rule: ButtonRule;
  count?: number;
  onClick(): void;
}) {
  const spinning = running === op;
  const done = !spinning && justDone === op;
  const off = rule.disabled || rule.inert;
  const commits = `${count} ${count === 1 ? "commit" : "commits"}`;
  return (
    <button
      type="button"
      aria-label={count > 0 ? `${label} (${commits})` : label}
      title={count > 0 && !off ? `${rule.title} ${commits}` : rule.title}
      aria-disabled={off || undefined}
      aria-busy={spinning || undefined}
      onClick={() => {
        if (!off) onClick();
      }}
      className={BASE + (count > 0 ? " gap-0.5 px-1" : "")}
    >
      {spinning ? (
        <Icon
          name="spinner"
          className="animate-spin motion-reduce:animate-none"
        />
      ) : done ? (
        <Icon name="check" className="text-accent" />
      ) : (
        <Icon name={icon} />
      )}
      {count > 0 && (
        <span aria-hidden="true" className="text-ui-sm tabular-nums">
          {count}
        </span>
      )}
    </button>
  );
}
