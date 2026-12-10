/**
 * Mixy copy deck — every user-facing string lives here so terms stay consistent.
 * Voice: a studio assistant. Short, concrete, craft vocabulary (on twos, hold, sheet, cell).
 * Errors follow: what happened → what to do next. CTAs start with a verb.
 *
 * Glossary (use these words, never synonyms):
 *   footage  – the source video          frame   – one sampled still (0-based index, shown 1-based)
 *   sheet    – one printed page          cell    – one frame's box on a sheet
 *   scan     – a scanned/photographed page  drawing – a frame recovered from a scan
 *   hold     – output frames a drawing stays on screen (×2 = on twos)
 */
export const STEP_COPY = {
  footage: {
    label: 'Footage',
    title: 'Footage',
    lede: 'Start with the clip you want to draw over. It stays on this computer.',
  },
  frames: {
    label: 'Frames',
    title: 'Frames',
    lede: 'Choose how many stills to pull from the clip. Each one becomes a cell you draw on.',
  },
  sheets: {
    label: 'Sheets',
    title: 'Sheets',
    lede: 'Lay frames out on paper, then print. Corner markers let Mixy find every cell in your scans later.',
  },
  scan: {
    label: 'Scan',
    title: 'Scan',
    lede: 'Scan or photograph your finished sheets, in any order and any way up. Mixy finds each drawing.',
  },
  timeline: {
    label: 'Timeline',
    title: 'Timeline',
    lede: 'Play your drawings back. Change holds, skip frames or reorder them until the motion feels right.',
  },
  export: {
    label: 'Export',
    title: 'Export',
    lede: 'Render a video, save every drawing as an image, or both.',
  },
} as const;

export const COPY = {
  footage: {
    dropTitle: 'Drop a video, or browse',
    dropHint: 'MP4, MOV or WebM. Nothing is uploaded.',
    browse: 'Browse files',
    replace: 'Replace video',
    reading: 'Reading video…',
    probeError: "Couldn't read this video. Try an MP4 or WebM file, or re-export it from your editor.",
    notVideo: "That isn't a video file. Drop an MP4, MOV or WebM.",
    missingBlob: 'The original video isn’t stored in this project. Drop it again to keep extracting frames.',
    trim: 'Trim',
    trimHint: 'Only this range is sampled.',
    next: 'Choose frames',
  },
  frames: {
    emptyTitle: 'No footage yet',
    emptyBody: 'Add a video first. Frames are sampled from it.',
    emptyAction: 'Add footage',
    onTwos: '12 fps = animating on twos, the standard for rotoscope and mixed media.',
    extract: 'Extract frames',
    reextract: 'Extract again',
    cancel: 'Cancel',
    stale: 'Settings changed since the last extract. Extract again to update the frames.',
    cancelled: 'Extraction cancelled. The frames you already had are unchanged.',
    failed: (msg: string) => `Couldn’t extract frames: ${msg}. Try a lower max size, or re-export the video as MP4.`,
    done: (n: number) => `${n} frames ready`,
    gridEmptyTitle: 'Frames appear here',
    gridEmptyBody: 'Pick a frame rate or count, then extract.',
    next: 'Lay out sheets',
  },
  sheets: {
    emptyTitle: 'No frames to print',
    emptyBody: 'Extract frames first. Sheets print one cell per frame.',
    emptyAction: 'Go to Frames',
    download: 'Download PDF',
    building: 'Building PDF…',
    downloaded: (n: number) => `PDF saved: ${n} ${n === 1 ? 'sheet' : 'sheets'}. Any print scale works: the corner markers handle it.`,
    failed: (msg: string) => `Couldn’t build the PDF: ${msg}. Try fewer frames per sheet, then download again.`,
    clamped: 'Too big for this grid. Using the largest size that fits.',
    printTip: 'Print on matte paper. Any scale works: the markers handle it.',
  },
  scan: {
    dropTitle: 'Drop scans or photos',
    dropHint: 'JPG, PNG or multi-page PDF. Any order, any way up.',
    browse: 'Browse scans',
    reading: 'Finding sheets…',
    ok: (sheet: number, total: number | null) => (total ? `Sheet ${sheet} of ${total}` : `Sheet ${sheet}`),
    noCode: 'Couldn’t read the code. Which sheet is this?',
    noSheet: 'No sheet found. Drag the four corner markers into place.',
    otherProject: 'This sheet is from another project. Its drawings weren’t added.',
    pickSheet: 'Pick sheet',
    placeCorners: 'Place corners',
    apply: 'Find drawings',
    removePage: 'Remove page',
    noPlan: 'This project has no sheet layout yet, so Mixy can’t place this page. Set up Sheets first.',
    failed: (msg: string) => `Couldn’t read these scans: ${msg}. Check they’re JPG, PNG or PDF, then try again.`,
    added: (n: number) => `${n} ${n === 1 ? 'drawing' : 'drawings'} recovered`,
    coverage: (got: number, total: number) => `${got} of ${total} frames recovered`,
    missing: (n: number, sheets: number[]) =>
      `${n} ${n === 1 ? 'frame' : 'frames'} still missing. Scan ${sheets.length === 1 ? 'sheet' : 'sheets'} ${listJoin(sheets)}.`,
    allIn: 'Every frame is in. On to the timeline.',
    emptyTitle: 'Waiting for your drawings',
    emptyBody: 'Print the sheets, draw on them, then scan them back in. Pages can come in any order.',
    cornerHelp: 'Drag each handle onto the centre of its corner marker. The solid square goes bottom-right.',
    next: 'Open timeline',
  },
  timeline: {
    emptyTitle: 'Nothing to play yet',
    emptyBody: 'Scan your drawn sheets. Each recovered drawing lands here.',
    emptyAction: 'Go to Scan',
    reset: 'Reset timeline',
    resetDone: 'Timeline reset to the default holds and order.',
    onion: 'Onion skin',
    loop: 'Loop',
    selectHint: 'Click to select. Shift-click for a range. Drag or Alt + ←/→ to reorder.',
    next: 'Export',
  },
  export: {
    emptyTitle: 'Nothing to export yet',
    emptyBody: 'Scan at least one drawing, then come back here.',
    emptyAction: 'Go to Scan',
    video: 'Video',
    frames: 'Frames',
    renderVideo: 'Render video',
    saveFolder: 'Save to folder…',
    downloadZip: 'Download .zip',
    both: 'Export both',
    videoDone: 'Video saved.',
    framesDone: (n: number) => `${n} frame files saved.`,
    failed: (what: string, msg: string) => `Couldn’t export the ${what}: ${msg}. Try a smaller size or another format.`,
    cancelled: 'Export cancelled.',
    noCodec: 'This browser can’t encode video. Try Chrome or Edge, or export frames instead.',
  },
  project: {
    untitled: 'Untitled project',
    new: 'New project',
    switch: 'Switch project',
    delete: 'Delete project',
    deleteTitle: (name: string) => `Delete “${name}”?`,
    deleteBody: 'Its video, frames and scans are removed from this browser. Printed sheets from it won’t scan into another project.',
    deleteConfirm: 'Delete project',
    deleteCancel: 'Keep project',
    deleted: (name: string) => `Deleted “${name}”.`,
    saved: 'Saved',
    saving: 'Saving…',
    saveError: 'Couldn’t save. Your browser may be out of storage. Free some space and keep this tab open.',
    rename: 'Rename project',
  },
  generic: {
    cancel: 'Cancel',
    notImplemented: 'This part of Mixy isn’t built yet. Add ?mock=1 to the URL to try the flow with sample data.',
  },
} as const;

export function listJoin(items: (string | number)[]): string {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
