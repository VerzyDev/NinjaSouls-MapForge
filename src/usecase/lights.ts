import { Thing } from '~/domain/thing';
import { ChunkTiles } from '~/domain/map';
import { TILE } from '~/components/MapCanvas/constants';

export const MAX_LIGHT_INTENSITY = 8;
export const LIGHT_AMBIENT = 50 / 255;

const EMPTY = new Float32Array(0);
const cache = new WeakMap<ChunkTiles, { items: Map<number, Thing>; data: Float32Array }>();
const groundCache = new WeakMap<ChunkTiles, { items: Map<number, Thing>; tiles: Set<number> }>();

export function groundTiles(ct: ChunkTiles, items: Map<number, Thing>): Set<number> {
  const cached = groundCache.get(ct);
  if (cached && cached.items === items) return cached.tiles;
  const tiles = new Set<number>();
  for (let i = 0; i < ct.tileX.length; i++) {
    for (let ii = ct.itemOffset[i]; ii < ct.itemOffset[i + 1]; ii++) {
      if (items.get(ct.clientIds[ii])?.isGround) {
        tiles.add(ct.tileX[i] * 65536 + ct.tileY[i]);
        break;
      }
    }
  }
  groundCache.set(ct, { items, tiles });
  return tiles;
}

export function eightBitColor(color: number): [number, number, number] {
  const c = color > 215 ? 0 : color;
  return [(Math.floor(c / 36) % 6) / 5, (Math.floor(c / 6) % 6) / 5, (c % 6) / 5];
}

export function chunkLights(ct: ChunkTiles, items: Map<number, Thing>): Float32Array {
  const cached = cache.get(ct);
  if (cached && cached.items === items) return cached.data;
  const out: number[] = [];
  for (let i = 0; i < ct.tileX.length; i++) {
    for (let ii = ct.itemOffset[i]; ii < ct.itemOffset[i + 1]; ii++) {
      const thing = items.get(ct.clientIds[ii]);
      if (!thing?.hasLight || !thing.lightLevel) continue;
      const [r, g, b] = eightBitColor(thing.lightColor ?? 0);
      out.push(
        ct.tileX[i] * TILE + TILE / 2,
        ct.tileY[i] * TILE + TILE / 2,
        Math.min(thing.lightLevel, MAX_LIGHT_INTENSITY),
        r,
        g,
        b
      );
    }
  }
  const data = out.length > 0 ? new Float32Array(out) : EMPTY;
  cache.set(ct, { items, data });
  return data;
}
