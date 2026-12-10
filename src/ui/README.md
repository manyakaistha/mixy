# `src/ui`: Paper & Ink components

This folder extends `docs/DESIGN.md`. All styling lives in `ui.css` and uses only tokens from `src/styles/tokens.css`.

| Component | API (main props) | States and a11y |
|---|---|---|
| `Button` | `variant` primary/secondary/ghost/danger · `size` sm 28/md 36/lg 44 · `icon`, `iconRight`, `loading`, `block` | hover, press (scale .985), disabled; loading keeps the width and sets `aria-busy` |
| `IconButton` | `label` (becomes `aria-label` and `title`), `pressed`, `size`, `variant` | `aria-pressed` for toggles such as loop and onion skin |
| `SegmentedControl` | `options`, `value`, `onChange`, `label`, `size` | `radiogroup` with roving tabindex and arrow keys; the pill slides over 200 ms; a value matching no option shows no pill |
| `NumberField` | `value`, `min`/`max`/`step`/`precision`, `unit`, `label` (scrubbable) or `ariaLabel` | mono value; ↑/↓ ±step, Shift ×10; `spinbutton` |
| `Slider` | `value`, `min`/`max`/`step`, `label`, `valueText` | native range; the accent fill comes from `--pct` |
| `Select` | native `<select>` props | chevron overlay; focus ring via border plus `--blue-soft` |
| `Toggle` | `checked`, `onChange`, `label`, `hideLabel` | `role="switch"`; off track uses `--ink-3` for ≥3:1 |
| `Field` / `Group` | label, hint and aside (mono) / eyebrow `h2` section | `htmlFor` wiring |
| `Card` | `title` (display serif `h2`), `eyebrow`, `action` | surface, hairline, `--shadow-1` |
| `Stat` | `label`, `value`, `unit`, `display`, `tone` | eyebrow over a mono (or serif) number |
| `EmptyState` | `title` (display), `body`, `action`, `icon` | one sentence plus one action |
| `Progress` | `done`, `total`, `phase`, `onCancel` | `progressbar`; indeterminate while `total = 0` |
| `Dropzone` | `accept`, `multiple`, `onFiles`, `title`, `hint`, `browseLabel`, `compact` | drag-over turns the border accent and the fill `--accent-soft`; keyboard path is the Browse button |
| `ConfirmDialog` | `open`, `title`, `body`, `confirmLabel`, `cancelLabel`, `danger` | native modal `<dialog>`; cancel is focused first |
| `Toaster` / `toast()` | `toast(msg, 'neutral' \| 'success' \| 'error')` | bottom-right on `--bg-inverse`; `role="status"`; 4 s (7 s for errors) |
| `Callout` | `tone` neutral/warning/danger/success | danger gets `role="alert"` |
| `FrameThumb` | `blob`, `index`, `aspect`, `selected`, `disabled`, `missing` | print look; selected has a 2px blue ring, disabled is 40% with strike, missing is hatched |

Domain components live with their step in `src/app/steps`: `SheetPreview` (SVG from `core/layout`), `CornerEditor`, the filmstrip and scrubber in `TimelineStep`, and the coverage bar in `ScanStep`.
