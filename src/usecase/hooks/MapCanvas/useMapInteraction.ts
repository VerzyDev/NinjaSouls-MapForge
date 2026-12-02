import React from 'react';
import { listen, emit as emitEvent } from '@tauri-apps/api/event';

import { MapHouses } from '~/domain/house';
import { isZoneTool } from '~/domain/tools';
import { ZONE_TOOL_FLAG } from '~/domain/zones';
import { loadSprites } from '~/adapter/sprites';
import { mapClientIds } from '~/adapter/assets';
import { generateApply } from '~/adapter/biomes';
import { brushForItem } from '~/adapter/palette';
import { matchKeybind } from '~/usecase/keybinds';
import { isWalkableTile, readWalkableMask } from '~/usecase/hunt/mask';
import { buildItemPreview } from '~/usecase/itemPreview';
import { planGeneration } from '~/lib/generator/generate';
import { formatPosition } from '~/usecase/positionFormat';
import { sendToReplaceList } from '~/adapter/replaceItem';
import { REPLACE_ITEM_EVENTS } from '~/domain/replaceItem';
import { Position, ChunkTiles, PreviewTile } from '~/domain/map';
import { MountainOptions, ResolvedMountain } from '~/domain/mountain';
import { GenPlan, ResolvedBiome, GenerateOptions } from '~/domain/biome';
import { ActiveBrush, PaletteBrush, ItemBrushKind } from '~/domain/palette';
import { MapSpawns, emptyMapSpawns, buildMapSpawns } from '~/domain/creature';
import { FloorRange, floorShift, selectionFloorBoxes } from '~/usecase/floors';
import { HuntArea, HuntMeta, HuntPreviewParams, HuntRescatterParams } from '~/usecase/context/ToolContext/types';
import {
  HuntRouteRender,
  buildLoops,
  buildRoute,
  nodePerArea,
  connectRoute,
  reachableFrom,
  keepMainAreas,
  insertionIndex
} from '~/lib/generator/huntRoute';
import { brushFootprint, clampBrushSize, BRUSH_SIZE_STEP } from '~/lib/brushFootprint';
import { floodImage, ReferenceGrid, sampleReferenceGrid } from '~/lib/reference/flood';
import { PEN_CURSOR, PEN_MOVE_CURSOR, PEN_CONVERT_CURSOR } from '~/usecase/penCursors';
import { PenHot, PenPoint, PenAnchor, pathTiles, sampleBezierPath } from '~/lib/pen/path';
import { TILE, CHUNK, SIZE_DRAG_PX, MOVE_THRESHOLD_SQ } from '~/components/MapCanvas/constants';
import { planMountain, mountainMargin, mountainHeights } from '~/lib/generator/generateMountain';
import {
  fillBoxes,
  fillLures,
  nodePerRoom,
  coverageMask,
  spreadPoints,
  createSpacing,
  scatterPoints,
  nearestWalkable,
  interleaveCounts,
  HUNT_SPAWN_RADIUS
} from '~/lib/generator/hunt';
import { waypointAt, MapWaypoints, emptyMapWaypoints, buildMapWaypoints } from '~/domain/waypoint';
import { addWaypoint, moveWaypoint, removeWaypoint, renameWaypoint, nextWaypointName } from '~/usecase/waypointEdits';
import {
  MapCustomZones,
  CustomZoneFile,
  customZoneById,
  paintCustomZone,
  toCustomZoneFile,
  customZoneIdsAt,
  polygonTiles,
  customZoneMatcher,
  fromCustomZoneFile,
  customZoneTilesOnFloor,
  connectedCustomZoneTiles,
  emptyMapCustomZones,
  paintCustomZoneFloors
} from '~/domain/customZone';
import {
  moveSpawn,
  placeSpawn,
  updateSpawn,
  setSpawnSize,
  moveCreature,
  placeCreature,
  removeSpawnAt,
  updateCreature,
  removeCreatures,
  removeCreatureAt,
  removeCreaturesOnTiles
} from '~/usecase/spawnEdits';
import {
  HoverInfo,
  HoverItem,
  SpawnForm,
  TileBrushRef,
  SelectedItem,
  CreatureForm,
  WaypointForm,
  MapCanvasInputs,
  ContextMenuState
} from '~/components/MapCanvas/types';
import {
  undoEdit,
  redoEdit,
  setHouse,
  eraseArea,
  paintZone,
  EditResult,
  eraseBrush,
  cycleDoodad,
  switchDoor,
  deleteItems,
  groundMask,
  paintTiles,
  PaintResult,
  floodRegion,
  floodWalkable,
  PaintOptions,
  EraseOptions,
  previewPaint,
  packChunkKey,
  moveSelection,
  copySelection,
  distinctItems,
  borderizeBrush,
  fetchMapChunks,
  pasteSelection,
  eraseDuplicates,
  eraseDuplicatesTiles,
  pushUndoSidecar,
  deleteSelection,
  attachUndoSidecar
} from '~/adapter/map';

import { MapScene, HuntSession } from './useMapScene';
import { MapCamera } from './useMapCamera';
import { SpriteAtlas } from './useSpriteAtlas';
import { ChunkTilesCache } from './useChunkTiles';
import { ChunkMeshCache } from './useChunkMeshes';
import { ClipboardGhostTile, buildSelectionGhost } from './meshBuilder';
import { Selection, BoxSelection, SelectionSnapshot } from './useSelection';

interface Sidecar {
  sel?: SelectionSnapshot;
  spawns?: MapSpawns;
  waypoints?: MapWaypoints;
  houses?: MapHouses;
  customZones?: CustomZoneFile;
  huntZones?: CustomZoneFile;
  pen?: PenAnchor[];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const MOUNTAIN_SCATTER_MARGIN = 1;

const EDIT_KEYBINDS = [
  'edit.fillSelection',
  'edit.redo',
  'edit.undo',
  'edit.copy',
  'edit.clearSelection',
  'edit.cut',
  'edit.paste',
  'edit.delete'
] as const;

const TILE_BRUSH_ORDER: ItemBrushKind[] = ['wall', 'carpet', 'table', 'doodad', 'door', 'ground'];

export interface InteractionDeps {
  canvasRef: React.RefObject<HTMLCanvasElement>;
  camera: MapCamera;
  inputs: React.MutableRefObject<MapCanvasInputs>;
  atlas: SpriteAtlas;
  tiles: ChunkTilesCache;
  meshes: ChunkMeshCache;
  selection: Selection;
  scene: MapScene;
}

const sharedClipboardCount = { current: 0 };
const sharedClipboardGhost = { current: null as ClipboardGhostTile[] | null };

export function useMapInteraction(deps: InteractionDeps) {
  const { canvasRef, camera, inputs, atlas, tiles, meshes, selection, scene } = deps;

  const [moving, setMoving] = React.useState(false);
  const [boxing, setBoxing] = React.useState(false);
  const [spaceHeld, setSpaceHeld] = React.useState(false);
  const spaceRef = React.useRef(false);
  spaceRef.current = spaceHeld;
  const [menu, setMenu] = React.useState<ContextMenuState | null>(null);
  const [gotoForm, setGotoForm] = React.useState<Position | null>(null);
  const [spawnForm, setSpawnForm] = React.useState<SpawnForm | null>(null);
  const [creatureForm, setCreatureForm] = React.useState<CreatureForm | null>(null);
  const [waypointForm, setWaypointForm] = React.useState<WaypointForm | null>(null);
  const clipboardCount = sharedClipboardCount;
  const clipboardGhostSource = sharedClipboardGhost;
  const sizeDrag = React.useRef<{ startX: number; startSize: number } | null>(null);
  const modalOpen = React.useRef(false);
  modalOpen.current = spawnForm !== null || creatureForm !== null || waypointForm !== null;

  function pushCompound(
    selBefore: SelectionSnapshot,
    opts: { hasItem?: boolean; spawnBefore?: MapSpawns | null; spawnAfter?: MapSpawns | null }
  ) {
    const before: Sidecar = { sel: selBefore };
    const after: Sidecar = { sel: selection.snapshot() };
    if (opts.spawnBefore) before.spawns = opts.spawnBefore;
    if (opts.spawnAfter) after.spawns = opts.spawnAfter;
    const b = JSON.stringify(before);
    const a = JSON.stringify(after);
    const mapId = inputs.current.map.id;
    if (opts.hasItem) void attachUndoSidecar(mapId, b, a);
    else void pushUndoSidecar(mapId, b, a);
  }

  function editSpawns(next: MapSpawns) {
    const before = inputs.current.spawns ?? emptyMapSpawns();
    inputs.current.onEditSpawns(next);
    void pushUndoSidecar(inputs.current.map.id, JSON.stringify({ spawns: before }), JSON.stringify({ spawns: next }));
  }

  function editWaypoints(next: MapWaypoints) {
    const before = inputs.current.waypoints ?? emptyMapWaypoints();
    inputs.current.onEditWaypoints(next);
    void pushUndoSidecar(inputs.current.map.id, JSON.stringify({ waypoints: before }), JSON.stringify({ waypoints: next }));
  }

  function applySidecar(json: string): boolean {
    if (!json) return false;
    let sc: Sidecar;
    try {
      sc = JSON.parse(json) as Sidecar;
    } catch {
      return false;
    }
    if (sc.spawns) inputs.current.onEditSpawns(buildMapSpawns(sc.spawns.areas ?? [], sc.spawns.placements ?? []));
    if (sc.waypoints) inputs.current.onEditWaypoints(buildMapWaypoints(sc.waypoints.list ?? []));
    if (sc.houses) inputs.current.onEditHouses(sc.houses);
    if (sc.customZones) inputs.current.onEditZoneLayer('server', fromCustomZoneFile(sc.customZones));
    if (sc.huntZones) inputs.current.onEditZoneLayer('hunt', fromCustomZoneFile(sc.huntZones));
    if (sc.sel) selection.restore(sc.sel);
    if (sc.pen !== undefined) {
      penDrag.current = null;
      if (sc.pen.length > 0) {
        penAnchors.current = clonePenAnchors(sc.pen);
        if (inputs.current.activeTool !== 'pen') inputs.current.onToolChange('pen');
        return true;
      }
      penAnchors.current = [];
    }
    return false;
  }

  const tileAt = (e: React.MouseEvent) => camera.tileUnderCursor(e, inputs.current.floorZ);
  const notifyEdit = (z: number) => inputs.current.onEdit?.(z);
  const emit = (message: string) => inputs.current.onStatus?.(message);

  const spawnCenterAt = (pos: Position): boolean => {
    const areas = inputs.current.spawns?.areasByZ.get(pos.z);
    return !!areas && areas.some((a) => a.x === pos.x && a.y === pos.y);
  };

  const creatureAt = (pos: Position): boolean => {
    const key = `${pos.z},${Math.floor(pos.x / CHUNK)},${Math.floor(pos.y / CHUNK)}`;
    const arr = inputs.current.spawns?.byChunk.get(key);
    return !!arr && arr.some((c) => c.x === pos.x && c.y === pos.y);
  };

  const creatureLookAt = (pos: Position): number => {
    const key = `${pos.z},${Math.floor(pos.x / CHUNK)},${Math.floor(pos.y / CHUNK)}`;
    const arr = inputs.current.spawns?.byChunk.get(key);
    return arr?.find((c) => c.x === pos.x && c.y === pos.y)?.lookType ?? 0;
  };

  const spawnRadiusAt = (pos: Position): number => {
    const areas = inputs.current.spawns?.areasByZ.get(pos.z);
    return areas?.find((a) => a.x === pos.x && a.y === pos.y)?.radius ?? 0;
  };

  const waypointHere = (pos: Position): boolean => {
    const wps = inputs.current.waypoints;
    return !!wps && inputs.current.showWaypoints && !!waypointAt(wps, pos.x, pos.y, pos.z);
  };

  function selectByPriority(pos: Position): boolean {
    if (spawnCenterAt(pos)) {
      selection.clear();
      selection.selectSpawn(pos);
      return true;
    }
    if (waypointHere(pos)) {
      selection.clear();
      selection.selectWaypoint(pos);
      return true;
    }
    if (creatureAt(pos)) {
      selection.clear();
      selection.selectCreature(pos);
      return true;
    }
    return false;
  }

  const creatureStroke = React.useRef<MapSpawns | null>(null);

  function applyCreatureAt(pos: Position) {
    const b = inputs.current.activeBrush;
    if (!b || b.kind !== 'creature' || !b.lookType) return;
    if (!beginStroke(pos)) return;
    const base = inputs.current.spawns ?? emptyMapSpawns();
    const look = {
      name: b.name,
      isNpc: !!b.isNpc,
      lookType: b.lookType,
      head: b.head ?? 0,
      body: b.body ?? 0,
      legs: b.legs ?? 0,
      feet: b.feet ?? 0
    };
    const { xs, ys } = strokeFootprint(pos);
    let next = base;
    for (let i = 0; i < xs.length; i++) {
      next = placeCreature(
        next,
        { x: xs[i], y: ys[i], z: pos.z },
        look,
        inputs.current.spawnTime,
        inputs.current.spawnRadius,
        inputs.current.autoCreateSpawn
      );
    }
    if (next !== base) inputs.current.onEditSpawns(next);
  }

  function beginCreatureStroke(e: React.MouseEvent) {
    creatureStroke.current = inputs.current.spawns ?? emptyMapSpawns();
    scene.lastPaintKey.current = null;
    applyCreatureAt(tileAt(e));
  }

  function finishCreatureStroke() {
    const before = creatureStroke.current;
    creatureStroke.current = null;
    scene.lastPaintKey.current = null;
    if (!before) return;
    const after = inputs.current.spawns ?? emptyMapSpawns();
    if (before !== after) {
      void pushUndoSidecar(inputs.current.map.id, JSON.stringify({ spawns: before }), JSON.stringify({ spawns: after }));
    }
  }

  const markerEraseStroke = React.useRef<MapSpawns | null>(null);
  const markerEraseFromBrush = React.useRef(false);

  function applyMarkerEraseAt(pos: Position) {
    if (!beginStroke(pos)) return;
    const base = inputs.current.spawns ?? emptyMapSpawns();
    let next = base;
    if (markerEraseFromBrush.current) {
      const { xs, ys } = strokeFootprint(pos);
      next = removeCreaturesOnTiles(next, pos.z, xs, ys);
    } else {
      if (inputs.current.eraseMonsters) next = removeCreatureAt(next, pos);
      if (inputs.current.eraseSpawns) next = removeSpawnAt(next, pos);
    }
    if (next !== base) inputs.current.onEditSpawns(next);
  }

  function beginMarkerEraseStroke(e: React.MouseEvent, fromBrush = false) {
    markerEraseFromBrush.current = fromBrush;
    markerEraseStroke.current = inputs.current.spawns ?? emptyMapSpawns();
    scene.lastPaintKey.current = null;
    applyMarkerEraseAt(tileAt(e));
  }

  function finishMarkerEraseStroke() {
    const before = markerEraseStroke.current;
    markerEraseStroke.current = null;
    scene.lastPaintKey.current = null;
    if (!before) return;
    const after = inputs.current.spawns ?? emptyMapSpawns();
    if (before !== after) {
      void pushUndoSidecar(inputs.current.map.id, JSON.stringify({ spawns: before }), JSON.stringify({ spawns: after }));
    }
  }

  function beginMarkerDrag(e: React.MouseEvent, pos: Position) {
    const kind = selection.spawn.current ? 'spawn' : selection.waypoint.current ? 'waypoint' : 'creature';
    const lookType = kind === 'creature' ? creatureLookAt(pos) : 0;
    const radius = kind === 'spawn' ? spawnRadiusAt(pos) : 0;
    scene.markerDrag.current = { kind, from: pos, lookType, radius, startX: e.clientX, startY: e.clientY, active: false };
    scene.markerDest.current = pos;
    const move = (ev: MouseEvent) => {
      const md = scene.markerDrag.current;
      if (!md) return;
      if (!md.active) {
        const dx = ev.clientX - md.startX;
        const dy = ev.clientY - md.startY;
        if (dx * dx + dy * dy > MOVE_THRESHOLD_SQ) {
          md.active = true;
          setMoving(true);
        }
      }
      if (md.active) scene.markerDest.current = tileFromClient(ev.clientX, ev.clientY);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      finishMarkerMove();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  function finishMarkerMove() {
    const md = scene.markerDrag.current;
    const dest = scene.markerDest.current;
    scene.markerDrag.current = null;
    scene.markerDest.current = null;
    if (!md) return;
    setMoving(false);
    if (!md.active || !dest || (dest.x === md.from.x && dest.y === md.from.y)) return;
    if (md.kind === 'waypoint') {
      const wps = inputs.current.waypoints ?? emptyMapWaypoints();
      const wp = waypointAt(wps, md.from.x, md.from.y, md.from.z);
      if (wp) {
        editWaypoints(moveWaypoint(wps, wp.name, dest));
        selection.selectWaypoint(dest);
      }
      return;
    }
    const selBefore = selection.snapshot();
    const base = inputs.current.spawns ?? emptyMapSpawns();
    const model = md.kind === 'creature' ? moveCreature(base, md.from, dest) : moveSpawn(base, md.from, dest);
    inputs.current.onEditSpawns(model);
    if (md.kind === 'creature') selection.selectCreature(dest);
    else selection.selectSpawn(dest);
    pushCompound(selBefore, { hasItem: false, spawnBefore: base, spawnAfter: model });
  }

  function tileFromClient(clientX: number, clientY: number): Position {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const z = camera.zoomRef.current;
    const wx = camera.ref.current.x + (clientX - rect.left) / z;
    const wy = camera.ref.current.y + (clientY - rect.top) / z;
    return { x: Math.floor(wx / TILE), y: Math.floor(wy / TILE), z: inputs.current.floorZ };
  }

  function beginSpawnResize(e: React.MouseEvent, handle: string) {
    e.preventDefault();
    e.stopPropagation();
    if (modalOpen.current) return;
    const center0 = selection.spawn.current;
    if (!center0) return;
    setMoving(true);
    const r0 = spawnRadiusAt(center0);
    const sx = handle.includes('w') ? -1 : handle.includes('e') ? 1 : 0;
    const sy = handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0;
    const ax = sx > 0 ? center0.x - r0 : sx < 0 ? center0.x + r0 : center0.x;
    const ay = sy > 0 ? center0.y - r0 : sy < 0 ? center0.y + r0 : center0.y;
    scene.spawnResize.current = { center: center0, radius: r0 };

    const move = (ev: MouseEvent) => {
      const t = tileFromClient(ev.clientX, ev.clientY);
      const dx = sx !== 0 ? Math.abs(t.x - ax) : 0;
      const dy = sy !== 0 ? Math.abs(t.y - ay) : 0;
      const r = Math.max(1, Math.round(Math.max(dx, dy) / 2));
      const cx = sx > 0 ? ax + r : sx < 0 ? ax - r : center0.x;
      const cy = sy > 0 ? ay + r : sy < 0 ? ay - r : center0.y;
      scene.spawnResize.current = { center: { x: cx, y: cy, z: center0.z }, radius: r };
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      const final = scene.spawnResize.current;
      scene.spawnResize.current = null;
      setMoving(false);
      if (!final) return;
      const moved = final.center.x !== center0.x || final.center.y !== center0.y;
      if (!moved && final.radius === r0) return;
      let base = inputs.current.spawns ?? emptyMapSpawns();
      if (moved) base = moveSpawn(base, center0, final.center);
      base = setSpawnSize(base, final.center, final.radius);
      editSpawns(base);
      selection.selectSpawn(final.center);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  function beginHuntAreaResize(e: React.MouseEvent, handle: string) {
    e.preventDefault();
    e.stopPropagation();
    if (modalOpen.current) return;
    const area0 = scene.huntArea.current;
    if (!area0) return;
    const hasW = handle.includes('w');
    const hasE = handle.includes('e');
    const hasN = handle.includes('n');
    const hasS = handle.includes('s');
    const move = (ev: MouseEvent) => {
      const t = tileFromClient(ev.clientX, ev.clientY);
      scene.huntArea.current = {
        minX: hasW ? Math.min(t.x, area0.maxX) : area0.minX,
        maxX: hasE ? Math.max(t.x, area0.minX) : area0.maxX,
        minY: hasN ? Math.min(t.y, area0.maxY) : area0.minY,
        maxY: hasS ? Math.max(t.y, area0.minY) : area0.maxY,
        z: area0.z
      };
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      const final = scene.huntArea.current;
      if (!final) return;
      inputs.current.onHuntArea(final);
      const changed =
        final.minX !== area0.minX || final.minY !== area0.minY || final.maxX !== area0.maxX || final.maxY !== area0.maxY;
      if (changed) {
        scene.huntRoute.current = null;
        scene.huntSession.current = null;
        inputs.current.onHuntMeta(null);
        emit(`Hunt area: ${final.maxX - final.minX + 1} x ${final.maxY - final.minY + 1}`);
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  function openSpawnProperties(center: Position) {
    const base = inputs.current.spawns;
    const area = base?.areasByZ.get(center.z)?.find((a) => a.x === center.x && a.y === center.y);
    if (!area) return;
    const member = base?.placements.find(
      (p) => p.z === center.z && Math.max(Math.abs(p.x - center.x), Math.abs(p.y - center.y)) <= area.radius
    );
    setSpawnForm({ x: center.x, y: center.y, z: center.z, radius: area.radius, spawntime: member?.spawntime ?? 60 });
    setMenu(null);
  }

  function submitSpawnForm(form: SpawnForm) {
    const base = inputs.current.spawns ?? emptyMapSpawns();
    editSpawns(updateSpawn(base, { x: form.x, y: form.y, z: form.z }, form.radius, form.spawntime));
    emit('Spawn updated');
    setSpawnForm(null);
  }

  function openCreatureProperties(pos: Position) {
    const key = `${pos.z},${Math.floor(pos.x / CHUNK)},${Math.floor(pos.y / CHUNK)}`;
    const c = inputs.current.spawns?.byChunk.get(key)?.find((p) => p.x === pos.x && p.y === pos.y);
    if (!c) return;
    setCreatureForm({ x: pos.x, y: pos.y, z: pos.z, name: c.name, spawntime: c.spawntime, direction: c.direction });
    setMenu(null);
  }

  function submitCreatureForm(form: CreatureForm) {
    const base = inputs.current.spawns ?? emptyMapSpawns();
    editSpawns(updateCreature(base, { x: form.x, y: form.y, z: form.z }, form.spawntime, form.direction));
    emit('Creature updated');
    setCreatureForm(null);
  }

  function openWaypointProperties(pos: Position) {
    const wp = inputs.current.waypoints ? waypointAt(inputs.current.waypoints, pos.x, pos.y, pos.z) : undefined;
    if (!wp) return;
    setWaypointForm({ x: pos.x, y: pos.y, z: pos.z, name: wp.name });
    setMenu(null);
  }

  function submitWaypointForm(form: WaypointForm) {
    const wps = inputs.current.waypoints ?? emptyMapWaypoints();
    const wp = waypointAt(wps, form.x, form.y, form.z);
    if (wp && form.name.trim() && form.name.trim() !== wp.name) {
      editWaypoints(renameWaypoint(wps, wp.name, form.name));
      emit(`Waypoint renamed to "${form.name.trim()}"`);
    }
    setWaypointForm(null);
  }

  function addWaypointHere(pos: Position) {
    const wps = inputs.current.waypoints ?? emptyMapWaypoints();
    const name = nextWaypointName(wps);
    editWaypoints(addWaypoint(wps, name, pos));
    selection.clear();
    selection.selectWaypoint(pos);
    emit(`Waypoint "${name}" added`);
    setMenu(null);
  }

  const previewKey = React.useRef<string | null>(null);
  const previewSeq = React.useRef(0);
  const previewBusy = React.useRef(false);
  const previewClientIds = React.useRef(new Map<number, number>());
  const PREVIEW_MARGIN = 4;
  const COARSE_PREVIEW_ZOOM = 0.25;

  function strokeFootprint(pos: Position): TileList {
    return brushFootprint(pos.x, pos.y, inputs.current.brushSize, inputs.current.brushShape);
  }

  function beginStroke(pos: Position): boolean {
    const key = `${pos.x},${pos.y},${pos.z}`;
    if (key === scene.lastPaintKey.current) return false;
    scene.lastPaintKey.current = key;
    return true;
  }

  function strokeStep(
    pos: Position,
    run: () => Promise<number[]>,
    opts: { label: string; area?: TileList; onTouched?: (touched: number[]) => void }
  ) {
    if (!beginStroke(pos)) return;
    run()
      .then((touched) => {
        if (touched.length === 0) {
          const { xs, ys } = opts.area ?? { xs: [pos.x], ys: [pos.y] };
          for (let i = 0; i < xs.length; i++) tiles.queueRefetch(xs[i], ys[i], pos.z);
        }
        for (const k of touched) tiles.queueRefetch((k >>> 16) * CHUNK, (k & 0xffff) * CHUNK, pos.z);
        opts.onTouched?.(touched);
        notifyEdit(pos.z);
      })
      .catch((err) => console.error(opts.label, err));
  }

  function paintAutomagic(brush: PaletteBrush) {
    return inputs.current.automagic && brush.kind !== 'rawItem';
  }

  function eraseOptions(): EraseOptions {
    return {
      automagic: inputs.current.automagic,
      groundOnly: inputs.current.eraserMode === 'ground',
      leaveUnique: inputs.current.eraserLeaveUnique
    };
  }

  const replaceAnchor = React.useRef<[number, number] | null>(null);

  function paintOptions(brush: ActiveBrush): PaintOptions {
    return {
      serverId: brush.serverId as number,
      isGround: brush.isGround,
      isDoodad: brush.kind === 'doodad',
      isRaw: brush.kind === 'rawItem',
      automagic: paintAutomagic(brush),
      brushName: brush.kind === 'doodad' || brush.kind === 'ground' ? brush.name : '',
      replace: replaceAnchor.current ?? undefined
    };
  }

  function paintAt(pos: Position) {
    const brush = inputs.current.activeBrush;
    if (!brush || brush.serverId == null) return;
    if (!beginStroke(pos)) return;
    const { xs, ys } = strokeFootprint(pos);
    paintTiles(inputs.current.map.id, pos.z, xs, ys, paintOptions(brush))
      .then((result) => {
        if (result.touched.length === 0) for (let i = 0; i < xs.length; i++) tiles.queueRefetch(xs[i], ys[i], pos.z);
        else applyPaintResult(result, pos.z);
        if (brush.kind === 'doodad' && pos.z > 0) {
          for (const k of result.touched) tiles.queueRefetch((k >>> 16) * CHUNK, (k & 0xffff) * CHUNK, pos.z - 1);
        }
      })
      .catch((err) => console.error('Failed to paint tile', err));
  }

  function visibleTileRect(): { minX: number; minY: number; maxX: number; maxY: number } | null {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const z = camera.zoomRef.current;
    const cam = camera.ref.current;
    return {
      minX: Math.floor(cam.x / TILE) - PREVIEW_MARGIN,
      minY: Math.floor(cam.y / TILE) - PREVIEW_MARGIN,
      maxX: Math.ceil((cam.x + canvas.clientWidth / z) / TILE) + PREVIEW_MARGIN,
      maxY: Math.ceil((cam.y + canvas.clientHeight / z) / TILE) + PREVIEW_MARGIN
    };
  }

  function boxTiles(bs: BoxSelection, clipToView = false, outlineOnly = false) {
    const left = Math.min(bs.startTile.x, bs.curTile.x);
    const right = Math.max(bs.startTile.x, bs.curTile.x);
    const top = Math.min(bs.startTile.y, bs.curTile.y);
    const bottom = Math.max(bs.startTile.y, bs.curTile.y);
    let minX = left;
    let maxX = right;
    let minY = top;
    let maxY = bottom;
    const view = clipToView ? visibleTileRect() : null;
    if (view) {
      minX = Math.max(minX, view.minX);
      minY = Math.max(minY, view.minY);
      maxX = Math.min(maxX, view.maxX);
      maxY = Math.min(maxY, view.maxY);
    }
    const xs: number[] = [];
    const ys: number[] = [];
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        if (outlineOnly && x !== left && x !== right && y !== top && y !== bottom) continue;
        xs.push(x);
        ys.push(y);
      }
    }
    return { xs, ys };
  }

  function brushDrawsOutline() {
    return inputs.current.activeBrush?.kind === 'wall';
  }

  function paintBox(bs: BoxSelection) {
    const brush = inputs.current.activeBrush;
    if (!brush || brush.serverId == null) return;
    const z = bs.startTile.z;
    const { xs, ys } = boxTiles(bs, false, brushDrawsOutline());
    paintTiles(inputs.current.map.id, z, xs, ys, paintOptions(brush))
      .then((result) => applyPaintResult(result, z))
      .catch((err) => {
        clearBoxPreview();
        console.error('Failed to paint box', err);
      });
  }

  function paintList(z: number, xs: number[], ys: number[]) {
    const brush = inputs.current.activeBrush;
    if (!brush || brush.serverId == null) return;
    paintTiles(inputs.current.map.id, z, xs, ys, paintOptions(brush))
      .then((result) => {
        applyPaintResult(result, z);
        emit(`Filled ${plural(xs.length, 'tile')}`);
      })
      .catch((err) => {
        emit('Fill failed');
        console.error('Failed to fill tiles', err);
      });
  }

  const refGrid = React.useRef<{ key: string; grid: ReferenceGrid } | null>(null);

  async function referenceFlood(pos: Position, contiguous: boolean, fill: boolean): Promise<Position[] | null> {
    const live = scene.refImage.current;
    const img = scene.refImageElRef.current;
    if (!live || !live.visible || !img) return null;
    const key = `${live.src}|${Math.round(live.tilesWide)}`;
    if (refGrid.current?.key !== key) {
      const grid = sampleReferenceGrid(img, live.tilesWide);
      if (!grid) return null;
      refGrid.current = { key, grid };
    }
    const { grid } = refGrid.current;
    const originX = Math.round(live.x);
    const originY = Math.round(live.y);
    if (pos.x < originX || pos.y < originY || pos.x >= originX + grid.w || pos.y >= originY + grid.h) return null;
    const blocked = inputs.current.groundBlocksFill
      ? await groundMask(inputs.current.map.id, pos.z, { x: originX, y: originY, w: grid.w, h: grid.h })
      : null;
    const seedX = pos.x - originX;
    const seedY = pos.y - originY;
    const size = inputs.current.fillAreaSize;
    const half = Math.floor(size / 2);
    const bounds = fill
      ? { minX: seedX - half, minY: seedY - half, maxX: seedX - half + size - 1, maxY: seedY - half + size - 1 }
      : null;
    const cells = floodImage(grid, seedX, seedY, { tolerance: live.tolerance, contiguous, blocked, bounds });
    return cells.map((c) => ({ x: originX + c.x, y: originY + c.y, z: pos.z }));
  }

  function applyFlood(list: Position[], fill: boolean, z: number) {
    if (list.length === 0) {
      emit(fill ? 'Nothing to fill' : 'Nothing to select');
      return;
    }
    if (fill) {
      paintList(
        z,
        list.map((p) => p.x),
        list.map((p) => p.y)
      );
      return;
    }
    selection.clear();
    selection.setTiles(list.map((p) => ({ x: p.x, y: p.y, z, all: true })));
    emit(`Selected ${plural(list.length, 'tile')}`);
  }

  function floodAt(pos: Position, fill: boolean, opts: { contiguous: boolean; ignoreReference: boolean }) {
    const brush = inputs.current.activeBrush;
    if (fill && (!brush || brush.serverId == null)) {
      emit('Select a brush first');
      return;
    }
    if (fill && selection.entries.current.has(`${pos.z},${pos.x},${pos.y}`)) {
      const tiles = Array.from(selection.entries.current.values()).filter((t) => t.z === pos.z);
      paintList(
        pos.z,
        tiles.map((t) => t.x),
        tiles.map((t) => t.y)
      );
      return;
    }
    const fromImage = opts.ignoreReference ? Promise.resolve(null) : referenceFlood(pos, opts.contiguous, fill);
    fromImage
      .then(
        (cells) =>
          cells ??
          floodRegion(inputs.current.map.id, pos.z, pos.x, pos.y, opts.contiguous, fill ? inputs.current.fillAreaSize : undefined)
      )
      .then((cells) => applyFlood(cells, fill, pos.z))
      .catch((err) => {
        emit('Fill failed');
        console.error('Failed to flood region', err);
      });
  }

  type PenDrag =
    | { kind: 'new' | 'move'; index: number }
    | { kind: 'handle'; index: number; handle: 'in' | 'out' }
    | { kind: 'convert'; index: number; moved: boolean };

  const penAnchors = React.useRef<PenAnchor[]>([]);
  const penDrag = React.useRef<PenDrag | null>(null);
  const penHover = React.useRef<PenPoint | null>(null);
  const penHot = React.useRef<PenHot | null>(null);
  const [penCursor, setPenCursor] = React.useState(PEN_CURSOR);
  const penCursorVal = React.useRef(PEN_CURSOR);
  const setPenCursorIfChanged = (c: string) => {
    if (penCursorVal.current === c) return;
    penCursorVal.current = c;
    setPenCursor(c);
  };

  const clonePenAnchors = (a: PenAnchor[]): PenAnchor[] =>
    a.map((an) => ({ p: { ...an.p }, hIn: { ...an.hIn }, hOut: { ...an.hOut } }));

  const PEN_HIT_PX = 9;

  function penCursorFor(ctrl: boolean, alt: boolean): string {
    if (ctrl) return PEN_MOVE_CURSOR;
    if (alt) return PEN_CONVERT_CURSOR;
    return PEN_CURSOR;
  }

  function penHotFor(ctrl: boolean, alt: boolean): PenHot | null {
    const w = penHover.current;
    if (!w || (!ctrl && !alt)) return null;
    const h = penHitTest(w, ctrl && !alt);
    if (!h) return null;
    if (h.kind === 'handle') return { type: 'handle', index: h.index, handle: h.handle };
    return { type: 'anchor', index: h.index };
  }

  function penHitTest(w: PenPoint, anchorsOnly: boolean): PenDrag | null {
    const tol = PEN_HIT_PX / camera.zoomRef.current;
    const near = (ax: number, ay: number) => Math.hypot(w.x - ax, w.y - ay) <= tol;
    const anchors = penAnchors.current;
    if (!anchorsOnly) {
      for (let i = 0; i < anchors.length; i++) {
        const a = anchors[i];
        if ((a.hOut.x !== 0 || a.hOut.y !== 0) && near(a.p.x + a.hOut.x, a.p.y + a.hOut.y))
          return { kind: 'handle', index: i, handle: 'out' };
        if ((a.hIn.x !== 0 || a.hIn.y !== 0) && near(a.p.x + a.hIn.x, a.p.y + a.hIn.y))
          return { kind: 'handle', index: i, handle: 'in' };
      }
    }
    for (let i = 0; i < anchors.length; i++) {
      if (near(anchors[i].p.x, anchors[i].p.y))
        return anchorsOnly ? { kind: 'move', index: i } : { kind: 'convert', index: i, moved: false };
    }
    return null;
  }

  function penDown(e: React.MouseEvent) {
    const w = camera.worldUnderCursor(e);
    if (e.ctrlKey || e.metaKey) {
      penDrag.current = penHitTest(w, true);
      return;
    }
    if (e.altKey) {
      penDrag.current = penHitTest(w, false);
      return;
    }
    penAnchors.current.push({ p: { x: w.x, y: w.y }, hIn: { x: 0, y: 0 }, hOut: { x: 0, y: 0 } });
    penDrag.current = { kind: 'new', index: penAnchors.current.length - 1 };
  }

  function penMove(e: React.MouseEvent) {
    const w = camera.worldUnderCursor(e);
    penHover.current = { x: w.x, y: w.y };
    const drag = penDrag.current;
    if (!drag) {
      const ctrl = e.ctrlKey || e.metaKey;
      setPenCursorIfChanged(penCursorFor(ctrl, e.altKey));
      penHot.current = penHotFor(ctrl, e.altKey);
      return;
    }
    penHot.current = null;
    setPenCursorIfChanged(drag.kind === 'new' ? PEN_CURSOR : drag.kind === 'convert' ? PEN_CONVERT_CURSOR : PEN_MOVE_CURSOR);
    const a = penAnchors.current[drag.index];
    if (!a) return;
    if (drag.kind === 'new') {
      a.hOut = { x: w.x - a.p.x, y: w.y - a.p.y };
      a.hIn = { x: a.p.x - w.x, y: a.p.y - w.y };
    } else if (drag.kind === 'move') {
      a.p = { x: w.x, y: w.y };
    } else if (drag.kind === 'handle') {
      if (drag.handle === 'out') a.hOut = { x: w.x - a.p.x, y: w.y - a.p.y };
      else a.hIn = { x: w.x - a.p.x, y: w.y - a.p.y };
    } else {
      drag.moved = true;
      a.hOut = { x: w.x - a.p.x, y: w.y - a.p.y };
    }
  }

  function penUp() {
    const drag = penDrag.current;
    if (drag?.kind === 'convert' && !drag.moved) {
      const a = penAnchors.current[drag.index];
      if (a) {
        a.hIn = { x: 0, y: 0 };
        a.hOut = { x: 0, y: 0 };
      }
    }
    penDrag.current = null;
  }

  function penCancel() {
    if (penAnchors.current.length === 0) return;
    penAnchors.current = [];
    penDrag.current = null;
    setPenCursorIfChanged(PEN_CURSOR);
    emit('Pen cancelled');
  }

  function penFinish() {
    const anchors = penAnchors.current;
    if (anchors.length < 2) {
      penAnchors.current = [];
      penDrag.current = null;
      return;
    }
    const brush = inputs.current.activeTile;
    if (!brush || (!brush.paintId && !brush.zoneTool)) {
      emit('Pick a tile first');
      return;
    }
    const seed = Math.floor(Math.abs(anchors[0].p.x) * 0.13 + Math.abs(anchors[0].p.y) * 0.17) + anchors.length;
    const { xs, ys } = pathTiles(sampleBezierPath(anchors), inputs.current.brushSize, { seed });
    if (xs.length === 0) {
      penAnchors.current = [];
      penDrag.current = null;
      return;
    }
    const saved = clonePenAnchors(anchors);
    penAnchors.current = [];
    penDrag.current = null;
    setPenCursorIfChanged(PEN_CURSOR);
    const z = inputs.current.floorZ;
    if (brush.zoneTool) {
      paintZone(inputs.current.map.id, z, xs, ys, ZONE_TOOL_FLAG[brush.zoneTool], true)
        .then((touched) => {
          refetchKeysNow(touched, z);
          emit(`Pen painted ${plural(xs.length, 'tile')}`);
        })
        .catch((err) => console.error('Failed to paint pen zone', err));
      return;
    }
    paintTiles(inputs.current.map.id, z, xs, ys, {
      serverId: brush.paintId,
      isGround: true,
      isDoodad: false,
      isRaw: false,
      automagic: inputs.current.automagic,
      brushName: brush.name
    })
      .then((result) => {
        applyPaintResult(result, z);
        void attachUndoSidecar(
          inputs.current.map.id,
          JSON.stringify({ pen: saved } satisfies Sidecar),
          JSON.stringify({ pen: [] } satisfies Sidecar)
        );
        emit(`Pen painted ${plural(xs.length, 'tile')}`);
      })
      .catch((err) => console.error('Failed to paint pen path', err));
  }

  const zonePainting = React.useRef(false);
  const zoneMode = React.useRef<{ flag: number; set: boolean } | null>(null);
  const borderizing = React.useRef(false);
  const borderizeRemove = React.useRef(false);

  function paintZoneAt(pos: Position) {
    const mode = zoneMode.current;
    if (!mode) return;
    const area = strokeFootprint(pos);
    strokeStep(pos, () => paintZone(inputs.current.map.id, pos.z, area.xs, area.ys, mode.flag, mode.set), {
      area,
      label: 'Failed to paint zone'
    });
  }

  function paintZoneBox(bs: BoxSelection, set: boolean) {
    const tool = inputs.current.activeTool;
    if (!isZoneTool(tool)) return;
    const z = bs.startTile.z;
    const { xs, ys } = boxTiles(bs);
    paintZone(inputs.current.map.id, z, xs, ys, ZONE_TOOL_FLAG[tool], set)
      .then((touched) => refetchKeysNow(touched, z))
      .catch((err) => console.error('Failed to paint zone box', err));
  }

  const housePainting = React.useRef(false);
  const houseMode = React.useRef<{ houseId: number; set: boolean } | null>(null);

  function housePaintAt(pos: Position) {
    const mode = houseMode.current;
    if (!mode) return;
    strokeStep(pos, () => setHouse(inputs.current.map.id, pos.z, [pos.x], [pos.y], mode.houseId, mode.set), {
      label: 'Failed to paint house',
      onTouched: (touched) => {
        if (touched.length) inputs.current.onHousesDirty();
      }
    });
  }

  function housePaintBox(bs: BoxSelection, set: boolean) {
    const houseId = inputs.current.activeHouseId;
    if (houseId == null) return;
    const z = bs.startTile.z;
    const { xs, ys } = boxTiles(bs);
    setHouse(inputs.current.map.id, z, xs, ys, houseId, set)
      .then((touched) => {
        refetchKeysNow(touched, z);
        if (touched.length) inputs.current.onHousesDirty();
      })
      .catch((err) => console.error('Failed to paint house box', err));
  }

  const customZoneStroke = React.useRef<{
    id: number;
    set: boolean;
    before: MapCustomZones;
    latest: MapCustomZones;
    z: number;
    xs: number[];
    ys: number[];
  } | null>(null);

  function zoneSidecarKey(): 'customZones' | 'huntZones' {
    return inputs.current.zoneLayer === 'hunt' ? 'huntZones' : 'customZones';
  }

  function pushCustomZoneUndo(before: MapCustomZones, after: MapCustomZones) {
    void pushUndoSidecar(
      inputs.current.map.id,
      JSON.stringify({ [zoneSidecarKey()]: toCustomZoneFile(before) } satisfies Sidecar),
      JSON.stringify({ [zoneSidecarKey()]: toCustomZoneFile(after) } satisfies Sidecar)
    );
  }

  function walkableCached(z: number, xs: number[], ys: number[]): { xs: number[]; ys: number[] } {
    const index = new Map<string, Map<number, number> | null>();
    const out = { xs: [] as number[], ys: [] as number[] };
    for (let i = 0; i < xs.length; i++) {
      const key = `${z},${Math.floor(xs[i] / CHUNK)},${Math.floor(ys[i] / CHUNK)}`;
      const ct = tiles.data.current.get(key);
      if (!ct) continue;
      let byTile = index.get(key);
      if (!byTile) {
        byTile = new Map();
        for (let t = 0; t < ct.tileX.length; t++) byTile.set(ct.tileY[t] * 65536 + ct.tileX[t], t);
        index.set(key, byTile);
      }
      const t = byTile.get(ys[i] * 65536 + xs[i]);
      if (t === undefined || !isWalkableTile(ct, t, inputs.current.items, inputs.current.floorChangeIds)) continue;
      out.xs.push(xs[i]);
      out.ys.push(ys[i]);
    }
    return out;
  }

  async function walkableLoaded(z: number, xs: number[], ys: number[]): Promise<{ xs: number[]; ys: number[] }> {
    if (xs.length === 0) return { xs, ys };
    let minX = xs[0];
    let minY = ys[0];
    let maxX = xs[0];
    let maxY = ys[0];
    for (let i = 1; i < xs.length; i++) {
      minX = Math.min(minX, xs[i]);
      maxX = Math.max(maxX, xs[i]);
      minY = Math.min(minY, ys[i]);
      maxY = Math.max(maxY, ys[i]);
    }
    const grid = await readWalkableMask(
      inputs.current.map.id,
      z,
      minX,
      minY,
      maxX,
      maxY,
      inputs.current.items,
      inputs.current.floorChangeIds
    );
    const out = { xs: [] as number[], ys: [] as number[] };
    for (let i = 0; i < xs.length; i++) {
      if (!grid.mask[ys[i] - minY][xs[i] - minX]) continue;
      out.xs.push(xs[i]);
      out.ys.push(ys[i]);
    }
    return out;
  }

  async function walkableFloors(id: number, z: number, xs: number[], ys: number[]) {
    const zone = customZoneById(inputs.current.customZones ?? emptyMapCustomZones(), id);
    const floors: { z: number; xs: number[]; ys: number[] }[] = [];
    if (!zone || !inputs.current.customZoneAllFloors) {
      floors.push({ z, ...(await walkableLoaded(z, xs, ys)) });
      return floors;
    }
    for (let f = zone.minZ; f <= zone.maxZ; f++) floors.push({ z: f, ...(await walkableLoaded(f, xs, ys)) });
    return floors;
  }

  function beginCustomZoneStroke(pos: Position, set: boolean): boolean {
    const id = inputs.current.activeCustomZoneId;
    if (id == null) {
      emit('Select a zone first');
      return false;
    }
    const base = inputs.current.customZones ?? emptyMapCustomZones();
    customZoneStroke.current = { id, set, before: base, latest: base, z: pos.z, xs: [], ys: [] };
    scene.lastPaintKey.current = null;
    customZonePaintAt(pos);
    return true;
  }

  function customZonePaintAt(pos: Position) {
    const stroke = customZoneStroke.current;
    if (!stroke || !beginStroke(pos)) return;
    const footprint = strokeFootprint(pos);
    stroke.z = pos.z;
    stroke.xs.push(...footprint.xs);
    stroke.ys.push(...footprint.ys);
    const { xs, ys } = stroke.set ? walkableCached(pos.z, footprint.xs, footprint.ys) : footprint;
    if (xs.length === 0) return;
    const allFloors = !stroke.set && inputs.current.customZoneAllFloors;
    const next = paintCustomZone(stroke.latest, pos.z, xs, ys, stroke.id, stroke.set, allFloors);
    if (!next) return;
    stroke.latest = next;
    inputs.current.onEditCustomZones(next);
  }

  async function finishCustomZoneStroke() {
    const stroke = customZoneStroke.current;
    customZoneStroke.current = null;
    if (!stroke) return;
    if (stroke.set && inputs.current.customZoneAllFloors && stroke.xs.length) {
      const floors = await walkableFloors(stroke.id, stroke.z, stroke.xs, stroke.ys);
      const next = paintCustomZoneFloors(inputs.current.customZones ?? stroke.latest, stroke.id, floors);
      if (next) {
        stroke.latest = next;
        inputs.current.onEditCustomZones(next);
      }
    }
    if (stroke.latest !== stroke.before) pushCustomZoneUndo(stroke.before, stroke.latest);
  }

  function pickCustomZoneAt(pos: Position) {
    const ids = customZoneIdsAt(inputs.current.customZones, pos.x, pos.y, pos.z);
    if (!ids.length) {
      emit('No custom zone on this tile');
      return;
    }
    const current = inputs.current.activeCustomZoneId;
    const index = current == null ? -1 : ids.indexOf(current);
    const next = ids[(index + 1) % ids.length];
    inputs.current.onSelectCustomZone(next);
    emit(`Zone ${next} selected`);
  }

  async function customZonePaintBox(bs: BoxSelection, set: boolean) {
    const id = inputs.current.activeCustomZoneId;
    if (id == null) {
      emit('Select a zone first');
      return;
    }
    const box = boxTiles(bs);
    const floors = set ? await walkableFloors(id, bs.startTile.z, box.xs, box.ys) : null;
    const before = inputs.current.customZones ?? emptyMapCustomZones();
    const next = floors
      ? paintCustomZoneFloors(before, id, floors)
      : paintCustomZone(before, bs.startTile.z, box.xs, box.ys, id, false, inputs.current.customZoneAllFloors);
    if (!next) return;
    inputs.current.onEditCustomZones(next);
    pushCustomZoneUndo(before, next);
  }

  async function applyCustomZoneTiles(id: number, z: number, allXs: number[], allYs: number[], set: boolean) {
    const floors = set ? await walkableFloors(id, z, allXs, allYs) : null;
    const before = inputs.current.customZones ?? emptyMapCustomZones();
    const next = floors
      ? paintCustomZoneFloors(before, id, floors)
      : paintCustomZone(before, z, allXs, allYs, id, false, inputs.current.customZoneAllFloors);
    if (!next) {
      emit(set ? 'No walkable tiles to add' : 'Nothing changed');
      return;
    }
    inputs.current.onEditCustomZones(next);
    pushCustomZoneUndo(before, next);
    const painted = floors ? Math.max(...floors.map((f) => f.xs.length)) : allXs.length;
    const skipped = allXs.length - painted;
    emit(`${set ? 'Filled' : 'Erased'} ${painted} tiles${skipped > 0 ? `, skipped ${skipped} not walkable` : ''}`);
  }

  async function customZoneFill(pos: Position, set: boolean) {
    const id = inputs.current.activeCustomZoneId;
    if (id == null) {
      emit('Select a zone first');
      return;
    }
    const zones = inputs.current.customZones ?? emptyMapCustomZones();
    if (!set) {
      const { xs, ys } = connectedCustomZoneTiles(zones, id, pos.z, pos.x, pos.y);
      if (!xs.length) {
        emit('This zone is not on this tile');
        return;
      }
      await applyCustomZoneTiles(id, pos.z, xs, ys, false);
      return;
    }
    const own = customZoneTilesOnFloor(zones, id, pos.z);
    const stop = own.xs.map((x, i) => (x << 16) | own.ys[i]);
    emit('Filling...');
    let cells: Position[];
    try {
      cells = await floodWalkable(inputs.current.map.id, pos.z, pos.x, pos.y, stop);
    } catch (err) {
      emit(`Fill stopped (${String(err)}): the area leaks, close the gap with the brush or use the polygon`);
      return;
    }
    if (!cells.length) {
      emit('Click a walkable tile that is not in this zone yet');
      return;
    }
    await applyCustomZoneTiles(
      id,
      pos.z,
      cells.map((c) => c.x),
      cells.map((c) => c.y),
      true
    );
  }

  function customZonePolygonClick(pos: Position, ctrl: boolean) {
    const polygon = scene.customZonePolygon.current;
    if (!polygon || polygon.z !== pos.z) {
      scene.customZonePolygon.current = { z: pos.z, points: [{ x: pos.x, y: pos.y }] };
      emit('Click to add corners. Click the first corner or press Enter to fill, Ctrl to erase, Backspace to undo, Esc to cancel');
      return;
    }
    const first = polygon.points[0];
    if (polygon.points.length >= 3 && first.x === pos.x && first.y === pos.y) {
      finishCustomZonePolygon(!ctrl);
      return;
    }
    const last = polygon.points[polygon.points.length - 1];
    if (last.x !== pos.x || last.y !== pos.y) polygon.points.push({ x: pos.x, y: pos.y });
  }

  function finishCustomZonePolygon(set: boolean) {
    const polygon = scene.customZonePolygon.current;
    if (!polygon) return;
    if (polygon.points.length < 3) {
      emit('The polygon needs at least 3 corners');
      return;
    }
    const id = inputs.current.activeCustomZoneId;
    if (id == null) {
      emit('Select a zone first');
      return;
    }
    const tiles = polygonTiles(polygon.points);
    if (!tiles) {
      emit('The polygon is too big, split it in smaller parts');
      return;
    }
    scene.customZonePolygon.current = null;
    void applyCustomZoneTiles(id, polygon.z, tiles.xs, tiles.ys, set);
  }

  function setHouseExit(pos: Position) {
    const houseId = inputs.current.activeHouseId;
    const houses = inputs.current.houses;
    if (houseId == null || !houses) {
      emit('Select a house first');
      return;
    }
    const ct = tiles.get(Math.floor(pos.x / CHUNK), Math.floor(pos.y / CHUNK), pos.z, scene.frameTick.current);
    const hasGround =
      !!ct &&
      (() => {
        for (let i = 0; i < ct.tileX.length; i++) {
          if (ct.tileX[i] === pos.x && ct.tileY[i] === pos.y) return ct.itemOffset[i + 1] > ct.itemOffset[i];
        }
        return false;
      })();
    if (!hasGround) {
      emit('Exit must be on a ground tile');
      return;
    }
    const next = {
      list: houses.list.map((h) => (h.id === houseId ? { ...h, entryX: pos.x, entryY: pos.y, entryZ: pos.z } : h))
    };
    inputs.current.onEditHouses(next);
    void pushUndoSidecar(inputs.current.map.id, JSON.stringify({ houses }), JSON.stringify({ houses: next }));
    emit('House exit set');
  }

  function eraseBox(bs: BoxSelection) {
    const z = bs.startTile.z;
    const x0 = Math.min(bs.startTile.x, bs.curTile.x);
    const y0 = Math.min(bs.startTile.y, bs.curTile.y);
    const x1 = Math.max(bs.startTile.x, bs.curTile.x);
    const y1 = Math.max(bs.startTile.y, bs.curTile.y);
    if (inputs.current.eraserMode === 'creatures') {
      const base = inputs.current.spawns ?? emptyMapSpawns();
      const inBox = (p: { x: number; y: number; z: number }) => p.z === z && p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
      const placements = inputs.current.eraseMonsters ? base.placements.filter((p) => !inBox(p)) : base.placements;
      const areas = inputs.current.eraseSpawns ? base.areas.filter((a) => !inBox(a)) : base.areas;
      if (placements.length !== base.placements.length || areas.length !== base.areas.length) {
        editSpawns(buildMapSpawns(areas, placements));
      }
      return;
    }
    const run =
      inputs.current.eraserMode === 'duplicates'
        ? eraseDuplicates(inputs.current.map.id, z, x0, y0, x1, y1)
        : eraseArea(inputs.current.map.id, z, { x0, y0, x1, y1 }, eraseOptions());
    run.then((touched) => refetchKeysNow(touched, z)).catch((err) => console.error('Failed to erase box', err));
  }

  function clearBoxPreview() {
    previewKey.current = null;
    scene.boxGhostTiles.current = null;
  }

  function coarseGhost(xs: number[], ys: number[], serverId: number): PreviewTile[] | null {
    const clientId = previewClientIds.current.get(serverId);
    if (clientId == null) {
      mapClientIds([serverId])
        .then(([cid]) => {
          previewClientIds.current.set(serverId, cid ?? 0);
          previewKey.current = null;
          updateBoxPreview();
        })
        .catch(() => void 0);
      return null;
    }
    if (clientId === 0) return null;
    const ids = new Uint16Array([clientId]);
    const tiles: PreviewTile[] = new Array(xs.length);
    for (let i = 0; i < xs.length; i++) tiles[i] = { x: xs[i], y: ys[i], clientIds: ids };
    return tiles;
  }

  function updateBoxPreview() {
    const bs = selection.box.current;
    const brush = inputs.current.activeBrush;
    const wrongTool = inputs.current.activeTool !== 'brush' || !inputs.current.automagic;
    if (!bs || bs.additive || wrongTool || !brush || brush.serverId == null) {
      clearBoxPreview();
      return;
    }
    const z = bs.startTile.z;
    const { xs, ys } = boxTiles(bs, true, brushDrawsOutline());
    if (xs.length === 0) {
      clearBoxPreview();
      return;
    }
    const key = `${z},${brush.serverId},${xs[0]},${ys[0]},${xs[xs.length - 1]},${ys[ys.length - 1]}`;
    if (key === previewKey.current) return;
    previewKey.current = key;
    if (camera.zoomRef.current < COARSE_PREVIEW_ZOOM) {
      scene.boxGhostTiles.current = coarseGhost(xs, ys, brush.serverId);
      return;
    }
    if (previewBusy.current) return;
    previewBusy.current = true;
    const seq = ++previewSeq.current;
    previewPaint(inputs.current.map.id, z, xs, ys, paintOptions(brush))
      .then((tiles) => {
        if (seq === previewSeq.current) scene.boxGhostTiles.current = tiles;
      })
      .catch((err) => console.error('Failed to preview paint', err))
      .finally(() => {
        previewBusy.current = false;
        if (key !== previewKey.current) {
          previewKey.current = null;
          updateBoxPreview();
        }
      });
  }

  function eraseAt(pos: Position) {
    const area = strokeFootprint(pos);
    strokeStep(
      pos,
      () =>
        inputs.current.eraserMode === 'duplicates'
          ? eraseDuplicatesTiles(inputs.current.map.id, pos.z, area.xs, area.ys)
          : deleteItems(inputs.current.map.id, pos.z, area.xs, area.ys, eraseOptions()),
      { label: 'Failed to erase tile', area }
    );
  }

  function eraseBrushAt(pos: Position, serverId: number) {
    const area = strokeFootprint(pos);
    strokeStep(
      pos,
      () => eraseBrush(inputs.current.map.id, pos.z, area.xs, area.ys, serverId, inputs.current.automagic),
      { label: 'Failed to erase brush', area }
    );
  }

  function eraseBrushBox(bs: BoxSelection) {
    const brush = inputs.current.activeBrush;
    if (!brush || brush.serverId == null) return;
    const z = bs.startTile.z;
    const { xs, ys } = boxTiles(bs, false, brushDrawsOutline());
    eraseBrush(inputs.current.map.id, z, xs, ys, brush.serverId, inputs.current.automagic)
      .then((touched) => refetchKeysNow(touched, z))
      .catch((err) => console.error('Failed to erase brush box', err));
  }

  function borderizeAt(pos: Position, remove: boolean) {
    strokeStep(pos, () => borderizeBrush(inputs.current.map.id, pos.z, [pos.x], [pos.y], remove), {
      label: 'Failed to borderize'
    });
  }

  function borderizeBox(bs: BoxSelection, remove: boolean) {
    const z = bs.startTile.z;
    const { xs, ys } = boxTiles(bs);
    borderizeBrush(inputs.current.map.id, z, xs, ys, remove)
      .then((touched) => {
        refetchKeysNow(touched, z);
        emit(`${remove ? 'Cleared borders on' : 'Borderized'} ${plural(xs.length, 'tile')}`);
      })
      .catch((err) => console.error('Failed to borderize box', err));
  }

  async function refetchChunkNow(x: number, y: number, z: number) {
    const cx = Math.floor(x / CHUNK);
    const cy = Math.floor(y / CHUNK);
    const key = `${z},${cx},${cy}`;
    const res = await fetchMapChunks(inputs.current.map.id, z, [packChunkKey(cx, cy)]);
    tiles.store(key, res.get(`${cx},${cy}`) ?? null, scene.frameTick.current);
    meshes.forget(key);
    notifyEdit(z);
  }

  function applyPaintResult(result: PaintResult, z: number) {
    storeChunks(result.touched, result.chunks, z);
    scene.boxGhostTiles.current = null;
    previewKey.current = null;
  }

  function storeChunks(keys: number[], res: Map<string, ChunkTiles>, z: number) {
    for (const k of keys) {
      const cx = k >>> 16;
      const cy = k & 0xffff;
      tiles.store(`${z},${cx},${cy}`, res.get(`${cx},${cy}`) ?? null, scene.frameTick.current);
      meshes.forget(`${z},${cx},${cy}`);
    }
    notifyEdit(z);
  }

  async function refetchKeysNow(keys: number[], z: number) {
    if (keys.length === 0) return;
    storeChunks(keys, await fetchMapChunks(inputs.current.map.id, z, keys), z);
  }

  function invalidateTagged(tagged: [number, number][]) {
    const zs = new Set<number>();
    for (const [z, key] of tagged) {
      const cx = key >>> 16;
      const cy = key & 0xffff;
      const k = `${z},${cx},${cy}`;
      tiles.data.current.delete(k);
      tiles.requested.current.delete(k);
      tiles.pending.current.delete(k);
      tiles.lastUsed.current.delete(k);
      meshes.forget(k);
      zs.add(z);
    }
    for (const z of zs) notifyEdit(z);
  }

  async function refetchTagged(tagged: [number, number][]) {
    const byZ = new Map<number, number[]>();
    for (const [z, key] of tagged) {
      const arr = byZ.get(z);
      if (arr) arr.push(key);
      else byZ.set(z, [key]);
    }
    for (const [z, keys] of byZ) await refetchKeysNow(keys, z);
  }

  function hoverAt(pos: Position): HoverInfo {
    const { items, itemNames } = inputs.current;
    const ct = tiles.get(Math.floor(pos.x / CHUNK), Math.floor(pos.y / CHUNK), pos.z, scene.frameTick.current);
    if (ct === undefined) tiles.request(Math.floor(pos.x / CHUNK), Math.floor(pos.y / CHUNK), pos.z);
    let found = -1;
    if (ct) {
      for (let i = 0; i < ct.tileX.length; i++) {
        if (ct.tileX[i] === pos.x && ct.tileY[i] === pos.y) {
          found = i;
          break;
        }
      }
    }
    let item: HoverItem | null = null;
    if (ct && found >= 0) {
      const start = ct.itemOffset[found];
      const end = ct.itemOffset[found + 1];
      const count = end - start;
      if (count > 0) {
        const top = end - 1;
        const clientId = ct.clientIds[top];
        const serverId = ct.serverIds[top];
        item = { serverId, clientId, name: itemNames.get(serverId) ?? '', count };
      }
    }
    const bs = selection.box.current;
    const box = bs ? { w: Math.abs(pos.x - bs.startTile.x) + 1, h: Math.abs(pos.y - bs.startTile.y) + 1 } : null;
    return { x: pos.x, y: pos.y, z: pos.z, hasTile: found >= 0, item, box };
  }

  const toSelected = (info: HoverInfo): SelectedItem | null =>
    info.item ? { ...info.item, x: info.x, y: info.y, z: info.z } : null;

  function groundAt(pos: Position): HoverItem | null {
    const { items, itemNames } = inputs.current;
    const ct = tiles.get(Math.floor(pos.x / CHUNK), Math.floor(pos.y / CHUNK), pos.z, scene.frameTick.current);
    if (!ct) return null;
    let found = -1;
    for (let i = 0; i < ct.tileX.length; i++) {
      if (ct.tileX[i] === pos.x && ct.tileY[i] === pos.y) {
        found = i;
        break;
      }
    }
    if (found < 0 || ct.itemOffset[found + 1] <= ct.itemOffset[found]) return null;
    const slot = ct.itemOffset[found];
    const clientId = ct.clientIds[slot];
    const serverId = ct.serverIds[slot];
    const thing = items.get(clientId);
    if (!thing?.isGround) return null;
    return { serverId, clientId, name: itemNames.get(serverId) ?? '', count: 1 };
  }

  function tileBrushes(pos: Position): TileBrushRef[] {
    const { itemNames } = inputs.current;
    const ct = tiles.get(Math.floor(pos.x / CHUNK), Math.floor(pos.y / CHUNK), pos.z, scene.frameTick.current);
    if (!ct) return [];
    let found = -1;
    for (let i = 0; i < ct.tileX.length; i++) {
      if (ct.tileX[i] === pos.x && ct.tileY[i] === pos.y) {
        found = i;
        break;
      }
    }
    if (found < 0) return [];
    const out: TileBrushRef[] = [];
    const seen = new Set<ItemBrushKind>();
    for (let slot = ct.itemOffset[found + 1] - 1; slot >= ct.itemOffset[found]; slot--) {
      const serverId = ct.serverIds[slot];
      const ref = brushForItem(serverId);
      if (!ref || seen.has(ref.kind)) continue;
      seen.add(ref.kind);
      const item: HoverItem = { serverId, clientId: ct.clientIds[slot], name: itemNames.get(serverId) ?? '', count: 1 };
      out.push({ item, kind: ref.kind, name: ref.name, open: ref.open });
    }
    if (!seen.has('ground')) {
      const ground = groundAt(pos);
      if (ground) out.push({ item: ground, kind: 'ground', name: ground.name || `Item ${ground.serverId}` });
    }
    return out.sort((a, b) => TILE_BRUSH_ORDER.indexOf(a.kind) - TILE_BRUSH_ORDER.indexOf(b.kind));
  }

  function itemBrushes(item: HoverItem): TileBrushRef[] {
    const ref = brushForItem(item.serverId);
    if (ref) return [{ item, kind: ref.kind, name: ref.name, open: ref.open }];
    if (inputs.current.items.get(item.clientId)?.isGround) {
      return [{ item, kind: 'ground', name: item.name || `Item ${item.serverId}` }];
    }
    return [];
  }

  function cancelMove() {
    const active = scene.moveDrag.current?.active || scene.markerDrag.current?.active;
    if (!active) return;
    scene.moveDrag.current = null;
    scene.moveDest.current = null;
    scene.markerDrag.current = null;
    scene.markerDest.current = null;
    setMoving(false);
    emit('Move cancelled');
  }

  function resetStrokes() {
    scene.painting.current = false;
    scene.erasing.current = false;
    scene.eraseBrushId.current = null;
    replaceAnchor.current = null;
    zonePainting.current = false;
    housePainting.current = false;
    void finishCustomZoneStroke();
    borderizing.current = false;
    scene.lastPaintKey.current = null;
  }

  function cancelActiveDrag() {
    const active =
      !!selection.box.current ||
      !!scene.huntAreaDrag.current ||
      !!scene.huntDrag.current ||
      scene.painting.current ||
      scene.erasing.current ||
      zonePainting.current ||
      housePainting.current ||
      !!customZoneStroke.current ||
      borderizing.current ||
      !!creatureStroke.current ||
      !!markerEraseStroke.current;
    cancelMove();
    if (!active) return;
    selection.box.current = null;
    setBoxing(false);
    clearBoxPreview();
    scene.huntAreaDrag.current = null;
    scene.huntDrag.current = null;
    finishCreatureStroke();
    finishMarkerEraseStroke();
    resetStrokes();
    emit('Cancelled');
  }

  function cancelGhosts() {
    if (scene.importGhost.current) {
      inputs.current.onImportCancel?.();
      emit('Import cancelled');
    }
    if (scene.pasteGhost.current) {
      scene.pasteGhost.current = null;
      emit('Paste cancelled');
    }
  }

  function enterSelectionMode() {
    if (inputs.current.activeBrush) inputs.current.onSelectBrush(null);
    if (inputs.current.activeTool !== 'select') inputs.current.onToolChange('select');
  }

  function finishMove() {
    const md = scene.moveDrag.current;
    scene.moveDrag.current = null;
    if (!md) return;
    setMoving(false);
    const dest = scene.moveDest.current;
    scene.moveDest.current = null;
    if (!md.active || !dest || (dest.x === md.from.x && dest.y === md.from.y)) return;

    const from = md.from;
    const dx = dest.x - from.x;
    const dy = dest.y - from.y;
    const s = pruneEmptySelection();
    const { creatures, spawns } = selectedMarkers();
    if (!s && creatures.length === 0 && spawns.length === 0) return;

    const selBefore = selection.snapshot();
    const spawnBase = inputs.current.spawns ?? emptyMapSpawns();
    let spawnModel: MapSpawns | null = null;
    if (creatures.length > 0 || spawns.length > 0) {
      let model = spawnBase;
      for (const c of creatures) model = moveCreature(model, c, { x: c.x + dx, y: c.y + dy, z: c.z });
      for (const sp of spawns) model = moveSpawn(model, sp, { x: sp.x + dx, y: sp.y + dy, z: sp.z });
      spawnModel = model;
      inputs.current.onEditSpawns(model);
      selection.selectCreature(null);
      selection.selectSpawn(null);
      selection.creatures.current.clear();
      selection.spawns.current.clear();
      for (const c of creatures) if (c.x + dx >= 0 && c.y + dy >= 0) selection.addCreature({ x: c.x + dx, y: c.y + dy, z: c.z });
      for (const sp of spawns) if (sp.x + dx >= 0 && sp.y + dy >= 0) selection.addSpawn({ x: sp.x + dx, y: sp.y + dy, z: sp.z });
    }

    if (!s) {
      pushCompound(selBefore, { hasItem: false, spawnBefore: spawnBase, spawnAfter: spawnModel });
      inputs.current.onSelect(null);
      return;
    }

    const ctx = { items: inputs.current.items, tiles, atlas };
    scene.pendingMove.current = buildSelectionGhost(
      ctx,
      scene.frameTick.current,
      inputs.current.floorZ,
      selection.entries.current.values(),
      dx,
      dy
    );
    moveSelection(inputs.current.map.id, s.zs, s.xs, s.ys, s.all, dx, dy, inputs.current.automagic)
      .then((touched) => refetchTagged(touched))
      .then(() => {
        selection.setTiles(
          s.xs.map((x, i) => ({ x: x + dx, y: s.ys[i] + dy, z: s.zs[i], all: s.all[i] })).filter((t) => t.x >= 0 && t.y >= 0)
        );
        pushCompound(selBefore, { hasItem: true, spawnBefore: spawnModel ? spawnBase : null, spawnAfter: spawnModel });
        atlas.version.current++;
        inputs.current.onSelect(toSelected(hoverAt(dest)));
      })
      .catch((err) => console.error('Failed to move selection', err))
      .finally(() => {
        scene.pendingMove.current = null;
      });
  }

  function deleteSelected(silent = false) {
    if (selection.waypoint.current) {
      const wps = inputs.current.waypoints ?? emptyMapWaypoints();
      const wp = waypointAt(wps, selection.waypoint.current.x, selection.waypoint.current.y, selection.waypoint.current.z);
      if (wp) editWaypoints(removeWaypoint(wps, wp.name));
      selection.selectWaypoint(null);
      inputs.current.onSelect(null);
      if (wp && !silent) emit(`Waypoint "${wp.name}" deleted`);
      return;
    }

    const selBefore = selection.snapshot();
    const { creatures, spawns } = selectedMarkers();
    const markerCount = creatures.length + spawns.length;
    const spawnBase = inputs.current.spawns ?? emptyMapSpawns();
    let spawnModel: MapSpawns | null = null;
    if (markerCount > 0) {
      let model = spawnBase;
      for (const c of creatures) model = removeCreatureAt(model, c);
      for (const sp of spawns) model = removeSpawnAt(model, sp);
      spawnModel = model;
      inputs.current.onEditSpawns(model);
      selection.selectCreature(null);
      selection.selectSpawn(null);
      selection.creatures.current.clear();
      selection.spawns.current.clear();
    }

    const s = selectionArrays();
    if (s) {
      let count = 0;
      const picks = selectionPicks(s);
      deleteSelection(inputs.current.map.id, s.zs, s.xs, s.ys, s.all, picks, inputs.current.automagic)
        .then((res) => {
          count = res.removed;
          selection.clear();
          return refetchTagged(res.touched);
        })
        .then(() => {
          pushCompound(selBefore, { hasItem: true, spawnBefore: spawnModel ? spawnBase : null, spawnAfter: spawnModel });
          atlas.version.current++;
          inputs.current.onSelect(null);
          const total = count + markerCount;
          if (!silent) emit(total > 0 ? `Deleted ${plural(total, 'object')}` : 'Nothing to delete');
        })
        .catch((err) => {
          console.error('Failed to delete selection', err);
          emit('Delete failed');
        });
      return;
    }

    if (markerCount > 0) {
      selection.clear();
      pushCompound(selBefore, { hasItem: false, spawnBefore: spawnBase, spawnAfter: spawnModel });
      inputs.current.onSelect(null);
      if (!silent) emit(`Deleted ${plural(markerCount, 'object')}`);
    }
  }

  function clearSelection() {
    const empty =
      selection.entries.current.size === 0 &&
      selection.spawns.current.size === 0 &&
      selection.creatures.current.size === 0 &&
      !selection.spawn.current &&
      !selection.creature.current &&
      !selection.waypoint.current;
    if (empty) return false;
    selection.clear();
    inputs.current.onSelect(null);
    emit('Selection cleared');
    return true;
  }

  function fillSelection() {
    const tile = inputs.current.activeTile;
    if (!tile || (!tile.paintId && !tile.zoneTool)) {
      emit('Pick an active tile first');
      return;
    }
    const sel = [...selection.entries.current.values()];
    if (sel.length === 0) {
      emit('Select an area first');
      return;
    }
    const byZ = new Map<number, { xs: number[]; ys: number[] }>();
    for (const t of sel) {
      let g = byZ.get(t.z);
      if (!g) {
        g = { xs: [], ys: [] };
        byZ.set(t.z, g);
      }
      g.xs.push(t.x);
      g.ys.push(t.y);
    }
    let total = 0;
    const zoneFlag = tile.zoneTool ? ZONE_TOOL_FLAG[tile.zoneTool] : 0;
    const tasks: Promise<void>[] = [];
    for (const [z, g] of byZ) {
      total += g.xs.length;
      tasks.push(
        zoneFlag
          ? paintZone(inputs.current.map.id, z, g.xs, g.ys, zoneFlag, true).then((touched) => refetchKeysNow(touched, z))
          : paintTiles(inputs.current.map.id, z, g.xs, g.ys, {
              serverId: tile.paintId,
              isGround: true,
              isDoodad: false,
              isRaw: false,
              automagic: inputs.current.automagic,
              brushName: tile.name
            }).then((result) => applyPaintResult(result, z))
      );
    }
    Promise.all(tasks)
      .then(() => {
        atlas.version.current++;
        emit(`Filled ${plural(total, 'tile')}`);
      })
      .catch((err) => {
        console.error('Failed to fill selection', err);
        emit('Fill failed');
      });
  }

  function selectedCells(z: number): { x: number; y: number }[] {
    const cells: { x: number; y: number }[] = [];
    for (const t of selection.entries.current.values()) if (t.z === z) cells.push({ x: t.x, y: t.y });
    return cells;
  }

  async function applyPlan(plan: GenPlan, count: number, report: (label: string) => void) {
    if (plan.layers.length === 0) {
      report('Nothing to generate');
      return;
    }
    report(`Painting ${plural(count, 'tile')}...`);
    try {
      const touched = await generateApply(inputs.current.map.id, plan.layers, inputs.current.automagic);
      report('Refreshing...');
      refetchTagged(touched);
      atlas.version.current++;
      report(`Generated ${plural(count, 'tile')}`);
    } catch (err) {
      console.error('Generate failed', err);
      report('Generate failed');
    }
  }

  async function generate(
    biomes: ResolvedBiome[],
    opts: GenerateOptions,
    mountain?: ResolvedMountain | null,
    mountainOpts?: MountainOptions | null,
    onProgress?: (label: string) => void
  ) {
    const report = (label: string) => {
      emit(label);
      onProgress?.(label);
    };
    const z = inputs.current.floorZ;
    const cells = selectedCells(z);
    if (cells.length === 0) {
      report('Select an area first');
      return;
    }
    const exclude =
      mountain && mountainOpts ? mountainMargin(mountainHeights(cells, mountainOpts), MOUNTAIN_SCATTER_MARGIN) : undefined;
    report(`Planning ${plural(cells.length, 'tile')}...`);
    const plan = await planGeneration(
      cells,
      biomes,
      opts,
      z,
      (d, t) => report(`Planning... ${Math.round((d / t) * 100)}%`),
      exclude
    );
    await applyPlan(plan, cells.length, report);
    if (mountain && mountainOpts) {
      report('Planning mountains...');
      await applyPlan(planMountain(cells, mountain, mountainOpts, z), cells.length, report);
    }
  }

  function routeRender(s: HuntSession): HuntRouteRender {
    const toWorld = (p: { x: number; y: number }) => ({ x: p.x + s.minX, y: p.y + s.minY });
    if (s.mode === 'rotation') {
      if (!s.keepOrder) s.nodes = nodePerRoom(s.mask, s.nodes);
      const loops = buildLoops(s.mask, s.nodes, s.keepOrder);
      s.nodes = loops.flatMap((l) => l.order.map((i) => s.nodes[i]));
      s.loops = loops.map((l) => l.path);
      return { nodes: s.nodes.map(toWorld), paths: s.loops.map((path) => [...path, path[0]].map(toWorld)) };
    }
    s.loops = [];
    const route = connectRoute(s.mask, s.nodes);
    return { nodes: route.nodes.map(toWorld), paths: route.edges.map((e) => e.path.map(toWorld)) };
  }

  function markRouteEdited(s: HuntSession) {
    s.edited = true;
    if (s.mode === 'rotation') s.keepOrder = true;
  }

  function addHuntNode(pos: Position): boolean {
    const s = scene.huntSession.current;
    const snap = s && nearestWalkable(s.mask, pos.x - s.minX, pos.y - s.minY, 3);
    if (!s || !snap) return false;
    markRouteEdited(s);
    const idx = insertionIndex(s.mask, s.nodes, snap);
    s.nodes.splice(idx, 0, snap);
    scene.huntSelected.current = idx;
    scene.huntDrag.current = { index: idx, moved: false };
    rebuildHuntRoute();
    rescatterHunt(undefined, true);
    return true;
  }

  function rebuildHuntRoute(): HuntMeta | null {
    const s = scene.huntSession.current;
    if (!s) return null;
    s.route = routeRender(s);
    scene.huntRoute.current = s.route;
    const meta = huntMetaAll();
    inputs.current.onHuntMeta(meta);
    return meta;
  }

  function huntFloorsList(): HuntSession[] {
    if (scene.huntFloors.current.length) return scene.huntFloors.current;
    return scene.huntSession.current ? [scene.huntSession.current] : [];
  }

  function huntMetaAll(): HuntMeta {
    const meta: HuntMeta = {
      points: 0,
      steps: 0,
      short: 0,
      monsters: 0,
      isolated: 0,
      walkable: 0,
      floors: [],
      lures: 0,
      edited: false
    };
    for (const s of huntFloorsList()) {
      const points = s.route?.nodes.length ?? 0;
      const groups = s.mode === 'rotation' ? s.lures : points;
      const perBox = new Array(groups).fill(0);
      for (const t of s.monsterTiles) if (t.box < groups) perBox[t.box]++;
      if (s.mode === 'box') meta.short += perBox.filter((c) => c < s.boxSize).length;
      meta.points += points;
      meta.lures += s.mode === 'rotation' ? s.lures : 0;
      meta.steps += s.route ? s.route.paths.reduce((sum, p) => sum + Math.max(0, p.length - 1), 0) : 0;
      meta.monsters += s.monsterTiles.length;
      meta.isolated += s.isolated;
      meta.edited = meta.edited || s.edited;
      for (const row of s.mask) for (const cell of row) if (cell) meta.walkable++;
      if (points > 0) meta.floors.push(s.z);
    }
    return meta;
  }

  function huntRoster(): number[] {
    return interleaveCounts(inputs.current.huntMonsters.map((m) => m.count));
  }

  function huntZoneArea(zoneId: number, z: number): HuntArea | null {
    const zones = inputs.current.huntZones;
    if (!zones) return null;
    const { xs, ys } = customZoneTilesOnFloor(zones, zoneId, z);
    if (xs.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < xs.length; i++) {
      minX = Math.min(minX, xs[i]);
      maxX = Math.max(maxX, xs[i]);
      minY = Math.min(minY, ys[i]);
      maxY = Math.max(maxY, ys[i]);
    }
    return { minX, minY, maxX, maxY, z };
  }

  function huntZoneFloors(zoneId: number): number[] {
    const zones = inputs.current.huntZones;
    const zone = zones?.list.find((item) => item.id === zoneId);
    if (!zones || !zone) return [];
    const floors: number[] = [];
    for (let z = zone.minZ; z <= zone.maxZ; z++) if (customZoneTilesOnFloor(zones, zoneId, z).xs.length) floors.push(z);
    return floors;
  }

  function trimHuntZone(zoneId: number, trims: { z: number; xs: number[]; ys: number[] }[]) {
    const before = inputs.current.huntZones;
    if (!before) return;
    let next = before;
    for (const t of trims) {
      if (!t.xs.length) continue;
      next = paintCustomZone(next, t.z, t.xs, t.ys, zoneId, false, false) ?? next;
    }
    if (next === before) return;
    inputs.current.onEditZoneLayer('hunt', next);
    void pushUndoSidecar(
      inputs.current.map.id,
      JSON.stringify({ huntZones: toCustomZoneFile(before) } satisfies Sidecar),
      JSON.stringify({ huntZones: toCustomZoneFile(next) } satisfies Sidecar)
    );
  }

  async function buildHuntFloor(
    params: HuntPreviewParams,
    area: HuntArea,
    trims: { z: number; xs: number[]; ys: number[] }[]
  ): Promise<HuntSession> {
    const zoneId = params.zoneId;
    const { minX, minY, maxX, maxY, z } = area;
    const grid = await readWalkableMask(
      inputs.current.map.id,
      z,
      minX,
      minY,
      maxX,
      maxY,
      inputs.current.items,
      inputs.current.floorChangeIds
    );
    let isolated = 0;
    if (zoneId != null) {
      const walk = grid.mask.map((row) => [...row]);
      const blocked = { z, xs: [] as number[], ys: [] as number[] };
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const inZone = customZoneIdsAt(inputs.current.huntZones, x, y, z).includes(zoneId);
          if (inZone && !walk[y - minY][x - minX]) {
            blocked.xs.push(x);
            blocked.ys.push(y);
          }
          if (!inZone) grid.mask[y - minY][x - minX] = false;
        }
      }
      trims.push(blocked);
      const main = keepMainAreas(walk, grid.mask, params.viewW * params.viewH, grid.stairs);
      grid.mask = main.mask;
      isolated = main.dropped;
    }
    const spread = spreadPoints(grid.mask, params.viewW, params.viewH);
    const seeded = zoneId != null ? connectRoute(grid.mask, nodePerArea(grid.mask, spread)) : buildRoute(grid.mask, spread);
    const mask = zoneId == null && seeded.nodes.length > 0 ? reachableFrom(grid.mask, seeded.nodes[0]) : grid.mask;
    const s: HuntSession = {
      z,
      route: null,
      zoneId,
      mode: params.mode,
      isolated,
      lureLength: params.lureLength,
      loops: [],
      lures: 0,
      edited: false,
      keepOrder: false,
      mask,
      minX: grid.minX,
      minY: grid.minY,
      spawntime: params.spawntime,
      boxSize: params.boxSize,
      viewW: params.viewW,
      viewH: params.viewH,
      aggroW: params.aggroW,
      aggroH: params.aggroH,
      nodes: seeded.nodes,
      monsterTiles: []
    };
    s.route = routeRender(s);
    return s;
  }

  function setActiveHuntFloor(s: HuntSession) {
    scene.huntSession.current = s;
    scene.huntRoute.current = s.route;
    scene.huntRouteZ.current = s.z;
    scene.huntSelected.current = null;
  }

  function syncHuntFloor(z: number) {
    const s = scene.huntFloors.current.find((f) => f.z === z);
    if (s && s !== scene.huntSession.current) setActiveHuntFloor(s);
  }

  async function huntPreview(params: HuntPreviewParams): Promise<HuntMeta | null> {
    const zoneId = params.zoneId;
    const floors = zoneId != null ? huntZoneFloors(zoneId) : params.area ? [params.area.z] : [];
    if (!floors.length) {
      emit(zoneId != null ? `Hunt zone ${zoneId} has no tiles yet` : 'Select a hunt area first');
      return null;
    }
    const sessions: HuntSession[] = [];
    const trims: { z: number; xs: number[]; ys: number[] }[] = [];
    for (const z of floors) {
      const area = zoneId != null ? huntZoneArea(zoneId, z) : params.area;
      if (area && area.maxX >= area.minX && area.maxY >= area.minY) sessions.push(await buildHuntFloor(params, area, trims));
    }
    if (zoneId != null) trimHuntZone(zoneId, trims);
    scene.huntFloors.current = sessions;
    const active = sessions.find((s) => s.z === inputs.current.floorZ) ?? sessions[0];
    if (!active) return null;
    setActiveHuntFloor(active);
    const meta = rescatterHunt();
    if (!meta || meta.points === 0) {
      emit('No walkable tiles in the selected area');
      return meta;
    }
    const skipped = meta.isolated > 0 ? `, ignored ${plural(meta.isolated, 'unreachable pocket')}` : '';
    const where = meta.floors.length > 1 ? ` on floors ${meta.floors.join(', ')}` : '';
    emit(`Hunt route: ${meta.points} box${meta.points === 1 ? '' : 'es'}${where}, ${plural(meta.monsters, 'monster')}${skipped}`);
    return meta;
  }

  function scatterHuntFloor(s: HuntSession) {
    const route = s.route;
    if (!route) return;
    const halfW = Math.floor(s.viewW / 2);
    const halfH = Math.floor(s.viewH / 2);
    const nodes = route.nodes.map((n) => ({ x: n.x - s.minX, y: n.y - s.minY }));
    if (s.mode === 'rotation') {
      const rules = { perLure: s.boxSize, lureLength: s.lureLength, aggroW: s.aggroW, aggroH: s.aggroH };
      const filled = fillLures(s.mask, s.loops, rules, Math.random);
      s.monsterTiles = filled.tiles;
      s.lures = filled.lures;
      return;
    }
    const spacing = createSpacing(s.mask);
    if (s.mode === 'box') {
      s.monsterTiles = fillBoxes(s.mask, nodes, s.boxSize, halfW, halfH, Math.random, spacing);
      return;
    }
    const cover: { x: number; y: number }[] = [...nodes];
    for (const path of route.paths) for (const p of path) cover.push({ x: p.x - s.minX, y: p.y - s.minY });
    const eligible = coverageMask(s.mask, cover, halfW, halfH);
    let walkable = 0;
    for (const row of eligible) for (const cell of row) if (cell) walkable++;
    const count = Math.round((walkable * s.boxSize) / (s.viewW * s.viewH));
    s.monsterTiles = scatterPoints(eligible, count, Math.random, spacing).map((p) => ({ ...p, box: 0 }));
  }

  function rescatterHunt(params?: Partial<HuntRescatterParams>, activeOnly = false): HuntMeta | null {
    const active = scene.huntSession.current;
    const targets = activeOnly ? (active ? [active] : []) : huntFloorsList();
    if (!targets.length) return null;
    for (const s of targets) {
      const previousMode = s.mode;
      s.boxSize = params?.boxSize ?? s.boxSize;
      s.viewW = params?.viewW ?? s.viewW;
      s.viewH = params?.viewH ?? s.viewH;
      s.aggroW = params?.aggroW ?? s.aggroW;
      s.aggroH = params?.aggroH ?? s.aggroH;
      s.lureLength = params?.lureLength ?? s.lureLength;
      s.mode = params?.mode ?? s.mode;
      if ((s.mode === 'rotation') !== (previousMode === 'rotation')) {
        s.route = routeRender(s);
        if (s === active) scene.huntRoute.current = s.route;
      }
      scatterHuntFloor(s);
    }
    const meta = huntMetaAll();
    inputs.current.onHuntMeta(meta);
    return meta;
  }

  function generateHunt() {
    const floors = huntFloorsList();
    const monsters = inputs.current.huntMonsters;
    if (!floors.length) {
      emit('Preview a hunt first');
      return;
    }
    if (monsters.length === 0 || monsters.every((m) => m.count <= 0)) {
      emit('Select at least one monster');
      return;
    }
    if (floors.every((s) => s.monsterTiles.length === 0)) {
      emit('Nothing to generate');
      return;
    }
    const base = inputs.current.spawns ?? emptyMapSpawns();
    const zoneId = floors[0].zoneId;
    const floorSet = new Set(floors.map((s) => s.z));
    const zoneHas = zoneId != null ? customZoneMatcher(inputs.current.huntZones, zoneId) : () => false;
    const inZone = (p: Position) => floorSet.has(p.z) && zoneHas(p);
    const kept = removeCreatures(base, (p) => !p.isNpc && inZone(p), inZone);
    const placements = [...kept.placements];
    const areas = [...kept.areas];
    const removed = base.placements.length - placements.length;
    const occupied = new Set(placements.map((p) => `${p.x},${p.y},${p.z}`));
    const roster = huntRoster();
    let added = 0;
    for (const s of floors) {
      const z = s.z;
      const slot = new Map<number, number>();
      for (const t of s.monsterTiles) {
        const x = t.x + s.minX;
        const y = t.y + s.minY;
        const j = slot.get(t.box) ?? 0;
        slot.set(t.box, j + 1);
        if (occupied.has(`${x},${y},${z}`)) continue;
        occupied.add(`${x},${y},${z}`);
        const m = monsters[roster[j % roster.length]];
        areas.push({ x, y, z, radius: HUNT_SPAWN_RADIUS });
        placements.push({
          x,
          y,
          z,
          name: m.name,
          isNpc: false,
          lookType: m.lookType,
          head: m.head,
          body: m.body,
          legs: m.legs,
          feet: m.feet,
          spawntime: m.spawntime,
          direction: 2
        });
        added++;
      }
    }
    editSpawns(buildMapSpawns(areas, placements));
    clearHuntPreview();
    scene.huntArea.current = null;
    inputs.current.onHuntArea(null);
    inputs.current.onHuntMeta(null);
    const where = floorSet.size > 1 ? ` on floors ${[...floorSet].join(', ')}` : '';
    const replaced = removed > 0 ? `, replaced ${removed} in zone ${zoneId}` : '';
    emit(`Generated ${added} spawn${added === 1 ? '' : 's'}${where}${replaced}`);
  }

  function deleteHuntZoneMonsters(zoneId: number) {
    const base = inputs.current.spawns ?? emptyMapSpawns();
    const inZone = customZoneMatcher(inputs.current.huntZones, zoneId);
    const next = removeCreatures(base, (p) => !p.isNpc && inZone(p), inZone);
    if (next === base) {
      emit(`No monsters in zone ${zoneId}`);
      return;
    }
    editSpawns(next);
    emit(`Deleted ${plural(base.placements.length - next.placements.length, 'monster')} from zone ${zoneId}`);
  }

  function clearHuntPreview() {
    scene.huntRoute.current = null;
    scene.huntSession.current = null;
    scene.huntFloors.current = [];
    scene.huntSelected.current = null;
  }

  function clearHunt() {
    clearHuntPreview();
    scene.huntArea.current = null;
    scene.huntAreaDrag.current = null;
    inputs.current.onHuntArea(null);
    inputs.current.onHuntMeta(null);
  }

  function huntNodeAt(pos: Position): number {
    const nodes = scene.huntRoute.current?.nodes;
    if (!nodes) return -1;
    let bi = -1;
    let bd = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const d = Math.max(Math.abs(nodes[i].x - pos.x), Math.abs(nodes[i].y - pos.y));
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    return bi >= 0 && bd <= 1 ? bi : -1;
  }

  function huntEdgeAt(pos: Position): boolean {
    const paths = scene.huntRoute.current?.paths;
    if (!paths) return false;
    for (const path of paths) {
      for (const p of path) {
        if (Math.abs(p.x - pos.x) <= 1 && Math.abs(p.y - pos.y) <= 1) return true;
      }
    }
    return false;
  }

  function huntEditingActive(): boolean {
    return (
      inputs.current.huntEditing &&
      scene.huntSession.current != null &&
      scene.huntRoute.current != null &&
      scene.huntRouteZ.current === inputs.current.floorZ
    );
  }

  function stackPickFor(x: number, y: number, z: number, all: boolean): number {
    const pick = inputs.current.stackPickRef?.current ?? null;
    return pick && !all && pick.x === x && pick.y === y && pick.z === z ? pick.stackIdx : -1;
  }

  function selectionPicks(s: { zs: number[]; xs: number[]; ys: number[]; all: boolean[] }): number[] {
    return s.xs.map((x, i) => stackPickFor(x, s.ys[i], s.zs[i], s.all[i]));
  }

  function selectionArrays() {
    const sel = [...selection.entries.current.values()];
    if (sel.length === 0) return null;
    return { zs: sel.map((t) => t.z), xs: sel.map((t) => t.x), ys: sel.map((t) => t.y), all: sel.map((t) => t.all) };
  }

  function findTileSlot(t: SelTile) {
    const ct = tiles.get(Math.floor(t.x / CHUNK), Math.floor(t.y / CHUNK), t.z, scene.frameTick.current);
    if (!ct) return null;
    for (let i = 0; i < ct.tileX.length; i++) {
      if (ct.tileX[i] === t.x && ct.tileY[i] === t.y) return { ct, index: i };
    }
    return { ct, index: -1 };
  }

  function pruneEmptySelection() {
    const sel = [...selection.entries.current.values()];
    if (sel.length === 0) return null;
    const kept = sel.filter((t) => {
      const slot = findTileSlot(t);
      if (!slot) return true;
      if (slot.index < 0) return false;
      return slot.ct.itemOffset[slot.index + 1] > slot.ct.itemOffset[slot.index];
    });
    if (kept.length !== sel.length) selection.setTiles(kept);
    if (kept.length === 0) return null;
    return { zs: kept.map((t) => t.z), xs: kept.map((t) => t.x), ys: kept.map((t) => t.y), all: kept.map((t) => t.all) };
  }

  function selectMarkersInBox(
    z: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    within: (x: number, y: number) => boolean = () => true
  ) {
    const data = inputs.current.spawns;
    if (!data) return;
    const minX = Math.min(ax, bx);
    const maxX = Math.max(ax, bx);
    const minY = Math.min(ay, by);
    const maxY = Math.max(ay, by);
    const areas = data.areasByZ.get(z);
    if (areas) {
      for (const a of areas) {
        if (a.x >= minX && a.x <= maxX && a.y >= minY && a.y <= maxY && within(a.x, a.y)) selection.addSpawn({ x: a.x, y: a.y, z });
      }
    }
    const minCx = Math.floor(minX / CHUNK);
    const maxCx = Math.floor(maxX / CHUNK);
    const minCy = Math.floor(minY / CHUNK);
    const maxCy = Math.floor(maxY / CHUNK);
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const arr = data.byChunk.get(`${z},${cx},${cy}`);
        if (!arr) continue;
        for (const c of arr) {
          if (c.x >= minX && c.x <= maxX && c.y >= minY && c.y <= maxY && within(c.x, c.y)) selection.addCreature({ x: c.x, y: c.y, z });
        }
      }
    }
  }

  function selectedMarkers() {
    const creatures = [...selection.creatures.current.values()];
    if (selection.creature.current) creatures.push(selection.creature.current);
    const spawns = [...selection.spawns.current.values()];
    if (selection.spawn.current) spawns.push(selection.spawn.current);
    return { creatures, spawns };
  }

  function captureClipboardGhost(): ClipboardGhostTile[] | null {
    const sel = [...selection.entries.current.values()];
    if (sel.length === 0) return null;
    const anchorZ = inputs.current.floorZ;
    const onAnchor = sel.filter((t) => t.z === anchorZ);
    const origin = onAnchor.length > 0 ? onAnchor : sel;
    let minX = Infinity;
    let minY = Infinity;
    for (const t of origin) {
      if (t.x < minX) minX = t.x;
      if (t.y < minY) minY = t.y;
    }
    const out: ClipboardGhostTile[] = [];
    for (const t of sel) {
      const slot = findTileSlot(t);
      if (!slot || slot.index < 0) continue;
      const { ct, index } = slot;
      const start = ct.itemOffset[index];
      const end = ct.itemOffset[index + 1];
      if (end <= start) continue;
      const pick = stackPickFor(t.x, t.y, t.z, t.all);
      const from = t.all ? start : pick >= 0 && start + pick < end ? start + pick : end - 1;
      const to = t.all ? end : from + 1;
      const items: { clientId: number; count: number }[] = [];
      for (let ii = from; ii < to; ii++) items.push({ clientId: ct.clientIds[ii], count: ct.counts[ii] });
      out.push({ dx: t.x - minX, dy: t.y - minY, dz: t.z - anchorZ, items });
    }
    return out.length > 0 ? out : null;
  }

  function copySelected(silent = false): Promise<number> {
    const s = pruneEmptySelection();
    if (!s) {
      if (!silent) emit('Nothing to copy');
      return Promise.resolve(0);
    }
    try {
      clipboardGhostSource.current = captureClipboardGhost();
    } catch (err) {
      console.error('Clipboard ghost capture failed', err);
      clipboardGhostSource.current = null;
    }
    const ghost = clipboardGhostSource.current;
    if (ghost?.length === 1 && ghost[0].items.length === 1) copyText(String(ghost[0].items[0].clientId));
    return copySelection(inputs.current.map.id, s.zs, s.xs, s.ys, s.all, selectionPicks(s), inputs.current.floorZ)
      .then((n) => {
        clipboardCount.current = n;
        if (!silent) emit(`Copied ${plural(n, 'tile')}`);
        return n;
      })
      .catch((err) => {
        console.error('Copy failed', err);
        emit(`Copy failed: ${err}`);
        return 0;
      });
  }

  function addToReplaceList() {
    setMenu(null);
    const s = selectionArrays();
    if (!s) {
      emit('Nothing selected');
      return;
    }
    void distinctItems(inputs.current.map.id, { zs: s.zs, xs: s.xs, ys: s.ys, all: s.all })
      .then((ids) => {
        if (ids.length === 0) {
          emit('No items in the selection');
          return;
        }
        const names = inputs.current.itemNames;
        return sendToReplaceList(ids.map((id) => ({ from: id, fromName: names.get(id) ?? '' }))).then(() =>
          emit(`Queued ${plural(ids.length, 'item')} for replace`)
        );
      })
      .catch((err) => {
        console.error('Add to replace list failed', err);
        emit(`Add to replace list failed: ${err}`);
      });
  }

  function selectFloors(baseZ: number, range: FloorRange) {
    setMenu(null);
    const footprint = [...selection.entries.current.values()].filter((t) => t.z === baseZ);
    if (footprint.length === 0) {
      emit('Nothing selected on this floor');
      return;
    }
    const fromZ = Math.min(range.startZ, range.endZ);
    const toZ = Math.max(range.startZ, range.endZ);
    const shift = inputs.current.compensateSelection ? floorShift() : { x: 0, y: 0 };
    const tiles: SelTile[] = [];
    selection.dropMarkersOffFloor(baseZ >= fromZ && baseZ <= toZ ? baseZ : null);
    for (let z = fromZ; z <= toZ; z++) {
      const dx = (z - baseZ) * shift.x;
      const dy = (z - baseZ) * shift.y;
      const keys = new Set<string>();
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const t of footprint) {
        const x = t.x - dx;
        const y = t.y - dy;
        if (x < 0 || y < 0) continue;
        tiles.push({ x, y, z, all: z === baseZ ? t.all : true });
        keys.add(`${x},${y}`);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
      if (z !== baseZ && keys.size > 0) selectMarkersInBox(z, minX, minY, maxX, maxY, (x, y) => keys.has(`${x},${y}`));
    }
    selection.setTiles(tiles);
    const floors = toZ - fromZ + 1;
    emit(`Selected ${plural(tiles.length, 'tile')} across ${plural(floors, 'floor')}`);
  }

  function cutSelected() {
    void copySelected(true).then((n) => {
      if (n === 0) {
        emit('Nothing to cut');
        return;
      }
      deleteSelected(true);
      emit(`Cut ${plural(n, 'tile')}`);
    });
  }

  function pasteAt(pos: Position) {
    if (clipboardCount.current === 0) {
      emit('Clipboard empty');
      return;
    }
    const count = clipboardCount.current;
    pasteSelection(inputs.current.map.id, pos.x, pos.y, pos.z, inputs.current.mergePaste)
      .then((touched) => refetchTagged(touched))
      .then(() => {
        atlas.version.current++;
        emit(`Pasted ${plural(count, 'tile')}`);
      })
      .catch((err) => {
        console.error('Paste failed', err);
        emit(`Paste failed: ${err}`);
      });
  }

  function copyText(text: string) {
    navigator.clipboard?.writeText(text).catch((err) => console.error('Clipboard write failed', err));
  }

  function copyPosition(pos: Position) {
    const text = formatPosition(inputs.current.copyPositionFormat, pos);
    copyText(text);
    emit(`Copied ${text}`);
  }

  async function brushPreview(
    paint: number,
    clickedClientId: number
  ): Promise<{ preview: string | undefined; cols: number; rows: number }> {
    try {
      const [clientId] = await mapClientIds([paint]);
      const thing = clientId ? inputs.current.items.get(clientId) : undefined;
      if (thing) {
        await loadSprites(inputs.current.sprPath, thing.spriteIndex, inputs.current.transparency, atlas.data.current);
        const preview = buildItemPreview(thing, atlas.data.current);
        if (preview) return { preview, cols: thing.width ?? 1, rows: thing.height ?? 1 };
      }
    } catch (err) {
      console.error('Ground preview failed', err);
    }
    const fallback = inputs.current.items.get(clickedClientId);
    return { preview: buildItemPreview(fallback, atlas.data.current), cols: fallback?.width ?? 1, rows: fallback?.height ?? 1 };
  }

  async function selectGround(item: HoverItem) {
    const thing = inputs.current.items.get(item.clientId);
    const ref = brushForItem(item.serverId);
    if (ref?.kind === 'ground') {
      const paint = ref.paint ?? item.serverId;
      const { preview, cols, rows } = await brushPreview(paint, item.clientId);
      inputs.current.onSelectBrush({
        key: `ground-${paint}`,
        name: ref.name,
        kind: 'ground',
        serverId: paint,
        isGround: true,
        cols,
        rows,
        preview
      });
      inputs.current.onRevealBrush?.('terrain', ref.look ?? paint, ref.name);
      emit(`Selected "${ref.name}"`);
      setMenu(null);
      return;
    }
    inputs.current.onSelectBrush({
      key: `ground-${item.serverId}`,
      name: item.name || `Item ${item.serverId}`,
      kind: 'ground',
      serverId: item.serverId,
      isGround: true,
      cols: thing?.width ?? 1,
      rows: thing?.height ?? 1,
      preview: buildItemPreview(thing, atlas.data.current)
    });
    inputs.current.onRevealBrush?.('terrain', item.serverId);
    emit(`Selected "${item.name || `Item ${item.serverId}`}"`);
    setMenu(null);
  }

  async function selectTileBrush(ref: TileBrushRef) {
    if (ref.kind === 'ground') return selectGround(ref.item);
    const indexed = brushForItem(ref.item.serverId);
    const paint = indexed?.paint ?? ref.item.serverId;
    const wallLike = ref.kind === 'wall' || ref.kind === 'door';
    const { preview, cols, rows } = await brushPreview(paint, ref.item.clientId);
    inputs.current.onSelectBrush({
      key: `${ref.kind}-${paint}`,
      name: ref.name,
      kind: wallLike ? 'wall' : 'doodad',
      serverId: paint,
      isGround: false,
      cols,
      rows,
      preview
    });
    inputs.current.onRevealBrush?.(wallLike ? 'terrain' : 'doodad', indexed?.look ?? paint, ref.name);
    emit(`Selected "${ref.name}"`);
    setMenu(null);
  }

  function applyHistory(pairs: [number, number][]) {
    if (pairs.length === 0) return;
    Promise.all(pairs.map(([z, key]) => refetchChunkNow((key >>> 16) * CHUNK, (key & 0xffff) * CHUNK, z)))
      .then(() => {
        atlas.version.current++;
        const tile = scene.hoveredTile.current;
        if (tile) inputs.current.onSelect(toSelected(hoverAt(tile)));
      })
      .catch((err) => console.error('Failed to refresh after history', err));
  }

  async function undo() {
    let r: EditResult;
    try {
      r = await undoEdit(inputs.current.map.id);
    } catch (err) {
      console.error('Undo failed', err);
      emit('Undo failed');
      return;
    }
    if (!r.applied) {
      emit('Nothing to undo');
      return;
    }
    const penRestored = applySidecar(r.sidecar);
    if (r.touched.length > 0) applyHistory(r.touched);
    emit(penRestored ? 'Undo - pen path back to edit' : 'Undo');
  }

  async function redo() {
    let r: EditResult;
    try {
      r = await redoEdit(inputs.current.map.id);
    } catch (err) {
      console.error('Redo failed', err);
      emit('Redo failed');
      return;
    }
    if (!r.applied) {
      emit('Nothing to redo');
      return;
    }
    applySidecar(r.sidecar);
    if (r.touched.length > 0) applyHistory(r.touched);
    emit('Redo');
  }

  function onMouseDown(e: React.MouseEvent) {
    if (modalOpen.current) return;
    if (e.button === 1) {
      e.preventDefault();
      camera.beginPan(e);
      return;
    }
    if (e.button === 2 && !e.altKey) {
      cancelActiveDrag();
      cancelGhosts();
    }
    if (e.button === 2 && e.altKey) {
      e.preventDefault();
      sizeDrag.current = { startX: e.clientX, startSize: inputs.current.brushSize };
      return;
    }
    if (e.button !== 0) return;

    if (spaceRef.current) {
      e.preventDefault();
      camera.beginPan(e);
      return;
    }

    if (inputs.current.huntAreaSelecting) {
      const pos = tileAt(e);
      scene.huntAreaDrag.current = { start: pos, cur: pos };
      return;
    }

    if (huntEditingActive()) {
      const pos = tileAt(e);
      const ni = huntNodeAt(pos);
      if (ni >= 0) {
        scene.huntDrag.current = { index: ni, moved: false };
        scene.huntSelected.current = ni;
        return;
      }
      if (inputs.current.huntRouteAdding || huntEdgeAt(pos)) {
        if (!addHuntNode(pos)) emit('Click a walkable tile inside the hunt');
        return;
      }
    }

    if (scene.importGhost.current) {
      const pos = tileAt(e);
      inputs.current.onImportDrop?.(pos);
      return;
    }

    if (scene.pasteGhost.current) {
      const pos = tileAt(e);
      scene.pasteGhost.current = null;
      pasteAt(pos);
      return;
    }

    if (inputs.current.placingWaypoint) {
      const pos = tileAt(e);
      const wps = inputs.current.waypoints ?? emptyMapWaypoints();
      editWaypoints(moveWaypoint(wps, inputs.current.placingWaypoint, pos));
      selection.clear();
      selection.selectWaypoint(pos);
      inputs.current.onPlaceWaypoint();
      return;
    }

    const tool = inputs.current.activeTool;
    if (tool === 'pen') {
      penDown(e);
      return;
    }
    if (tool === 'bucket' || tool === 'wand') {
      floodAt(tileAt(e), tool === 'bucket', {
        contiguous: inputs.current.floodContiguous !== e.ctrlKey,
        ignoreReference: e.altKey
      });
      return;
    }
    const brush = inputs.current.activeBrush;
    const canBrush = tool === 'brush' && brush != null && brush.serverId != null;
    if (canBrush && e.altKey && brush!.kind === 'ground') {
      const anchor = tileAt(e);
      replaceAnchor.current = [anchor.x, anchor.y];
    } else {
      replaceAnchor.current = null;
    }
    const zoneTool = isZoneTool(tool);
    if (
      e.shiftKey &&
      (tool === 'select' ||
        tool === 'eraser' ||
        tool === 'borderize' ||
        zoneTool ||
        canBrush ||
        tool === 'house' ||
        tool === 'custom_zone')
    ) {
      const pos = tileAt(e);
      selection.box.current = { startTile: pos, curTile: pos, additive: e.ctrlKey };
      setBoxing(true);
      updateBoxPreview();
      return;
    }
    if (canBrush) {
      if (e.altKey && !e.ctrlKey && brush!.kind === 'doodad') {
        const pos = tileAt(e);
        cycleDoodad(inputs.current.map.id, pos.z, pos.x, pos.y, brush!.serverId!, brush!.name)
          .then((touched) => {
            if (touched.length === 0) {
              emit(`No ${brush!.name} variant to cycle here`);
              return;
            }
            return refetchTagged(touched);
          })
          .catch((err) => console.error('Failed to cycle doodad', err));
        return;
      }
      if (e.ctrlKey) {
        scene.erasing.current = true;
        scene.eraseBrushId.current = brush!.serverId!;
        scene.lastPaintKey.current = null;
        eraseBrushAt(tileAt(e), brush!.serverId!);
        return;
      }
      scene.painting.current = true;
      scene.lastPaintKey.current = null;
      paintAt(tileAt(e));
      return;
    }
    if (zoneTool) {
      zonePainting.current = true;
      zoneMode.current = { flag: ZONE_TOOL_FLAG[tool], set: !e.ctrlKey };
      scene.lastPaintKey.current = null;
      paintZoneAt(tileAt(e));
      return;
    }
    if (tool === 'house') {
      const houseId = inputs.current.activeHouseId;
      if (houseId == null) {
        emit('Select a house first');
        return;
      }
      housePainting.current = true;
      houseMode.current = { houseId, set: !e.ctrlKey };
      scene.lastPaintKey.current = null;
      housePaintAt(tileAt(e));
      return;
    }
    if (tool === 'house_exit') {
      setHouseExit(tileAt(e));
      return;
    }
    if (tool === 'custom_zone') {
      const mode = inputs.current.customZoneMode;
      if (mode !== 'polygon') scene.customZonePolygon.current = null;
      if (e.altKey) pickCustomZoneAt(tileAt(e));
      else if (mode === 'fill') void customZoneFill(tileAt(e), !e.ctrlKey);
      else if (mode === 'polygon') customZonePolygonClick(tileAt(e), e.ctrlKey);
      else beginCustomZoneStroke(tileAt(e), !e.ctrlKey);
      return;
    }
    if (tool === 'brush' && brush && brush.kind === 'creature') {
      if (e.ctrlKey) beginMarkerEraseStroke(e, true);
      else beginCreatureStroke(e);
      return;
    }
    if (tool === 'spawn') {
      const pos = tileAt(e);
      const base = inputs.current.spawns ?? emptyMapSpawns();
      editSpawns(placeSpawn(base, pos, inputs.current.spawnRadius));
      selection.clear();
      selection.selectSpawn(pos);
      emit('Spawn placed');
      return;
    }
    if (tool === 'eraser') {
      if (inputs.current.eraserMode === 'creatures') {
        beginMarkerEraseStroke(e);
        return;
      }
      scene.erasing.current = true;
      scene.lastPaintKey.current = null;
      eraseAt(tileAt(e));
      return;
    }
    if (tool === 'borderize') {
      borderizing.current = true;
      borderizeRemove.current = e.ctrlKey;
      scene.lastPaintKey.current = null;
      borderizeAt(tileAt(e), e.ctrlKey);
      return;
    }

    const pos = tileAt(e);
    if ((e.ctrlKey || e.metaKey) && tool === 'select') {
      if (spawnCenterAt(pos)) selection.toggleSpawn(pos);
      else if (creatureAt(pos)) selection.toggleCreature(pos);
      else if (hoverAt(pos).hasTile) selection.toggleTile(pos);
      inputs.current.onSelect(toSelected(hoverAt(pos)));
      return;
    }
    if (selectByPriority(pos)) {
      beginMarkerDrag(e, pos);
    } else {
      const onSel = selection.entries.current.has(`${pos.z},${pos.x},${pos.y}`);
      if (!onSel && !hoverAt(pos).hasTile) {
        selection.clear();
        inputs.current.onSelect(null);
        return;
      }
      if (!onSel) selection.selectTile(pos, false);
      scene.moveDest.current = pos;
      scene.moveDrag.current = { from: pos, startX: e.clientX, startY: e.clientY, active: false };
    }
    inputs.current.onSelect(toSelected(hoverAt(pos)));
  }

  function onMouseMove(e: React.MouseEvent) {
    if (modalOpen.current) return;
    scene.ctrlDown.current = e.ctrlKey;
    const canvasEl = canvasRef.current;
    if (canvasEl) {
      const r = canvasEl.getBoundingClientRect();
      scene.mouseScreen.current = { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    if (sizeDrag.current) {
      const sd = sizeDrag.current;
      const next = clampBrushSize(sd.startSize + ((e.clientX - sd.startX) / SIZE_DRAG_PX) * BRUSH_SIZE_STEP);
      if (next !== inputs.current.brushSize) inputs.current.onBrushSize(next);
      return;
    }
    if (scene.huntAreaDrag.current) {
      scene.huntAreaDrag.current.cur = tileAt(e);
      return;
    }
    if (scene.huntDrag.current && scene.huntSession.current) {
      const s = scene.huntSession.current;
      const idx = scene.huntDrag.current.index;
      const pos = tileAt(e);
      const snap = nearestWalkable(s.mask, pos.x - s.minX, pos.y - s.minY, 3);
      if (snap) {
        const cur = s.nodes[idx];
        if (cur.x !== snap.x || cur.y !== snap.y) {
          markRouteEdited(s);
          s.nodes[idx] = snap;
          scene.huntDrag.current.moved = true;
          rebuildHuntRoute();
        }
      }
      return;
    }
    if (inputs.current.activeTool === 'pen') penMove(e);
    if (markerEraseStroke.current) {
      applyMarkerEraseAt(tileAt(e));
    } else if (creatureStroke.current) {
      applyCreatureAt(tileAt(e));
    } else if (scene.painting.current) {
      paintAt(tileAt(e));
    } else if (zonePainting.current) {
      paintZoneAt(tileAt(e));
    } else if (housePainting.current) {
      housePaintAt(tileAt(e));
    } else if (customZoneStroke.current) {
      customZonePaintAt(tileAt(e));
    } else if (scene.erasing.current) {
      if (scene.eraseBrushId.current != null) eraseBrushAt(tileAt(e), scene.eraseBrushId.current);
      else eraseAt(tileAt(e));
    } else if (borderizing.current) {
      borderizeAt(tileAt(e), borderizeRemove.current);
    } else if (camera.panMove(e)) {
      // panned
    } else if (selection.box.current) {
      selection.box.current.curTile = tileAt(e);
      updateBoxPreview();
    } else if (scene.moveDrag.current) {
      const md = scene.moveDrag.current;
      if (!md.active) {
        const dx = e.clientX - md.startX;
        const dy = e.clientY - md.startY;
        if (dx * dx + dy * dy > MOVE_THRESHOLD_SQ) {
          md.active = true;
          setMoving(true);
        }
      }
      if (md.active) scene.moveDest.current = tileAt(e);
    }
    if (menu) return;
    const pos = tileAt(e);
    scene.hoveredTile.current = pos;
    const key = `${pos.x},${pos.y},${pos.z}`;
    if (key !== scene.lastHoverKey.current) {
      scene.lastHoverKey.current = key;
      inputs.current.onHover(hoverAt(pos));
    }
  }

  function onMouseUp() {
    if (sizeDrag.current) {
      sizeDrag.current = null;
      emit(`Brush size ${inputs.current.brushSize}`);
      return;
    }
    penUp();
    if (scene.huntDrag.current) {
      const moved = scene.huntDrag.current.moved;
      scene.huntDrag.current = null;
      if (moved) rescatterHunt(undefined, true);
      return;
    }
    if (scene.huntAreaDrag.current) {
      const d = scene.huntAreaDrag.current;
      scene.huntAreaDrag.current = null;
      const area = {
        minX: Math.min(d.start.x, d.cur.x),
        minY: Math.min(d.start.y, d.cur.y),
        maxX: Math.max(d.start.x, d.cur.x),
        maxY: Math.max(d.start.y, d.cur.y),
        z: d.start.z
      };
      scene.huntArea.current = area;
      inputs.current.onHuntArea(area);
      inputs.current.onHuntAreaSelecting(false);
      emit(`Hunt area: ${area.maxX - area.minX + 1} x ${area.maxY - area.minY + 1}`);
      return;
    }
    const bs = selection.box.current;
    if (bs) {
      selection.box.current = null;
      setBoxing(false);
      const tool = inputs.current.activeTool;
      const holdGhost = tool === 'brush' && !bs.additive;
      if (!holdGhost) clearBoxPreview();
      if (tool === 'brush') {
        if (bs.additive) eraseBrushBox(bs);
        else paintBox(bs);
      } else if (tool === 'eraser') {
        eraseBox(bs);
      } else if (tool === 'borderize') {
        borderizeBox(bs, bs.additive);
      } else if (isZoneTool(tool)) {
        paintZoneBox(bs, !bs.additive);
      } else if (tool === 'house') {
        housePaintBox(bs, !bs.additive);
      } else if (tool === 'custom_zone') {
        void customZonePaintBox(bs, !bs.additive);
      } else {
        const boxes = selectionFloorBoxes(
          bs.startTile.z,
          inputs.current.selectionMode,
          inputs.current.compensateSelection,
          bs.startTile.x,
          bs.startTile.y,
          bs.curTile.x,
          bs.curTile.y
        );
        boxes.forEach((b, i) => selection.selectBox(b.z, b.ax, b.ay, b.bx, b.by, bs.additive || i > 0));
        for (const b of boxes) selectMarkersInBox(b.z, b.ax, b.ay, b.bx, b.by);
        inputs.current.onSelect(toSelected(hoverAt(bs.curTile)));
        emit(`Selected ${plural(selection.entries.current.size, 'tile')}`);
      }
    }
    finishMove();
    finishCreatureStroke();
    finishMarkerEraseStroke();
    camera.endPan();
    resetStrokes();
  }

  function onDoubleClick(e: React.MouseEvent) {
    if (inputs.current.activeTool === 'pen') penFinish();
    if (inputs.current.activeTool === 'custom_zone' && scene.customZonePolygon.current) finishCustomZonePolygon(!e.ctrlKey);
  }

  function onMouseLeave() {
    if (menu) return;
    if (camera.panning) return;
    selection.box.current = null;
    setBoxing(false);
    clearBoxPreview();
    finishMove();
    finishCreatureStroke();
    finishMarkerEraseStroke();
    resetStrokes();
    sizeDrag.current = null;
    scene.lastHoverKey.current = null;
    scene.hoveredTile.current = null;
    scene.mouseScreen.current = null;
    inputs.current.onHover(null);
  }

  function goTo(pos: Position) {
    camera.centerOn(pos);
    inputs.current.onFloorChange(pos.z);
    setMenu(null);
    setGotoForm(null);
  }

  function onContextMenu(e: React.MouseEvent) {
    e.preventDefault();
    if (e.altKey || sizeDrag.current) return;
    if (modalOpen.current || !canvasRef.current) return;
    if (huntEditingActive()) {
      const ni = huntNodeAt(tileAt(e));
      if (ni >= 0) {
        const s = scene.huntSession.current!;
        markRouteEdited(s);
        s.nodes.splice(ni, 1);
        scene.huntSelected.current = null;
        scene.huntDrag.current = null;
        rebuildHuntRoute();
        rescatterHunt(undefined, true);
        emit(`Removed box - ${s.nodes.length} left`);
        return;
      }
    }
    if (inputs.current.activeTool === 'pen') {
      penCancel();
      return;
    }
    enterSelectionMode();
    const tile = tileAt(e);
    const info = hoverAt(tile);
    const selKey = `${tile.z},${tile.x},${tile.y}`;
    const keepSelection =
      selection.entries.current.has(selKey) || selection.spawns.current.has(selKey) || selection.creatures.current.has(selKey);
    if (!keepSelection && !selectByPriority(tile)) selection.selectTile(tile, false);
    inputs.current.onSelect(toSelected(info));
    inputs.current.onHover(info);
    const dest = inputs.current.map.teleports.get(`${tile.x},${tile.y},${tile.z}`) ?? null;
    const spawnSel = selection.spawn.current;
    const creatureSel = selection.creature.current;
    const waypointSel = selection.waypoint.current;
    const onMarker = !!spawnSel || !!creatureSel || !!waypointSel;
    const ct = tiles.get(Math.floor(tile.x / CHUNK), Math.floor(tile.y / CHUNK), tile.z, scene.frameTick.current);
    let houseId: number | null = null;
    if (ct) {
      for (let i = 0; i < ct.tileX.length; i++) {
        if (ct.tileX[i] === tile.x && ct.tileY[i] === tile.y) {
          houseId = ct.houseIds[i] || null;
          break;
        }
      }
    }
    const top = onMarker ? null : info.item;
    setMenu({
      clientX: e.clientX,
      clientY: e.clientY,
      tile,
      dest,
      item: top,
      brushes: onMarker ? [] : tileBrushes(tile),
      spawn: spawnSel ? { x: spawnSel.x, y: spawnSel.y, z: spawnSel.z } : null,
      creature: creatureSel ? { x: creatureSel.x, y: creatureSel.y, z: creatureSel.z } : creatureAt(tile) ? tile : null,
      waypoint: waypointSel ? { x: waypointSel.x, y: waypointSel.y, z: waypointSel.z } : null,
      houseId,
      hasSelection:
        selection.entries.current.size > 0 ||
        selection.spawns.current.size > 0 ||
        selection.creatures.current.size > 0 ||
        !!selection.spawn.current ||
        !!selection.creature.current ||
        !!selection.waypoint.current,
      canPaste: clipboardCount.current > 0
    });
  }

  function selectRaw(item: HoverItem) {
    const thing = inputs.current.items.get(item.clientId);
    inputs.current.onSelectBrush({
      key: `raw-${item.serverId}`,
      name: item.name || `Item ${item.serverId}`,
      kind: 'rawItem',
      serverId: item.serverId,
      isGround: thing?.isGround ?? false,
      cols: thing?.width ?? 1,
      rows: thing?.height ?? 1,
      preview: buildItemPreview(thing, atlas.data.current)
    });
    inputs.current.onRevealBrush?.('raw', item.serverId);
    setMenu(null);
  }

  function switchDoorAt(pos: Position) {
    setMenu(null);
    switchDoor(inputs.current.map.id, pos.z, pos.x, pos.y)
      .then((touched) => {
        if (touched.length === 0) {
          emit('No door variant available');
          return;
        }
        refetchKeysNow(touched, pos.z);
        emit('Door switched');
      })
      .catch((err) => {
        console.error('Failed to switch door', err);
        emit('Switch door failed');
      });
  }

  function selectHouse(houseId: number) {
    inputs.current.onSelectHouse(houseId);
    setMenu(null);
  }

  function selectCreatureBrush(pos: Position) {
    const key = `${pos.z},${Math.floor(pos.x / CHUNK)},${Math.floor(pos.y / CHUNK)}`;
    const c = inputs.current.spawns?.byChunk.get(key)?.find((p) => p.x === pos.x && p.y === pos.y);
    if (!c) return;
    inputs.current.onSelectBrush({
      key: `creature:${c.name}`,
      name: c.name,
      kind: 'creature',
      isGround: false,
      lookType: c.lookType,
      isNpc: c.isNpc,
      head: c.head,
      body: c.body,
      legs: c.legs,
      feet: c.feet
    });
    inputs.current.onRevealBrush?.('creature', 0, c.name);
    setMenu(null);
  }

  React.useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  React.useEffect(() => {
    const sync = (e: KeyboardEvent) => {
      scene.ctrlDown.current = e.ctrlKey;
      if (inputs.current.activeTool === 'pen' && !penDrag.current) {
        const ctrl = e.ctrlKey || e.metaKey;
        setPenCursorIfChanged(penCursorFor(ctrl, e.altKey));
        penHot.current = penHotFor(ctrl, e.altKey);
      }
    };
    const clear = () => {
      scene.ctrlDown.current = false;
    };
    window.addEventListener('keydown', sync);
    window.addEventListener('keyup', sync);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('keydown', sync);
      window.removeEventListener('keyup', sync);
      window.removeEventListener('blur', clear);
    };
  }, []);

  React.useEffect(() => {
    const pending = listen(REPLACE_ITEM_EVENTS.selectionRequest, () => {
      const sel = [...selection.entries.current.values()];
      void emitEvent(REPLACE_ITEM_EVENTS.selection, {
        zs: sel.map((t) => t.z),
        xs: sel.map((t) => t.x),
        ys: sel.map((t) => t.y),
        all: sel.map((t) => t.all)
      });
    });
    return () => {
      void pending.then((fn) => fn());
    };
  }, []);

  React.useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      setSpaceHeld(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };
    const blur = () => setSpaceHeld(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (inputs.current.activeTool === 'custom_zone' && scene.customZonePolygon.current) {
        if (e.key === 'Enter') {
          e.preventDefault();
          finishCustomZonePolygon(!e.ctrlKey);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          scene.customZonePolygon.current = null;
          emit('Polygon cancelled');
          return;
        }
        if (e.key === 'Backspace') {
          e.preventDefault();
          const points = scene.customZonePolygon.current.points;
          points.pop();
          if (!points.length) scene.customZonePolygon.current = null;
          return;
        }
      }
      if (inputs.current.activeTool === 'pen') {
        if (e.key === 'Enter') {
          e.preventDefault();
          penFinish();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          penCancel();
          return;
        }
      }
      if (e.key === 'Escape' && inputs.current.placingWaypoint) {
        inputs.current.onPlaceWaypoint();
        return;
      }
      if (e.key === 'Escape' && scene.pasteGhost.current) {
        scene.pasteGhost.current = null;
        emit('Paste cancelled');
        return;
      }
      if (modalOpen.current) return;
      if (e.key === 'Escape' && clearSelection()) return;
      const id = matchKeybind(e, EDIT_KEYBINDS);
      if (!id) return;
      if (id === 'edit.delete') {
        if (
          !selection.entries.current.size &&
          !selection.spawn.current &&
          !selection.creature.current &&
          !selection.waypoint.current
        )
          return;
        e.preventDefault();
        deleteSelected();
        return;
      }
      e.preventDefault();
      if (id === 'edit.fillSelection') fillSelection();
      else if (id === 'edit.redo') redo();
      else if (id === 'edit.undo') undo();
      else if (id === 'edit.copy') copySelected();
      else if (id === 'edit.clearSelection') clearSelection();
      else if (id === 'edit.cut') cutSelected();
      else if (clipboardCount.current === 0) emit('Clipboard empty');
      else {
        scene.pasteGhost.current = clipboardGhostSource.current ?? [];
        emit('Click to paste, Esc to cancel');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return {
    handlers: { onMouseDown, onMouseMove, onMouseUp, onMouseLeave, onContextMenu, onDoubleClick },
    pen: { anchorsRef: penAnchors, hoverRef: penHover, hotRef: penHot },
    penCursor,
    moving,
    boxing,
    spaceHeld,
    menu,
    gotoForm,
    spawnForm,
    creatureForm,
    beginSpawnResize,
    beginHuntAreaResize,
    submitSpawnForm,
    closeSpawnForm: () => setSpawnForm(null),
    spawnProperties: openSpawnProperties,
    submitCreatureForm,
    closeCreatureForm: () => setCreatureForm(null),
    creatureProperties: openCreatureProperties,
    selectCreature: selectCreatureBrush,
    waypointForm,
    submitWaypointForm,
    closeWaypointForm: () => setWaypointForm(null),
    waypointProperties: openWaypointProperties,
    addWaypointHere,
    editWaypoints,
    selectRaw,
    selectTileBrush,
    itemBrushes,
    switchDoorAt,
    selectHouse,
    generate,
    huntPreview,
    rescatterHunt,
    syncHuntFloor,
    generateHunt,
    deleteHuntZoneMonsters,
    clearHunt,
    clearHuntPreview,
    goTo,
    cut: () => {
      cutSelected();
      setMenu(null);
    },
    copy: () => {
      copySelected();
      setMenu(null);
    },
    paste: (pos: Position) => {
      pasteAt(pos);
      setMenu(null);
    },
    deleteSelected: () => {
      deleteSelected();
      setMenu(null);
    },
    copyPosition: (pos: Position) => {
      copyPosition(pos);
      setMenu(null);
    },
    addToReplaceList,
    selectFloors,
    copyText: (text: string) => {
      copyText(text);
      emit('Copied to clipboard');
      setMenu(null);
    },
    openGoto: (tile: Position) => {
      setGotoForm(tile);
      setMenu(null);
    },
    closeGoto: () => setGotoForm(null),
    refetchTagged,
    invalidateTagged
  };
}
