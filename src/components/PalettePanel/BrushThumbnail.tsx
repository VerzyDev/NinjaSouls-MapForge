import React from 'react';

import { LoadedSprite } from '~/domain/sprite';
import { TILE } from '~/components/MapCanvas/constants';
import { rasterizeLayout } from '~/usecase/spriteRaster';
import { BrushSpriteLayout } from '~/usecase/brushSprite';

interface BrushThumbnailProps {
  size: number;
  version: number;
  layout: BrushSpriteLayout | null;
  cache: Map<number, LoadedSprite>;
}

const BrushThumbnail = ({ layout, cache, version, size }: BrushThumbnailProps) => {
  const ref = React.useRef<HTMLCanvasElement>(null);
  const drawn = React.useRef<unknown[] | null>(null);

  React.useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const inputs = [layout, cache, size];
    if (drawn.current && inputs.every((v, i) => v === drawn.current?.[i])) return;
    const complete =
      !!layout &&
      layout.cells.every((c) => cache.has(c.spriteId) && (c.maskSpriteId == null || cache.has(c.maskSpriteId)));
    drawn.current = complete ? inputs : null;

    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || size;
    const cssH = canvas.clientHeight || size;
    const backingW = Math.max(1, Math.round(cssW * dpr));
    const backingH = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== backingW) canvas.width = backingW;
    if (canvas.height !== backingH) canvas.height = backingH;

    ctx.clearRect(0, 0, backingW, backingH);
    if (!layout) return;

    const off = rasterizeLayout(layout, cache, TILE);
    if (!off) return;
    const k = Math.max(4, Math.ceil(Math.max(backingW, backingH) / Math.max(off.width, off.height)));
    const pre = document.createElement('canvas');
    pre.width = off.width * k;
    pre.height = off.height * k;
    const pctx = pre.getContext('2d');
    if (!pctx) return;
    pctx.imageSmoothingEnabled = false;
    pctx.drawImage(off, 0, 0, pre.width, pre.height);

    const fit = Math.min(backingW / pre.width, backingH / pre.height);
    const dw = pre.width * fit;
    const dh = pre.height * fit;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(pre, (backingW - dw) / 2, (backingH - dh) / 2, dw, dh);
  }, [layout, cache, version, size]);

  return <canvas ref={ref} className="h-full w-full" />;
};

export default BrushThumbnail;
