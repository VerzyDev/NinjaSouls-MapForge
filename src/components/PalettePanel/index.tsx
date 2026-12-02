import React from 'react';
import { X, FolderOpen } from 'lucide-react';

import { Town } from '~/domain/map';
import { cn } from '~/usecase/classNames';
import { MapSpawns } from '~/domain/creature';
import { LoadedSprite } from '~/domain/sprite';
import { loadSprites, syncSpriteCache } from '~/adapter/sprites';
import { House, MapHouses } from '~/domain/house';
import { MapCustomZones } from '~/domain/customZone';
import { Hint } from '~/components/commons/ui/tooltip';
import { useTool } from '~/usecase/context/ToolContext';
import { TILE } from '~/components/MapCanvas/constants';
import { rasterizeLayout } from '~/usecase/spriteRaster';
import { Waypoint, MapWaypoints } from '~/domain/waypoint';
import { getSetting, setSetting } from '~/adapter/settings';
import { mapClientIds, LoadedAssets } from '~/adapter/assets';
import { DragHandleProps } from '~/components/Dock/DockablePanel';
import { useAssetsBundle } from '~/usecase/context/AssetsContext';
import { brushSpriteLayout, BrushSpriteLayout, resolveBrushThing } from '~/usecase/brushSprite';
import { Select, SelectItem, SelectValue, SelectContent, SelectTrigger } from '~/components/commons/ui/select';
import { PaletteData, PaletteBrush, emptyPalette, PaletteTileset, PaletteCategoryId, PALETTE_CATEGORIES } from '~/domain/palette';

import ZonesList from './ZonesList';
import HousesList from './HousesList';
import GeneratorView from './GeneratorView';
import PaletteSearch from './PaletteSearch';
import WaypointsList from './WaypointsList';
import BrushThumbnail from './BrushThumbnail';
import DoodadThickness from './DoodadThickness';
import { useGridWindow } from './useGridWindow';

const CELL_SIZE = TILE;
const GRID_MIN_CELL = 36;
const GRID_GAP = 4;
const GRID_PAD = 8;
const PREFETCH_ROWS = 6;

interface PalettePanelProps {
  panelId: string;
  primary?: boolean;
  onClose?: () => void;
  dragHandle?: DragHandleProps;
  waypoints: MapWaypoints | null;
  houses: MapHouses | null;
  towns: Town[];
  onAddWaypoint: () => void;
  onGotoWaypoint: (wp: Waypoint) => void;
  onEditWaypoints: (next: MapWaypoints) => void;
  onCopyWaypointPosition: (wp: Waypoint) => void;
  onEditHouses: (next: MapHouses) => void;
  onGotoHouse: (house: House) => void;
  customZones: MapCustomZones | null;
  huntZones: MapCustomZones | null;
  spawns: MapSpawns | null;
  onEditCustomZones: (next: MapCustomZones) => void;
  onGotoZone: (id: number) => void;
  onGotoHuntZone: (id: number) => void;
  onEditHuntZones: (next: MapCustomZones) => void;
  creatureTilesets?: PaletteTileset[];
  creatureNeedsPicker?: boolean;
  onPickCreatureDir?: () => void;
}

interface PendingReveal {
  category: PaletteCategoryId;
  tilesetName: string;
  key: string;
}

interface Tile {
  brush: PaletteBrush;
  layout: BrushSpriteLayout | null;
}

const SHARED_SPRITE_CACHE = new Map<number, LoadedSprite>();
const SHARED_SERVER_TO_CLIENT = new Map<number, number>();
const SHARED_INFLIGHT_SPRITES = new Set<number>();

const PalettePanel = ({
  panelId,
  primary,
  onClose,
  dragHandle,
  waypoints,
  houses,
  towns,
  onAddWaypoint,
  onGotoWaypoint,
  onEditWaypoints,
  onCopyWaypointPosition,
  onEditHouses,
  onGotoHouse,
  customZones,
  huntZones,
  spawns,
  onEditCustomZones,
  onGotoZone,
  onGotoHuntZone,
  onEditHuntZones,
  creatureTilesets,
  creatureNeedsPicker,
  onPickCreatureDir
}: PalettePanelProps) => {
  const { assets, palette, paletteError, retryAssets } = useAssetsBundle();
  const { reveal, selectBrush, setSecondaryTile, paletteCategory, registerPalette, unregisterPalette, shouldHandleReveal } =
    useTool();

  const data = React.useMemo<PaletteData>(() => {
    const base = { ...emptyPalette(), ...(palette ?? {}) };
    if (!creatureTilesets || creatureTilesets.length === 0) return base;
    return { ...base, creature: creatureTilesets };
  }, [palette, creatureTilesets]);
  const items = React.useMemo<LoadedAssets['items']>(() => assets?.items ?? new Map(), [assets]);
  const outfits = React.useMemo<LoadedAssets['outfits']>(() => assets?.outfits ?? new Map(), [assets]);
  const sprPath = assets?.sprPath ?? '';
  const transparency = assets?.transparency ?? false;

  const spriteCache = React.useRef(SHARED_SPRITE_CACHE);
  const serverToClient = React.useRef(SHARED_SERVER_TO_CLIENT);
  const inflightSprites = React.useRef(SHARED_INFLIGHT_SPRITES);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const pending = React.useRef<PendingReveal | null>(null);

  const [category, setCategory] = React.useState<PaletteCategoryId>('terrain');
  const restoredRef = React.useRef(false);
  const [tilesetName, setTilesetName] = React.useState<string>('');
  const [selectedKey, setSelectedKey] = React.useState<string | null>(null);
  const [scrollKey, setScrollKey] = React.useState<string | null>(null);
  const [tiles, setTiles] = React.useState<Tile[]>([]);
  const [query, setQuery] = React.useState('');
  const [renderVersion, setRenderVersion] = React.useState(0);

  const grid = useGridWindow(scrollRef, tiles.length, {
    minCell: GRID_MIN_CELL,
    gap: GRID_GAP,
    pad: GRID_PAD
  });

  const tilesets = data[category] ?? [];
  const current = React.useMemo(
    () => tilesets.find((t) => t.name === tilesetName) ?? tilesets[0] ?? null,
    [tilesets, tilesetName]
  );

  const sourceBrushes = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return current?.brushes ?? [];
    const seen = new Set<string>();
    const out: PaletteBrush[] = [];
    for (const ts of tilesets) {
      for (const brush of ts.brushes) {
        if (seen.has(brush.key) || !brush.name.toLowerCase().includes(q)) continue;
        seen.add(brush.key);
        out.push(brush);
      }
    }
    return out;
  }, [query, tilesets, current]);

  React.useEffect(() => {
    getSetting<PaletteCategoryId | null>(`paletteCategory:${panelId}`, null)
      .then((saved) => {
        if (saved && PALETTE_CATEGORIES.some((c) => c.id === saved)) setCategory(saved);
      })
      .catch(() => void 0)
      .finally(() => {
        restoredRef.current = true;
      });
  }, [panelId]);

  React.useEffect(() => {
    if (!restoredRef.current) return;
    setSetting(`paletteCategory:${panelId}`, category).catch(() => void 0);
  }, [category, panelId]);

  React.useEffect(() => {
    if (pending.current?.category === category) return;
    setTilesetName(data[category]?.[0]?.name ?? '');
  }, [category, data]);

  React.useEffect(() => {
    if (!primary || !paletteCategory) return;
    setCategory(paletteCategory.category);
  }, [paletteCategory?.nonce]);

  React.useEffect(() => {
    registerPalette(panelId, category);
  }, [panelId, category, registerPalette]);

  React.useEffect(() => () => unregisterPalette(panelId), [panelId, unregisterPalette]);

  React.useEffect(() => {
    if (!reveal || !shouldHandleReveal(panelId)) return;
    if (reveal.category === 'houses') {
      setCategory('houses');
      return;
    }
    const order = [reveal.category, ...PALETTE_CATEGORIES.map((c) => c.id).filter((id) => id !== reveal.category)];
    const match = (b: PaletteBrush) => (reveal.name != null ? b.name === reveal.name : b.lookServerId === reveal.serverId);
    for (const cat of order) {
      const ts = data[cat]?.find((t) => t.brushes.some(match));
      const brush = ts?.brushes.find(match);
      if (ts && brush) {
        pending.current = { category: cat, tilesetName: ts.name, key: brush.key };
        setQuery('');
        setCategory(cat);
        setTilesetName(ts.name);
        return;
      }
    }
  }, [reveal?.nonce]);

  React.useEffect(() => {
    const pend = pending.current;
    if (!pend || current?.name !== pend.tilesetName) return;
    pending.current = null;
    if (!sourceBrushes.some((b) => b.key === pend.key)) return;
    setSelectedKey(pend.key);
    setScrollKey(pend.key);
  }, [sourceBrushes, current, reveal?.nonce]);

  React.useLayoutEffect(() => {
    if (!scrollKey) return;
    const idx = tiles.findIndex((t) => t.brush.key === scrollKey);
    if (idx < 0) return;
    grid.scrollToIndex(idx);
    setScrollKey(null);
  }, [scrollKey, tiles, grid.scrollToIndex]);

  React.useEffect(() => {
    let cancelled = false;
    const brushes = sourceBrushes;
    setTiles(brushes.map((brush) => ({ brush, layout: null })));
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    if (brushes.length === 0) return;

    (async () => {
      const needed = [
        ...new Set(
          brushes
            .filter((b) => b.kind !== 'creature')
            .flatMap((b) => [b.lookServerId, b.paintServerId])
            .filter((id): id is number => id != null)
            .filter((id) => {
              const cached = serverToClient.current.get(id);
              return cached === undefined || cached === 0;
            })
        )
      ];
      if (needed.length > 0) {
        const clientIds = await mapClientIds(needed);
        needed.forEach((sid, i) => {
          const cid = clientIds[i] ?? 0;
          if (cid !== 0) serverToClient.current.set(sid, cid);
        });
      }
      if (cancelled) return;

      const resolved: Tile[] = brushes.map((brush) => {
        const thing = resolveBrushThing(brush, items, outfits, serverToClient.current);
        const colors =
          brush.kind === 'creature' && brush.creature
            ? {
                head: brush.creature.head ?? 0,
                body: brush.creature.body ?? 0,
                legs: brush.creature.legs ?? 0,
                feet: brush.creature.feet ?? 0
              }
            : undefined;
        return { brush, layout: thing ? brushSpriteLayout(thing, brush.kind === 'creature', colors) : null };
      });
      setTiles(resolved);
    })();

    return () => {
      cancelled = true;
    };
  }, [sourceBrushes, items, outfits]);

  const prefetch = grid.cols * PREFETCH_ROWS;
  const loadStart = Math.max(0, grid.start - prefetch);
  const loadEnd = Math.min(tiles.length, grid.end + prefetch);

  React.useEffect(() => {
    if (!sprPath) return;
    const cache = spriteCache.current;
    syncSpriteCache(cache);
    const inflight = inflightSprites.current;
    const spriteIds = new Set<number>();
    const want = (id: number) => {
      if (id > 0 && !cache.has(id) && !inflight.has(id)) spriteIds.add(id);
    };
    for (let i = loadStart; i < loadEnd; i++) {
      const layout = tiles[i]?.layout;
      if (!layout) continue;
      for (const cell of layout.cells) {
        want(cell.spriteId);
        if (cell.maskSpriteId != null) want(cell.maskSpriteId);
      }
    }
    if (spriteIds.size === 0) return;
    const ids = [...spriteIds];
    ids.forEach((id) => inflight.add(id));
    loadSprites(sprPath, ids, transparency, cache)
      .then((loaded) => {
        if (loaded) setRenderVersion((v) => v + 1);
      })
      .catch((e) => console.error('palette sprite load failed', e))
      .finally(() => ids.forEach((id) => inflight.delete(id)));
  }, [tiles, loadStart, loadEnd, sprPath, transparency]);

  function handleSelect(tile: Tile) {
    scrollRef.current?.focus({ preventScroll: true });
    if (tile.brush.key === selectedKey) {
      setSelectedKey(null);
      selectBrush(null);
      return;
    }
    applyBrush(tile);
  }

  const ARROW_STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -grid.cols, ArrowDown: grid.cols };

  function handleGridKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const step = ARROW_STEPS[e.key];
    if (step === undefined || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (tiles.length === 0) return;
    const idx = tiles.findIndex((t) => t.brush.key === selectedKey);
    const next = idx < 0 ? 0 : Math.min(tiles.length - 1, Math.max(0, idx + step));
    if (next === idx) return;
    applyBrush(tiles[next]);
    grid.revealIndex(next);
  }

  function applyBrush(tile: Tile) {
    const brush = tile.brush;
    setSelectedKey(brush.key);
    if (brush.kind === 'creature') {
      selectBrush({
        key: brush.key,
        name: brush.name,
        kind: brush.kind,
        isGround: false,
        lookType: brush.lookType,
        isNpc: brush.isNpc,
        head: brush.creature?.head,
        body: brush.creature?.body,
        legs: brush.creature?.legs,
        feet: brush.creature?.feet
      });
      return;
    }
    const serverId = brush.paintServerId ?? brush.lookServerId;
    const clientId = serverId != null ? serverToClient.current.get(serverId) : undefined;
    const isGround = clientId ? (items.get(clientId)?.isGround ?? false) : false;
    const preview = rasterizeLayout(tile.layout, spriteCache.current, CELL_SIZE)?.toDataURL();
    selectBrush({
      key: brush.key,
      name: brush.name,
      kind: brush.kind,
      serverId,
      isGround,
      cols: tile.layout?.cols,
      rows: tile.layout?.rows,
      preview: preview ?? undefined
    });
  }

  function handleSecondary(tile: Tile) {
    const brush = tile.brush;
    if (brush.kind === 'creature') {
      if (brush.lookType == null) return;
      setSecondaryTile({
        key: brush.key,
        name: brush.name,
        kind: brush.kind,
        serverId: 0,
        paintId: 0,
        lookType: brush.lookType,
        isNpc: brush.isNpc,
        head: brush.creature?.head,
        body: brush.creature?.body,
        legs: brush.creature?.legs,
        feet: brush.creature?.feet
      });
      return;
    }
    const serverId = brush.lookServerId ?? brush.paintServerId;
    if (serverId == null) return;
    setSecondaryTile({
      key: brush.key,
      name: brush.name,
      kind: brush.kind,
      serverId,
      paintId: brush.paintServerId ?? serverId
    });
  }

  const isWaypoints = category === 'waypoints';
  const isHouses = category === 'houses';
  const isCreature = category === 'creature';
  const isZones = category === 'zones';
  const isGenerator = category === 'generator';
  const isList = isWaypoints || isHouses || isZones || isGenerator;

  React.useEffect(() => {
    setQuery('');
  }, [category]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-lg bg-card shadow-island">
      <div
        ref={dragHandle?.ref}
        {...dragHandle?.attributes}
        {...dragHandle?.listeners}
        className={cn(
          'flex h-7 flex-shrink-0 items-center border-b border-border/50 bg-secondary/80 px-3',
          dragHandle?.className
        )}
      >
        <h2 className="text-xs font-semibold uppercase tracking-wide text-foreground">Palette</h2>
        {isCreature && onPickCreatureDir && (
          <Hint side="bottom" label="Select creature data folder">
            <button
              onClick={onPickCreatureDir}
              className="ml-2 flex h-5 items-center gap-1 rounded border border-border/50 bg-card/60 px-1.5 text-[10px] text-muted-foreground transition-colors hover:bg-item-hover hover:text-foreground"
            >
              <FolderOpen className="h-3 w-3" />
              Data
            </button>
          </Hint>
        )}
        <span className="ml-auto font-mono text-[10px] text-muted-foreground">
          {isWaypoints
            ? (waypoints?.list.length ?? 0)
            : isHouses
              ? (houses?.list.length ?? 0)
              : isZones
                ? (customZones?.list.length ?? 0)
                : tiles.length}
        </span>
        {onClose && (
          <Hint side="bottom" label="Close palette">
            <button
              onClick={onClose}
              className="ml-2 flex h-5 w-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-item-hover hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </Hint>
        )}
      </div>

      <div className="flex flex-shrink-0 flex-col gap-2 border-b border-border/50 p-2">
        <Select value={category} onValueChange={(v) => setCategory(v as PaletteCategoryId)}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PALETTE_CATEGORIES.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {!isList && (
          <div className="flex flex-col gap-1">
            <span className="px-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">Tileset</span>
            <Select value={current?.name ?? ''} onValueChange={setTilesetName} disabled={tilesets.length === 0}>
              <SelectTrigger>
                <SelectValue placeholder="No tilesets" />
              </SelectTrigger>
              <SelectContent>
                {tilesets.map((t) => (
                  <SelectItem key={t.name} value={t.name}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {!isList && <PaletteSearch value={query} onChange={setQuery} placeholder="Search..." />}

        {category === 'doodad' && <DoodadThickness />}
      </div>

      {isWaypoints ? (
        <WaypointsList
          waypoints={waypoints}
          onAdd={onAddWaypoint}
          onGoto={onGotoWaypoint}
          onEdit={onEditWaypoints}
          onCopyPosition={onCopyWaypointPosition}
        />
      ) : isHouses ? (
        <HousesList towns={towns} houses={houses} onGoto={onGotoHouse} onEdit={onEditHouses} />
      ) : isZones ? (
        <ZonesList zones={customZones} onGoto={onGotoZone} onEdit={onEditCustomZones} />
      ) : isGenerator ? (
        <GeneratorView
          spawns={spawns}
          huntZones={huntZones}
          onEditHuntZones={onEditHuntZones}
          onGotoHuntZone={onGotoHuntZone}
          creatureTilesets={creatureTilesets}
        />
      ) : (
        <div
          tabIndex={-1}
          ref={scrollRef}
          data-palette-grid
          onKeyDown={handleGridKeyDown}
          className="min-h-0 flex-1 overflow-y-auto p-2 outline-none"
        >
          {tiles.length === 0 ? (
            !palette || !assets ? (
              <div className="flex flex-col gap-2 px-3 py-6 text-center text-xs text-muted-foreground">
                <span>{!assets ? 'Assets are not loaded.' : 'Palette data failed to load.'}</span>
                {paletteError && (
                  <pre className="whitespace-pre-wrap break-words text-left font-mono text-[10px] text-destructive">
                    {paletteError}
                  </pre>
                )}
                <button
                  onClick={retryAssets}
                  className="mx-auto rounded border border-border/50 bg-card/60 px-2 py-1 text-[10px] transition-colors hover:bg-item-hover hover:text-foreground"
                >
                  Retry
                </button>
              </div>
            ) : query.trim() ? (
              <div className="px-1 py-6 text-center text-xs text-muted-foreground">No matches.</div>
            ) : isCreature && creatureNeedsPicker ? (
              <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                No monster/npc folder for this map. Use <span className="text-foreground">Data</span> in the header to select it.
              </div>
            ) : (
              <div className="px-1 py-6 text-center text-xs text-muted-foreground">No brushes in this tileset.</div>
            )
          ) : (
            <div style={{ height: grid.totalH, position: 'relative' }}>
              <div
                style={{
                  transform: `translateY(${grid.startRow * grid.rowH}px)`,
                  display: 'grid',
                  gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))`,
                  gap: GRID_GAP
                }}
              >
                {tiles.slice(grid.start, grid.end).map((tile) => (
                  <Hint key={tile.brush.key} label={tile.brush.name}>
                    <button
                      tabIndex={-1}
                      data-brush-key={tile.brush.key}
                      onClick={() => handleSelect(tile)}
                      onMouseDown={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          handleSecondary(tile);
                        }
                      }}
                      className={cn(
                        'flex aspect-square items-center justify-center overflow-hidden rounded border bg-muted/40 transition-colors hover:bg-item-hover',
                        selectedKey === tile.brush.key ? 'border-primary bg-primary/15' : 'border-border/50'
                      )}
                    >
                      <BrushThumbnail size={CELL_SIZE} layout={tile.layout} version={renderVersion} cache={spriteCache.current} />
                    </button>
                  </Hint>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default PalettePanel;
