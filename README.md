<div align="center">

<img src="branding/zukai-icon-1024.png" alt="Zukai logo" width="112" height="112">

# Zukai

**A workspace for engineers.**

Notes, code, sketches, data and your coding agent, side by side in one fast desktop app.<br>
Everything is a plain file on your own disk. No account, no cloud.

<a href="https://github.com/peota/zukai/releases/latest"><img src="https://img.shields.io/badge/Download_Zukai-4f7ef7?style=for-the-badge&logo=github&logoColor=white" alt="Download Zukai" height="36"></a>

Windows · macOS · Linux &nbsp;|&nbsp; [Features](#features) · [Download](#download) · [Build from source](#build-from-source) · [Feedback](https://github.com/peota/zukai/discussions/7)

[![Latest release](https://img.shields.io/github/v/release/peota/zukai?label=release&color=4f7ef7)](https://github.com/peota/zukai/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Built with Tauri](https://img.shields.io/badge/built_with-Tauri_2-24c8db)](https://tauri.app)

<br>

<img src=".github/assets/tour.gif" alt="A tour of Zukai: a new Scratchpad typed into, quick open to a CSV file sorted by its p99 column, an Excalidraw canvas, then Claude Code started beside a Markdown note. The agent adds a Failover drill section and the open note updates as the edit lands. Finally the Git panel shows the change as a side-by-side diff and Commit & push syncs it." width="100%">

</div>

---

You're mid-task with the IDE, terminal and browser open, and you need somewhere to put the query that worked or the curl command you'll want again next week. Press `Ctrl+N` (`Cmd+N` on macOS) and type. Zukai saves as you type and brings your tabs back when you return.

When the note turns into work, start Claude Code, Codex or Gemini right beside it. The agent works in your notebook folder, and its edits show up in the open tab as they land. Review the diff and push it to Git without leaving the app.

## Features

<table>
<tr>
<td width="50%" valign="top">
<img src=".github/assets/agent.png" alt="Claude Code running in a panel beside a Markdown note it has just edited">
<h3>Agents beside your notes</h3>
Start Claude Code, Codex, Gemini, OpenCode or Cursor from the status bar, at the bottom or docked to the side. Zukai lists the ones you have installed.
</td>
<td width="50%" valign="top">
<img src=".github/assets/git.png" alt="A side-by-side diff of a note with the Git panel open">
<h3>Git, built in</h3>
See what changed as side-by-side or inline diffs, switch branches, then commit and push in one click. Pull, rebase help and status live in the same panel.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src=".github/assets/table.png" alt="A CSV file shown as a grid, sorted by its p99_ms column">
<h3>CSV as a table</h3>
Open <code>.csv</code> and <code>.tsv</code> files as a grid. Sort, filter, and edit cells, rows and columns. Zukai detects the delimiter and header row and saves edits back to the plain file.
</td>
<td width="50%" valign="top">
<img src=".github/assets/canvas.png" alt="An Excalidraw diagram of a checkout service's cache path">
<h3>Sketch on a canvas</h3>
Draw on an Excalidraw canvas that works offline. Drawings are standard <code>.excalidraw</code> files, saved next to your notes.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src=".github/assets/pdf.png" alt="A PDF runbook open in a tab">
<h3>Read and mark up PDFs</h3>
Search inside a PDF, add highlights, ink and text notes, and come back to the page you left.
</td>
<td width="50%" valign="top">
<img src=".github/assets/light.png" alt="A Markdown note in the light Paper theme">
<h3>Rich Markdown, light or dark</h3>
Write in a Notion-like editor with tables, task lists and images, or switch to plain Markdown with a live preview. Five themes and an accent color.
</td>
</tr>
</table>

### And the rest

- **Scratchpads.** A new tab opens ready for typing, with nothing to name or save. Zukai restores your tabs after a restart.
- **Code editor.** Syntax highlighting with language detection, multiple cursors, regex find and replace, folding and JSON formatting. Zukai keeps each file's encoding and line endings, and opens huge files.
- **HTML live preview.** Edit an HTML page and watch it reload beside the code, served from a local folder.
- **Split view and Compare.** Put any two tabs side by side or top and bottom, or diff two of them.
- **Library.** Your notebook is a folder of ordinary files. Browse it in the sidebar, jump to a file with quick open (`Ctrl+P`) and pin the ones you use most. Edits from other apps show up live.
- **Terminal.** A real shell under or beside your notes, opened in the folder you're working in.
- **Hidden text.** Mask a pasted password or token on screen without changing the file.
- **Keyboard-first.** Shortcuts cover tabs, splits, find, the sidebar, Git and the terminal.
- **Comfortable at any size.** Scale the whole interface, and Zukai tells you when a new version is out.

### What Zukai is, and isn't

Zukai is a notebook for the things that come up while you work: commands, queries, payloads, sketches and notes you'll look for again in a week. It also opens and edits files from anywhere on your disk.

It isn't an IDE, and it isn't a Notion-style workspace with accounts, sharing or sync servers. Your notebook is a folder. Put it in Git or any sync folder and it travels the way you already move files.

## Download

Get the latest version from the [releases page](https://github.com/peota/zukai/releases/latest).

| Platform                        | File                                                         |
| ------------------------------- | ------------------------------------------------------------ |
| Windows                         | `Zukai_x.y.z_x64-setup.exe`                                  |
| macOS (Apple Silicon and Intel) | `Zukai_x.y.z_universal.dmg`                                  |
| Debian / Ubuntu                 | `Zukai_x.y.z_amd64.deb`                                      |
| Arch Linux                      | `zukai-x.y.z-1-x86_64.pkg.tar.zst` (`sudo pacman -U <file>`) |
| Other Linux                     | `Zukai_x.y.z_amd64.AppImage`                                 |

<details>
<summary><b>First launch: the builds aren't code-signed yet</b></summary>
<br>

- **Windows:** SmartScreen may warn about an unknown publisher. Click **More info → Run anyway**.
- **macOS:** right-click Zukai and choose **Open**. On macOS 15 and later, try to open it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**. Or run:
  ```sh
  xattr -dr com.apple.quarantine /Applications/Zukai.app
  ```
- **Linux AppImage:** make it executable first with `chmod +x Zukai_*.AppImage`.

</details>

## Build from source

You need [Node.js](https://nodejs.org) 22, [pnpm](https://pnpm.io) and [Rust](https://rustup.rs), plus the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```sh
pnpm install
pnpm app          # run in development
pnpm tauri build  # build installers into src-tauri/target/release/bundle
```

To work on the UI in a plain browser, run `pnpm dev` and open `http://localhost:1420/preview.html?demo`. It fakes the Rust side with a sample notebook. Add `&story` for the scripted agent session used in the tour above.

Zukai uses [Tauri 2](https://tauri.app), React, [CodeMirror 6](https://codemirror.net), [Milkdown](https://milkdown.dev), [Excalidraw](https://excalidraw.com), [xterm.js](https://xtermjs.org) and [PDF.js](https://mozilla.github.io/pdf.js/).

## Feedback

Found a bug? [Open an issue](https://github.com/peota/zukai/issues/new/choose). Have an idea, or want to tell us how you use Zukai? Join the [feedback discussion](https://github.com/peota/zukai/discussions/7).

If Zukai earns a place on your desktop, a ⭐ helps other engineers find it. To hear about new versions, choose **Watch → Custom → Releases**.

## License

[MIT](LICENSE)
