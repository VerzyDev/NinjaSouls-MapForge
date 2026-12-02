export interface ReferenceGrid {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

const FLOOD_LIMIT = 250_000;

export function sampleReferenceGrid(img: HTMLImageElement, tilesWide: number): ReferenceGrid | null {
  if (!img.naturalWidth || !img.naturalHeight) return null;
  const w = Math.max(1, Math.round(tilesWide));
  const h = Math.max(1, Math.round((w * img.naturalHeight) / img.naturalWidth));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, w, h);
  return { w, h, data: ctx.getImageData(0, 0, w, h).data };
}

const matches = (data: Uint8ClampedArray, a: number, b: number, limit: number) => {
  if (data[a + 3] < 8 || data[b + 3] < 8) return data[a + 3] < 8 && data[b + 3] < 8;
  const dr = data[a] - data[b];
  const dg = data[a + 1] - data[b + 1];
  const db = data[a + 2] - data[b + 2];
  return dr * dr + dg * dg + db * db <= limit;
};

export interface FloodOptions {
  tolerance: number;
  contiguous: boolean;
  blocked?: Uint8Array | null;
  bounds?: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

const isBlocked = (blocked: Uint8Array | null | undefined, cell: number) =>
  blocked != null && (blocked[cell >> 3] & (1 << (cell & 7))) !== 0;

export function floodImage(grid: ReferenceGrid, seedX: number, seedY: number, opts: FloodOptions): { x: number; y: number }[] {
  const { w, h, data } = grid;
  if (seedX < 0 || seedY < 0 || seedX >= w || seedY >= h) return [];
  const reach = (opts.tolerance / 100) * 441;
  const limit = reach * reach;
  const start = seedY * w + seedX;
  if (isBlocked(opts.blocked, start)) return [];
  const seed = start * 4;
  const found: { x: number; y: number }[] = [];
  const minX = Math.max(0, opts.bounds?.minX ?? 0);
  const minY = Math.max(0, opts.bounds?.minY ?? 0);
  const maxX = Math.min(w - 1, opts.bounds?.maxX ?? w - 1);
  const maxY = Math.min(h - 1, opts.bounds?.maxY ?? h - 1);

  if (!opts.contiguous) {
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const cell = y * w + x;
        if (!isBlocked(opts.blocked, cell) && matches(data, seed, cell * 4, limit)) found.push({ x, y });
      }
    }
    return found;
  }

  const seen = new Uint8Array(w * h);
  const queue: number[] = [start];
  seen[start] = 1;
  while (queue.length > 0 && found.length < FLOOD_LIMIT) {
    const cell = queue.pop()!;
    const cx = cell % w;
    const cy = (cell - cx) / w;
    found.push({ x: cx, y: cy });
    const neighbours = [
      cy > minY ? cell - w : -1,
      cx > minX ? cell - 1 : -1,
      cx < maxX ? cell + 1 : -1,
      cy < maxY ? cell + w : -1
    ];
    for (const next of neighbours) {
      if (next < 0 || seen[next]) continue;
      seen[next] = 1;
      if (!isBlocked(opts.blocked, next) && matches(data, seed, next * 4, limit)) queue.push(next);
    }
  }
  return found;
}
