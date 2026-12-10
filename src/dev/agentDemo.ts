/**
 * Dev-only: a scripted terminal for the browser preview. A plain Terminal is
 * a fake shell prompt; an agent plays a short, canned coding-agent session
 * that edits a note in the Library, so the README tour can show an agent at
 * work beside the notes. Never part of the app build.
 */

type Send = (
  e: { kind: "data"; data: string } | { kind: "exit"; code: number },
) => void;

interface Term {
  send: Send;
  cols: number;
  agent: string | null;
  input: string;
  busy: boolean;
  /** Draws the first screen; runs once, after the view has fitted. */
  start: (() => void) | null;
}

/** One edit the agent makes: the file, its new text, and the diff it prints. */
export interface AgentEdit {
  path: string;
  display: string;
  apply(): void;
  lines: { n: number; text: string }[];
  readLines: number;
}

const ESC = "\x1b[";
const rgb = (r: number, g: number, b: number) => `${ESC}38;2;${r};${g};${b}m`;
const bg = (r: number, g: number, b: number) => `${ESC}48;2;${r};${g};${b}m`;
const RESET = `${ESC}0m`;
const BOLD = `${ESC}1m`;
const DIM = rgb(140, 140, 150);
const ORANGE = rgb(215, 119, 87);
const GREEN = rgb(80, 200, 120);
const WHITE = rgb(230, 230, 235);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function terminalHandlers(edit: AgentEdit, cwdLabel: string) {
  const terms = new Map<number, Term>();
  let next = 1;

  const width = (t: Term) => Math.max(40, Math.min(t.cols, 96) - 2);
  const rule = (t: Term) => `${DIM}${"─".repeat(width(t))}${RESET}`;

  function promptBox(t: Term) {
    t.send({
      kind: "data",
      data: `${rule(t)}\r\n${BOLD}>${RESET} \r\n${rule(t)}\r\n${DIM}  ? for shortcuts${RESET}${ESC}2A${ESC}3G`,
    });
  }

  function welcome(t: Term) {
    const w = Math.min(width(t) - 2, 52);
    // eslint-disable-next-line no-control-regex
    const visible = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").length;
    const line = (s: string) =>
      `${ORANGE}│${RESET}${s}${" ".repeat(Math.max(0, w - 2 - visible(s)))}${ORANGE}│${RESET}\r\n`;
    const title = ` ${ORANGE}*${RESET} ${BOLD}Welcome to Claude Code!${RESET}`;
    const help = `   ${DIM}/help for help, /status for your current setup${RESET}`;
    const cwd = `   ${DIM}cwd: ${cwdLabel}${RESET}`;
    t.send({
      kind: "data",
      data:
        `${ORANGE}╭${"─".repeat(w - 2)}╮${RESET}\r\n` +
        line(title) +
        line("") +
        line(help) +
        line("") +
        line(cwd) +
        `${ORANGE}╰${"─".repeat(w - 2)}╯${RESET}\r\n\r\n`,
    });
    promptBox(t);
  }

  async function spin(t: Term, ms: number, word: string) {
    const frames = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
    const end = Date.now() + ms;
    let i = 0;

    const start = Date.now();
    while (Date.now() < end) {
      const secs = Math.floor((Date.now() - start) / 1000);
      t.send({
        kind: "data",
        data: `\r${ESC}2K${ORANGE}${frames[i++ % frames.length]} ${word}…${RESET} ${DIM}(${secs}s · esc to interrupt)${RESET}`,
      });
      await sleep(110);
    }
    t.send({ kind: "data", data: `\r${ESC}2K` });
  }

  async function stream(t: Term, text: string, cps = 220) {
    const step = Math.max(1, Math.round(cps / 30));
    for (let i = 0; i < text.length; i += step) {
      t.send({ kind: "data", data: text.slice(i, i + step) });
      await sleep(33);
    }
  }

  /** `text` word-wrapped to the panel, later lines indented by `indent`. */
  function wrap(t: Term, text: string, indent: number, first = indent) {
    const lines: string[] = [];
    let line = "";
    let room = width(t) - first;
    for (const word of text.split(" ")) {
      if (line && line.length + 1 + word.length > room) {
        lines.push(line);
        line = word;
        room = width(t) - indent;
      } else line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
    return lines.join(`\r\n${" ".repeat(indent)}`);
  }

  async function answer(t: Term, prompt: string) {
    t.busy = true;
    // Replace the input box with the sent message.
    t.send({
      kind: "data",
      data: `\r${ESC}1A${ESC}J${DIM}> ${wrap(t, prompt, 2)}${RESET}\r\n\r\n`,
    });
    await spin(t, 1500, "Reading");
    t.send({
      kind: "data",
      data: `${WHITE}⏺${RESET} ${BOLD}Read${RESET}(${edit.display})\r\n  ${DIM}⎿  Read ${edit.readLines} lines${RESET}\r\n\r\n`,
    });
    await spin(t, 1800, "Writing");
    edit.apply();
    const added = edit.lines.length;
    let out = `${GREEN}⏺${RESET} ${BOLD}Update${RESET}(${edit.display})\r\n  ${DIM}⎿  ${wrap(t, `Updated ${edit.display} with ${added} additions`, 5, 5)}${RESET}\r\n`;
    const inner = width(t) - 6;
    for (const l of edit.lines) {
      const head = `${String(l.n).padStart(3)} + `;
      const words = wrap(
        { ...t, cols: inner + 2 },
        l.text,
        head.length,
        head.length,
      );
      for (const [i, part] of words.split("\r\n").entries()) {
        const body = (i === 0 ? head : "") + part;
        out += `    ${bg(28, 68, 44)}${WHITE}${body}${" ".repeat(Math.max(0, inner - body.length))}${RESET}\r\n`;
      }
    }
    t.send({ kind: "data", data: out + "\r\n" });
    await sleep(600);
    t.send({ kind: "data", data: `${WHITE}⏺${RESET} ` });
    await stream(
      t,
      wrap(
        t,
        "Added a Failover drill section under the checklist and ticked the runbook item. The drill forces a Sentinel failover in staging and fails if the pool doesn't re-resolve the master.",
        2,
      ) + "\r\n\r\n",
    );
    promptBox(t);
    t.busy = false;
  }

  function shellPrompt(t: Term) {
    t.send({
      kind: "data",
      data: `${GREEN}dev${RESET} ${rgb(97, 175, 239)}${cwdLabel}${RESET} $ `,
    });
  }

  return {
    terminal_open: (a: Record<string, unknown>) => {
      const ch = a.onEvent as { onmessage: Send };
      const id = next++;
      const t: Term = {
        send: (e) => ch.onmessage(e),
        cols: (a.cols as number) ?? 80,
        agent: (a.agent as string | null) ?? null,
        input: "",
        busy: false,
        start: null,
      };
      terms.set(id, t);
      // Let the view mount and fit before the first frame.
      t.start = () => {
        t.start = null;
        if (t.agent) welcome(t);
        else shellPrompt(t);
      };
      // The view fits and reports its size first; draw for that size.
      setTimeout(() => t.start?.(), 900);
      return id;
    },
    terminal_resize: (a: Record<string, unknown>) => {
      const t = terms.get(a.id as number);
      if (t) {
        t.cols = a.cols as number;
        setTimeout(() => t.start?.(), 150);
      }
      return null;
    },
    terminal_write: (a: Record<string, unknown>) => {
      const t = terms.get(a.id as number);
      if (!t || t.busy) return null;
      for (const ch of a.data as string) {
        if (ch === "\r") {
          const prompt = t.input;
          t.input = "";
          if (t.agent && prompt.trim()) void answer(t, prompt);
          else if (!t.agent) {
            t.send({ kind: "data", data: "\r\n" });
            shellPrompt(t);
          }
        } else if (ch === "\x7f" || ch === "\b") {
          if (t.input) {
            t.input = t.input.slice(0, -1);
            t.send({ kind: "data", data: "\b \b" });
          }
        } else if (ch >= " ") {
          t.input += ch;
          t.send({ kind: "data", data: ch });
        }
      }
      return null;
    },
    terminal_ack: () => null,
    terminal_kill: (a: Record<string, unknown>) => {
      const t = terms.get(a.id as number);
      terms.delete(a.id as number);
      t?.send({ kind: "exit", code: 0 });
      return null;
    },
  };
}
