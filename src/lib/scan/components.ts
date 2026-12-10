/** Connected components (8-connectivity) of the dark pixels of a binary image. */

export interface Blob {
  id: number;
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** Centroid in continuous coords (pixel centres at i + 0.5). */
  cx: number;
  cy: number;
}

export interface Components {
  blobs: Blob[];
  /** Per-pixel blob index into `blobs` (−1 = light). */
  labels: Int32Array;
  width: number;
  height: number;
}

export function connectedComponents(bin: Uint8Array, width: number, height: number): Components {
  const labels = new Int32Array(width * height).fill(-1);
  let parent = new Int32Array(1024);
  let next = 0;
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const union = (a: number, b: number): number => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return ra;
    if (ra < rb) {
      parent[rb] = ra;
      return ra;
    }
    parent[ra] = rb;
    return rb;
  };

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if (!bin[i]) continue;
      let l = -1;
      // Previously visited 8-neighbours: W, NW, N, NE.
      if (x > 0 && bin[i - 1]) l = labels[i - 1];
      if (y > 0) {
        const up = i - width;
        if (x > 0 && bin[up - 1]) l = l < 0 ? labels[up - 1] : union(l, labels[up - 1]);
        if (bin[up]) l = l < 0 ? labels[up] : union(l, labels[up]);
        if (x < width - 1 && bin[up + 1]) l = l < 0 ? labels[up + 1] : union(l, labels[up + 1]);
      }
      if (l < 0) {
        if (next === parent.length) {
          const p2 = new Int32Array(parent.length * 2);
          p2.set(parent);
          parent = p2;
        }
        parent[next] = next;
        l = next++;
      }
      labels[i] = l;
    }
  }

  // Compact roots → blob ids and accumulate stats.
  const rootToBlob = new Int32Array(next).fill(-1);
  const blobs: Blob[] = [];
  const sx: number[] = [];
  const sy: number[] = [];
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const l = labels[i];
      if (l < 0) continue;
      const r = find(l);
      let b = rootToBlob[r];
      if (b < 0) {
        b = blobs.length;
        rootToBlob[r] = b;
        blobs.push({ id: b, area: 0, minX: x, minY: y, maxX: x, maxY: y, cx: 0, cy: 0 });
        sx.push(0);
        sy.push(0);
      }
      labels[i] = b;
      const bl = blobs[b];
      bl.area++;
      if (x < bl.minX) bl.minX = x;
      if (x > bl.maxX) bl.maxX = x;
      if (y > bl.maxY) bl.maxY = y;
      sx[b] += x;
      sy[b] += y;
    }
  }
  for (const b of blobs) {
    b.cx = sx[b.id] / b.area + 0.5;
    b.cy = sy[b.id] / b.area + 0.5;
  }
  return { blobs, labels, width, height };
}

/** Uniform grid index of blob centroids for neighbourhood queries. */
export class BlobGrid {
  private cells = new Map<number, Blob[]>();
  constructor(
    blobs: Blob[],
    private cell: number,
  ) {
    for (const b of blobs) {
      const k = this.key(Math.floor(b.cx / cell), Math.floor(b.cy / cell));
      const arr = this.cells.get(k);
      if (arr) arr.push(b);
      else this.cells.set(k, [b]);
    }
  }
  private key(i: number, j: number): number {
    return (j + 1024) * 4096 + (i + 1024);
  }
  /** Blobs whose centroid lies within the axis-aligned box. */
  query(x0: number, y0: number, x1: number, y1: number): Blob[] {
    const out: Blob[] = [];
    const i0 = Math.floor(x0 / this.cell);
    const i1 = Math.floor(x1 / this.cell);
    const j0 = Math.floor(y0 / this.cell);
    const j1 = Math.floor(y1 / this.cell);
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const arr = this.cells.get(this.key(i, j));
        if (!arr) continue;
        for (const b of arr) if (b.cx >= x0 && b.cx <= x1 && b.cy >= y0 && b.cy <= y1) out.push(b);
      }
    return out;
  }
}
