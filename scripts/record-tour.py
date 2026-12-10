"""Records the README tour GIF and feature screenshots from the browser preview.

The preview (preview.html, src/dev/preview.ts) fakes the Rust side with a
sample notebook; `?story` adds the scripted agent session (src/dev/agentDemo.ts)
and a repo whose only change is the one the agent makes.

Needs: `pnpm dev` running, ffmpeg on PATH, and Python Playwright
(`pip install playwright && playwright install chromium`).

    python scripts/record-tour.py            # GIF and screenshots
    python scripts/record-tour.py --only gif
    python scripts/record-tour.py --only stills

Writes .github/assets/tour.gif and .github/assets/{agent,git,table,canvas,pdf,light}.png.
"""

import argparse
import base64
import os
import re
import subprocess
import sys
import tempfile

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
W, H = 1280, 800
NOTE = "incidents/2026-11-12 redis failover.md"
PROMPT = "Add a failover drill to this note from its open items"

# A drawn pointer: headless screenshots don't show the real one.
CURSOR_JS = r"""
(() => {
  const add = () => {
    const c = document.createElement('div');
    c.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24"><path d="M5 3l14 7.5-6.2 1.6L9.6 18z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
    Object.assign(c.style, {position:'fixed', left:'0', top:'0', zIndex:2147483647,
      pointerEvents:'none', transform:'translate(-200px,-200px)', filter:'drop-shadow(0 1px 2px rgba(0,0,0,.5))'});
    const ring = document.createElement('div');
    Object.assign(ring.style, {position:'fixed', left:'0', top:'0', width:'28px', height:'28px',
      borderRadius:'50%', border:'2px solid rgba(120,170,255,.9)', zIndex:2147483646,
      pointerEvents:'none', opacity:'0'});
    document.body.append(ring, c);
    let x = -200, y = -200;
    addEventListener('mousemove', e => { x = e.clientX; y = e.clientY;
      c.style.transform = `translate(${x-4}px,${y-3}px)`; }, true);
    addEventListener('mousedown', () => {
      ring.style.transition = 'none';
      ring.style.opacity = '1';
      ring.style.transform = `translate(${x-14}px,${y-14}px) scale(.4)`;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        ring.style.transition = 'opacity .4s, transform .4s';
        ring.style.opacity = '0';
        ring.style.transform = `translate(${x-14}px,${y-14}px) scale(1.2)`;
      }));
    }, true);
  };
  if (document.body) add(); else addEventListener('DOMContentLoaded', add);
})();
"""


def record_gif(browser, base: str, out: str) -> None:
    """Plays the tour, captures it with a CDP screencast, encodes a GIF."""
    with tempfile.TemporaryDirectory() as tmp:
        frames: list[tuple[float, str]] = []
        ctx = browser.new_context(viewport={"width": W, "height": H})
        ctx.add_init_script(CURSOR_JS)
        pg = ctx.new_page()
        pg.goto(f"{base}?reset&demo&story")
        pg.wait_for_timeout(3500)
        pos = {"x": 760, "y": 420}
        pg.mouse.move(pos["x"], pos["y"])

        cdp = ctx.new_cdp_session(pg)

        def on_frame(ev):
            path = os.path.join(tmp, f"{len(frames):05d}.png")
            with open(path, "wb") as fh:
                fh.write(base64.b64decode(ev["data"]))
            frames.append((ev["metadata"]["timestamp"], path))
            cdp.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]})

        cdp.on("Page.screencastFrame", on_frame)
        cdp.send(
            "Page.startScreencast",
            {"format": "png", "maxWidth": W, "maxHeight": H, "everyNthFrame": 1},
        )

        # Playwright's waits (not time.sleep) keep screencast events flowing.
        def wait(ms):
            pg.wait_for_timeout(ms)

        def glide(x, y, ms=550):
            sx, sy = pos["x"], pos["y"]
            n = max(8, ms // 16)
            for i in range(1, n + 1):
                t = i / n
                e = t * t * (3 - 2 * t)
                pg.mouse.move(sx + (x - sx) * e, sy + (y - sy) * e)
                pg.wait_for_timeout(16)
            pos["x"], pos["y"] = x, y

        def click(loc, ms=550, pause=120):
            box = loc.bounding_box()
            glide(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2, ms)
            wait(pause)
            pg.mouse.down()
            pg.mouse.up()

        # 1. The note, then a Scratchpad: open, type, done.
        wait(1400)
        pg.keyboard.press("Control+n")
        wait(450)
        pg.keyboard.type("kubectl -n checkout rollout restart deploy/workers", delay=26)
        wait(900)

        # 2. Quick open a CSV and sort it, descending.
        pg.keyboard.press("Control+p")
        wait(350)
        pg.keyboard.type("latency", delay=75)
        wait(450)
        pg.keyboard.press("Enter")
        wait(900)
        hdr = pg.get_by_role("columnheader", name="p99_ms")
        click(hdr, 650)
        wait(500)
        click(hdr, 200, pause=60)
        wait(1300)

        # 3. The canvas.
        click(pg.get_by_role("tab", name=re.compile("flow")).first, 600)
        wait(1700)

        # 4. Back to the note, then start an agent beside it.
        click(pg.get_by_role("tab", name=re.compile("redis failover")).first, 600)
        wait(800)
        click(pg.locator('[data-z-agent-menu="status"]'), 700)
        wait(500)
        click(pg.get_by_role("menuitem", name="Claude Code"), 450, pause=250)
        wait(1300)
        glide(1000, 600, 400)
        pg.keyboard.type(PROMPT, delay=32)
        wait(350)
        pg.keyboard.press("Enter")
        wait(4200)
        # The edit lands: look at the note.
        glide(470, 520, 700)
        wait(3000)

        # 5. Review the change in Git and sync it.
        click(pg.get_by_role("button", name="Hide panel"), 650)
        wait(400)
        click(pg.get_by_role("button", name="Hide sidebar"), 650)
        wait(400)
        pg.locator(".ProseMirror").first.click(position={"x": 4, "y": 4})
        pg.keyboard.press("Control+Shift+G")
        wait(800)
        click(pg.locator(f'li[data-path="{NOTE}"]'), 650)
        wait(2600)
        click(pg.get_by_role("button", name=re.compile("Commit & push")), 650)
        wait(2600)

        cdp.send("Page.stopScreencast")
        wait(200)
        ctx.close()

        # Frames arrive only when the page repaints: hold each until the next.
        concat = os.path.join(tmp, "frames.txt")
        with open(concat, "w") as fh:
            for i, (ts, path) in enumerate(frames):
                nxt = frames[i + 1][0] if i + 1 < len(frames) else ts + 1.0
                fh.write(f"file '{os.path.basename(path)}'\nduration {max(0.001, nxt - ts):.4f}\n")
            fh.write(f"file '{os.path.basename(frames[-1][1])}'\n")
        gif = os.path.join(out, "tour.gif")
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", concat,
                "-vf",
                "fps=20,split[a][b];[a]palettegen=max_colors=256:stats_mode=diff[p];"
                "[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle",
                "-loop", "0", gif,
            ],
            check=True,
        )
        span = frames[-1][0] - frames[0][0]
        size = os.path.getsize(gif) / 1e6
        print(f"tour.gif: {len(frames)} frames over {span:.1f}s, {size:.1f} MB")


def record_stills(browser, base: str, out: str) -> None:
    """The feature grid's screenshots."""

    def page(q=""):
        pg = browser.new_page(viewport={"width": W, "height": H})
        pg.goto(f"{base}?reset&demo{q}")
        pg.wait_for_timeout(3000)
        return pg

    def shot(pg, name):
        pg.mouse.move(5, H - 10)
        pg.wait_for_timeout(500)
        pg.screenshot(path=os.path.join(out, f"{name}.png"))
        print(f"{name}.png")

    pg = page("&tab=f3")
    pg.wait_for_timeout(1500)
    shot(pg, "canvas")
    pg.close()

    pg = page()
    pg.keyboard.press("Control+p")
    pg.wait_for_timeout(300)
    pg.keyboard.type("latency")
    pg.wait_for_timeout(300)
    pg.keyboard.press("Enter")
    pg.wait_for_timeout(900)
    hdr = pg.get_by_role("columnheader", name="p99_ms")
    hdr.click()
    pg.wait_for_timeout(200)
    hdr.click()
    shot(pg, "table")
    pg.close()

    pg = page("&story")
    pg.locator('[data-z-agent-menu="status"]').click()
    pg.get_by_role("menuitem", name="Claude Code").click()
    pg.wait_for_timeout(1500)
    pg.keyboard.type(PROMPT)
    pg.keyboard.press("Enter")
    pg.wait_for_timeout(7000)
    pg.get_by_role("button", name="Hide sidebar").click()
    shot(pg, "agent")
    pg.get_by_role("button", name="Hide panel").click()
    pg.locator(".ProseMirror").first.click(position={"x": 4, "y": 4})
    pg.keyboard.press("Control+Shift+G")
    pg.wait_for_timeout(800)
    pg.locator(f'li[data-path="{NOTE}"]').click()
    pg.wait_for_timeout(1000)
    shot(pg, "git")
    pg.close()

    pg = page("&mode=light")
    pg.wait_for_timeout(800)
    shot(pg, "light")
    pg.close()

    pg = page("&tab=f5")
    pg.wait_for_timeout(1500)
    shot(pg, "pdf")
    pg.close()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--only", choices=["gif", "stills"])
    ap.add_argument("--url", default="http://localhost:1420/preview.html")
    ap.add_argument("--out", default=os.path.join(ROOT, ".github", "assets"))
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch()
        if args.only != "stills":
            record_gif(browser, args.url, args.out)
        if args.only != "gif":
            record_stills(browser, args.url, args.out)
        browser.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
