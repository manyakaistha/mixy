/**
 * Tiny LRU of decoded ImageBitmaps keyed by frameIndex, so held/ping-ponged frames are decoded once.
 * Evicted and remaining bitmaps are closed (GPU/CPU memory is released immediately, not on GC).
 */
export class BitmapCache {
  private map = new Map<number, Promise<ImageBitmap>>();
  constructor(
    private readonly blobs: Map<number, Blob> | undefined,
    private readonly capacity = 4,
  ) {}

  has(index: number): boolean {
    return this.blobs?.has(index) ?? false;
  }

  /** Decoded bitmap for `index`, or null if there is no blob for it. */
  async get(index: number): Promise<ImageBitmap | null> {
    const blob = this.blobs?.get(index);
    if (!blob) return null;
    let p = this.map.get(index);
    if (p) {
      // refresh recency
      this.map.delete(index);
      this.map.set(index, p);
      return p;
    }
    p = createImageBitmap(blob);
    this.map.set(index, p);
    p.catch(() => this.map.delete(index));
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value as number;
      const old = this.map.get(oldest)!;
      this.map.delete(oldest);
      old.then((b) => b.close(), () => {});
    }
    return p;
  }

  close(): void {
    for (const p of this.map.values()) p.then((b) => b.close(), () => {});
    this.map.clear();
  }
}

export function abortError(): DOMException {
  return new DOMException('Export aborted', 'AbortError');
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}
