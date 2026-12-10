# Mixy UI: design review log

These screenshots are generated, not hand-made. To regenerate them, run `SHOTS=1 npx playwright test e2e/ui.spec.ts` (real Chromium, `?mock=1` sample data).

| File | What it shows |
|---|---|
| `0-empty-light.png` | A fresh project: the Footage dropzone and the three-step primer |
| `1-footage-{light,dark}.png` | Video preview, meta strip, trim, and "What you'll draw" |
| `2-frames-{light,dark}.png` | Sampling (fps / count), the "on twos" hint, and the extracted frame grid |
| `3-sheets-{light,dark}.png` | True-proportion SVG sheet preview, pager/zoom, paper/grid/size/print settings, and live stats |
| `4-scan-{light,dark}.png` | Coverage bar, missing frames by sheet, and page cards (ok / picked sheet / placed by hand) with crops |
| `4b-scan-corners-{light,dark}.png` | Manual corner editor (4 draggable handles plus a sheet picker) |
| `5-timeline-{light,dark}.png` | Player with the highlighter playhead, scrubber ticks, onion/loop, and the filmstrip with holds |
| `6-export-{light,dark}.png` | Video and Frames cards, compose preview, and Save to folder / Download .zip |
| `narrow-760-*.png` | 760 px layout: rail becomes a top step bar and the inspector stacks under the canvas |

## Round 1 (design-critique + accessibility-review)

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | The rail scrolled away on long steps, because `.app` had `height:100%` so sticky had no room | 🔴 | Removed it; `.app` uses `min-height:100vh` |
| 2 | Frames footer: "Lay out sheets" overflowed the inspector | 🔴 | Primary is full-width, with "Extract again" as a ghost button under it (`.cta-stack`) |
| 3 | Truncated labels: "C…" (frames per sheet), "Cu…" (hold), summary "94.5×5…", "00:02:…" | 🟡 | Presets-only segmented control plus a "Custom grid" toggle; the hold NumberField is the custom value; summary columns are `auto`; durations shown in seconds |
| 4 | The mock badge overlapped inspector controls ("Clear") | 🟡 | Moved into the rail tag ("mock data" in marker yellow) |
| 5 | Footage duration `00:04:00` read as 4 minutes | 🟡 | `4.00 s` |
| 6 | The sheet preview was small: double padding on the desk | 🟡 | The paper fits the desk at 100% zoom |
| 7 | Double check in "Sheet 1 of 6 ✓" pill (icon plus glyph) | 🟢 | Dropped the icon |
| 8 | Switching steps kept the previous scroll position | 🟡 | Scroll to top on step or project change |
| A1 | Contrast (WCAG 1.4.3), light theme: white on `--accent` 3.68:1, `--ink-3` on bg-app 4.10, on sunken 3.68, warning on warning-soft 3.71 | 🔴 | Tokens: `--accent #cf4a22` (4.51), hover/press darker, `--ink-3 #686152` (5.35 / 5.84 / 4.80), `--warning #8a5800` (5.08), `--success #256b41` (5.37), `--danger #a82d23` (5.28). Dark theme already passed (ink-3 5.71, accent-ink/accent 6.75). |
| A2 | 760 px step bar hid step names with `display:none`, so they were dropped from the accessibility tree | 🟡 | Visually hidden, still announced; `title` tooltip added |
| A3 | Heading levels skipped (h1 → h3) | 🟢 | Inspector groups and cards are `h2` |
| A4 | No automated guard | 🟡 | `e2e/ui.spec.ts` now asserts that every button, radio, option, slider, switch, input and link on all six steps has an accessible name |

## Round 2

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | The Footage inspector was mostly empty and didn't show the consequence of the trim (principle 5) | 🟡 | "What you'll draw": frames at the current rate plus sheet count, live |
| 2 | Export header used timecode while other summaries used seconds | 🟢 | Seconds everywhere in summaries; the player keeps MM:SS:FF with a tooltip |
| 3 | The compose preview showed sunken bars around the canvas | 🟢 | The preview box takes the output aspect |
| A5 | Toggle off-state in dark had about 1.4:1 non-text contrast (WCAG 1.4.11) | 🟡 | Off track uses `--ink-3` with a white thumb (≥3:1 in both themes) |
| A6 | No smoke test for the non-mock path | 🟡 | A second e2e test boots without `?mock=1` and renders every step of an empty project with no page errors |

## Round 3 (design-critique + accessibility-review re-run on the final screens)

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | Project popover (300 px) overflowed the 248 px rail and the stage painted over it, so Delete and the rows past the rail edge couldn't be clicked. Found by the new delete-project e2e. | 🔴 | `.rail { z-index: 20 }` |
| 2 | Deleting the open project briefly set `project = null` while steps were mounted | 🔴 | Open the next project first, then delete; App shows the booting placeholder if no project |
| 3 | Scan crops wrapped one orphan drawing onto a second row (8 crops, 7 columns) | 🟢 | Crop grid is one row per sheet (≤8 columns; 4 at 760 px) |
| 4 | Replacing the video left old frames marked "done" | 🟡 | `setVideo` clears `extractedWith`, so Frames shows *needs attention* until re-extracted |
| 5 | Toasts (bottom-right) covered the inspector's sticky primary button; seen while probing the real video+sheets modules through the UI | 🟡 | The toaster sits over the canvas, offset by `--inspector-width` (≥1100 px) |
| A7 | Keyboard path for holds/reorder was untested | 🟡 | e2e: ←/→ select, digit sets hold, Alt+←/→ reorders |
| A8 | Known gaps (not fixed) | 🟢 | Toasts auto-dismiss (4 s, errors 7 s, dismissible); errors also leave inline state where it matters (sheet error, page status). The player canvas doesn't announce the current drawing. Small icon buttons are 28 px (meets the WCAG 2.2 AA 24 px target size, not the 2.5.5 AAA 44 px). |

## Keyboard map

| Element | Keys |
|---|---|
| Segmented controls | `radiogroup`; ←/→ move and select |
| NumberField | ↑/↓ ±step, Shift ×10, Enter commits, Esc reverts; drag the label to scrub |
| Filmstrip | `listbox` (multi); ←/→ select, Shift extends, Alt+←/→ reorders, 1–9 sets hold, Space includes/skips, ⌘A selects all, Esc clears |
| Scrubber | `slider`; ←/→ one frame, Shift one second, Home/End |
| Corner handles | focusable; arrows nudge, Shift ×10 |
| Dialogs | native `<dialog>`: focus trapped, Esc closes, the safe action is focused first |
