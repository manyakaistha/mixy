# Mixy design system — "Paper & Ink"

Mixy is a studio tool for designers and animators. Its look should feel like the craft:
**cartridge paper, riso ink, a lightbox at night.** It should be calm and editorial, with one loud colour.

Tokens live in `src/styles/tokens.css`. Components must use tokens and never hard-code values.
Screenshots of every step (light, dark and 760px, from mock data, plus `real-*` from a true
end-to-end run) live in `docs/screenshots/`. The design and accessibility review log is in
`docs/screenshots/REVIEW.md`.

> **As built (supersedes the original spec where they differ):**
> - Light-theme `--accent` is `#cf4a22` (was `#e4572e`) so white text on primary buttons reaches 4.5:1. `--ink-3`, `--success`, `--warning` and `--danger` were also darkened for AA contrast.
> - Step titles are 64px display serif (was 34px). Upcoming steps use ink-2/ink-3 (was ink-4).
> - Steps are **never locked**. A step with missing inputs shows an empty state, so an old project can go straight to Scan.
> - Export has no inspector. Its settings live in the two cards.
> - Paper white and the player background are fixed colours, so paper reads as paper in both themes.
> - A custom grid is a toggle under the presets. A custom hold is the number field next to ×1/×2/×3.
> - Exports and PDF generation keep running when you leave their step. The rail shows a spinner on that step.

## Principles

1. **The work is the hero.** Frames, sheets and scans get the space and contrast. Chrome stays quiet: hairline borders, warm neutrals, no gradients on controls.
2. **One loud colour.** Riso vermilion (`--accent`) marks the primary action and the active step. Nothing else is red. Riso blue (`--blue`) is for selection and focus. Highlighter yellow (`--marker`) is for the playhead and "you are here".
3. **Editorial type.** Use Instrument Serif (`--font-display`) for step titles and big numbers. Use Inter for UI. Use JetBrains Mono for every number a user tunes (fps, mm, frame #, timecode).
4. **Physical metaphors, used lightly.** Sheets render as paper with `--shadow-paper`. Frame thumbnails look like prints with a 1px border and a mono frame number. Don't add skeuomorphic textures beyond the app-background grain.
5. **Always show the consequence.** Every setting shows its live result: sheet count, frame count, duration, cell size in mm. That number is the feedback.

## Tokens (summary)

| Group | Tokens |
|---|---|
| Surfaces | `--bg-app` (grain) · `--bg-surface` (panels) · `--bg-raised` (inputs, popovers) · `--bg-sunken` (wells, tracks, dropzones) |
| Ink | `--ink` · `--ink-2` · `--ink-3` (captions) · `--ink-4` (disabled) |
| Lines | `--line` (hairline) · `--line-strong` · `--line-ink` (selected/printed borders) |
| Accent | `--accent` / `-hover` / `-press` / `-soft` / `-ink` / `-text` |
| Status | `--success`, `--warning`, `--danger`, each with `-soft` |
| Type | `--text-2xs` 11 → `--text-5xl` 64 · display/ui/mono families |
| Space | 4px grid: `--space-1` 4 … `--space-16` 64 |
| Radius | `xs 4 · sm 6 · md 10 · lg 14 · xl 20 · pill` |
| Elevation | `--shadow-1` (resting) · `-2` (hover/popover) · `-3` (modal) · `--shadow-paper` (sheets) |
| Motion | `--dur-fast 120 · base 200 · slow 360`, `--ease-out`, `--ease-spring` (selection pops only) |

Themes: light by default, dark ("lightbox") via `prefers-color-scheme` or `data-theme="dark"` on `<html>`. Users can toggle, and the choice persists in localStorage.

## App shell

```
┌────────────┬──────────────────────────────────────────┬──────────────┐
│ MIXY  logo │  Step title (display serif, 34px)        │  Inspector   │
│            │  one-line explanation (ink-3)            │  (settings   │
│ ① Footage  │ ┌──────────────────────────────────────┐ │   for this   │
│ ② Frames   │ │                                      │ │   step)      │
│ ③ Sheets   │ │     canvas: the work for this step   │ │              │
│ ④ Scan     │ │                                      │ │  Live stats  │
│ ⑤ Timeline │ └──────────────────────────────────────┘ │  Primary CTA │
│ ⑥ Export   │                                          │              │
│ project ▾  │                                          │              │
└────────────┴──────────────────────────────────────────┴──────────────┘
```

- **Step rail** (`--rail-width`): numbered steps. Each shows a state: *upcoming* (ink-4), *current* (accent dot plus ink text), *done* (check, ink-2), or *needs attention* (warning dot). Steps after the current one are reachable only once their inputs exist. The project switcher and theme toggle sit at the bottom.
- **Canvas**: center column with generous padding (`--space-8`). The work sits on `--bg-app` grain.
- **Inspector** (`--inspector-width`): settings grouped under eyebrow labels. A sticky footer holds the live summary and the primary button.
- **Responsive**: under 1100px the inspector moves below the canvas. Under 760px the rail becomes a horizontal step bar at the top.

## The six steps

1. **Footage**: a big dropzone ("Drop a video, or browse"), then video preview, file meta (duration, resolution, fps), and a trim range.
2. **Frames**: sampling mode is a segmented control (`Frame rate | Frame count`). The fps field defaults to 12, with a hint saying "12 fps = animating on twos, the standard for rotoscope / mixed media". The frame count shows live. A thumbnail grid streams in as frames extract.
3. **Sheets**: paper (A4 default, then A3, A5, B5, Letter, Legal, Tabloid, Custom), orientation, frames per sheet (presets 4 / 6 / 8 / 9 / 12 / 16, plus custom cols×rows), and frame size (Auto = largest, or a mm value with a slider). Also gutter, source print mode (`Full | Faded | Outline | Blank`), faded opacity, and frame numbers. The canvas shows a true-proportion paper preview of the current sheet, with pager and zoom. The live stat reads "8 frames / sheet · 13 sheets · 94.5 × 53.1 mm". The CTA is **Download PDF**.
4. **Scan**: a dropzone that accepts images and multi-page PDFs. Each page becomes a card with a status: *Found sheet 3 of 13 ✓*, *Couldn't read code (pick sheet)*, or *No sheet found (place corners)*. Opening a card shows the warped crops. A manual corner editor lets the user drag 4 handles over the scan. The coverage bar shows which frames are recovered and which are missing.
5. **Timeline**: a filmstrip of recovered drawings. Each tile shows the frame number and its hold (×2). Click to select, shift-click for a range, then set the hold, enable/disable, or drag to reorder. Above the filmstrip is a player with a highlighter-yellow playhead, play/pause, loop, onion-skin toggle, and fps. Defaults: 24 fps, hold 2.
6. **Export**: two cards side by side, **Video** (MP4 / WebM, size presets, bitrate, fit, background, overlay on original footage) and **Frames** (PNG / JPEG / WebP, prefix, expand holds, "Save to folder…" or "Download .zip"). Each card has its own CTA and a progress bar. "Export both" sits below them.

## Components

| Component | Variants / notes |
|---|---|
| Button | `primary` (accent fill), `secondary` (surface + line-strong border), `ghost`, `danger`. Sizes sm 28 / md 36 / lg 44. Loading state shows a spinner and keeps the width. Icons are lucide-react at 16px. |
| IconButton | square, ghost by default, tooltip via `aria-label` + title |
| SegmentedControl | sunken track, raised pill for the selected option, 200ms slide. `role="radiogroup"`. |
| NumberField | mono value, unit suffix (`mm`, `fps`, `×`), stepper buttons, arrow keys ±1 and shift ±10, scrub by dragging the label |
| Slider | sunken 4px track, accent fill, 16px thumb with `--shadow-1`. Pairs with a NumberField. |
| Select | native `<select>` styled, for paper sizes |
| Toggle | pill switch, accent when on |
| Card / Panel | `--bg-surface`, hairline border, `--radius-lg`, `--shadow-1` |
| Dropzone | `--bg-sunken`, 1.5px dashed `--line-strong`, `--radius-xl`. On drag-over, the border turns accent and the background `--accent-soft`. |
| FrameThumb | print-like: 1px `--line` border on `--bg-raised` with a mono frame number. States: selected (2px `--blue` ring), disabled (40% opacity plus strike), missing (hatched sunken box). |
| Filmstrip | horizontally scrolling FrameThumbs, hold shown as a stretched width |
| SheetPreview | SVG drawn from `core/layout` at true proportions, wrapped in `--shadow-paper` |
| Progress | 4px track, accent fill, mono % and phase label |
| Toast | bottom-right, `--bg-inverse` / `--ink-inverse`, auto-dismiss 4s, `role="status"` |
| Stat | eyebrow label above a big mono or display number |
| EmptyState | display-serif line plus one ink-3 sentence plus one action |

## Copy voice

Speak like a studio assistant: short, concrete, and in the craft's vocabulary ("on twos", "hold", "sheet", "cell"). Every error says what happened and what to do next.
- "Couldn't read the code on this page. Which sheet is it?"
- "12 of 96 frames still missing. Scan sheets 3 and 7."

## Accessibility

- Text contrast is at least 4.5:1, and `--ink-3` is used only at 12px+ for non-essential text.
- Every interactive element is keyboard-reachable with a visible `--focus-ring`.
- Segmented controls use radiogroup semantics. The filmstrip is a listbox with arrow-key navigation.
- Respect `prefers-reduced-motion` (the tokens already zero the durations).
