import React from 'react';

import { setDoorLocked } from '~/adapter/map';
import { SelectionMode } from '~/usecase/floors';
import { useSetting } from '~/usecase/hooks/useSetting';
import { ZoneVisibility, DEFAULT_ZONE_VISIBILITY } from '~/domain/zones';
import { TooltipTypes, TooltipTypeKey, DEFAULT_TOOLTIP_TYPES } from '~/domain/tooltips';
import { loadEditorConfig, loadGeneralConfig, defaultEditorConfig, defaultGeneralConfig } from '~/adapter/preferences';

import { EditorSettingsValue, EditorSettingsProviderProps } from './types';

const EditorSettingsContext = React.createContext({} as EditorSettingsValue);

const reviveZones = (stored: ZoneVisibility): ZoneVisibility => ({ ...DEFAULT_ZONE_VISIBILITY, ...stored });

const reviveTooltipTypes = (stored: TooltipTypes): TooltipTypes => ({ ...DEFAULT_TOOLTIP_TYPES, ...stored });

export const EditorSettingsProvider = ({ children }: EditorSettingsProviderProps) => {
  const [automagic, setAutomagic] = useSetting('automagic', true);
  const [doorLocked, setDoorLockedSetting] = useSetting('doorLocked', false);
  const [eraserLeaveUnique, setEraserLeaveUnique] = useSetting('eraserLeaveUnique', false);
  const [groundBlocksFill, setGroundBlocksFill] = useSetting('groundBlocksFill', true);
  const [floodContiguous, setFloodContiguous] = useSetting('floodContiguous', true);
  const [showSpawns, setShowSpawns] = useSetting('showSpawns', true);
  const [showCreatures, setShowCreatures] = useSetting('showCreatures', true);
  const [showWaypoints, setShowWaypoints] = useSetting('showWaypoints', true);
  const [showHouses, setShowHouses] = useSetting('showHouses', true);
  const [showBlocking, setShowBlocking] = useSetting('showBlocking', false);
  const [showAnimation, setShowAnimation] = useSetting('showAnimation', false);
  const [showTechnical, setShowTechnical] = useSetting('showTechnical', false);
  const [showLights, setShowLights] = useSetting('showLights', false);
  const [showShade, setShowShade] = useSetting('showShade', true);
  const [showTooltips, setShowTooltips] = useSetting('showTooltips', true);
  const [tooltipTypes, setTooltipTypes] = useSetting<TooltipTypes>('tooltipTypes', DEFAULT_TOOLTIP_TYPES, {
    revive: reviveTooltipTypes
  });
  const [showRenderStats, setShowRenderStats] = useSetting('renderStatsVisible', false);
  const [selectionMode, setSelectionMode] = useSetting<SelectionMode>('selectionMode', 'current');
  const [compensateSelection, setCompensateSelection] = useSetting('compensateSelection', true);
  const [zoneVisibility, setZoneVisibility] = useSetting<ZoneVisibility>('zoneVisibility', DEFAULT_ZONE_VISIBILITY, {
    revive: reviveZones
  });

  const [spawnSize, setSpawnSize] = React.useState(defaultGeneralConfig.spawnSize);
  const [spawnTime, setSpawnTime] = React.useState(defaultGeneralConfig.spawnTime);
  const [autoCreateSpawn, setAutoCreateSpawn] = React.useState(defaultEditorConfig.autoCreateSpawn);
  const [eraseMonsters, setEraseMonsters] = React.useState(defaultEditorConfig.eraseMonsters);
  const [eraseSpawns, setEraseSpawns] = React.useState(defaultEditorConfig.eraseSpawns);
  const [defaultFloor, setDefaultFloor] = React.useState(defaultEditorConfig.defaultFloor);
  const [undoSteps, setUndoSteps] = React.useState(defaultEditorConfig.undoSteps);
  const [undoMemoryMb, setUndoMemoryMb] = React.useState(defaultEditorConfig.undoMemoryMb);
  const [mergePaste, setMergePaste] = React.useState(defaultEditorConfig.mergePaste);
  const [fillAreaSize, setFillAreaSize] = React.useState(defaultEditorConfig.fillAreaSize);
  const [copyPositionFormat, setCopyPositionFormat] = React.useState(defaultGeneralConfig.copyPositionFormat);
  const [infiniteMouse, setInfiniteMouse] = React.useState(defaultGeneralConfig.infiniteMouse);
  const [autoSave, setAutoSave] = React.useState(defaultGeneralConfig.autoSave);
  const [autoSaveDelay, setAutoSaveDelay] = React.useState(defaultGeneralConfig.autoSaveDelay);

  const reloadGeneral = React.useCallback(() => {
    void loadGeneralConfig().then((g) => {
      setSpawnSize(g.spawnSize);
      setSpawnTime(g.spawnTime);
      setCopyPositionFormat(g.copyPositionFormat);
      setInfiniteMouse(g.infiniteMouse);
      setAutoSave(g.autoSave);
      setAutoSaveDelay(g.autoSaveDelay);
    });
  }, []);

  const reloadEditor = React.useCallback(() => {
    void loadEditorConfig().then((e) => {
      setAutoCreateSpawn(e.autoCreateSpawn);
      setEraseMonsters(e.eraseMonsters);
      setEraseSpawns(e.eraseSpawns);
      setDefaultFloor(e.defaultFloor);
      setUndoSteps(e.undoSteps);
      setUndoMemoryMb(e.undoMemoryMb);
      setMergePaste(e.mergePaste);
      setFillAreaSize(e.fillAreaSize);
    });
  }, []);

  React.useEffect(reloadGeneral, [reloadGeneral]);
  React.useEffect(reloadEditor, [reloadEditor]);

  React.useEffect(() => {
    void setDoorLocked(doorLocked).catch(() => void 0);
  }, [doorLocked]);

  const toggleAutomagic = React.useCallback(() => setAutomagic((v) => !v), [setAutomagic]);
  const toggleDoorLocked = React.useCallback(() => setDoorLockedSetting((v) => !v), [setDoorLockedSetting]);
  const toggleEraserLeaveUnique = React.useCallback(() => setEraserLeaveUnique((v) => !v), [setEraserLeaveUnique]);
  const toggleGroundBlocksFill = React.useCallback(() => setGroundBlocksFill((v) => !v), [setGroundBlocksFill]);
  const toggleFloodContiguous = React.useCallback(() => setFloodContiguous((v) => !v), [setFloodContiguous]);
  const toggleSpawns = React.useCallback(() => setShowSpawns((v) => !v), [setShowSpawns]);
  const toggleCreatures = React.useCallback(() => setShowCreatures((v) => !v), [setShowCreatures]);
  const toggleWaypoints = React.useCallback(() => setShowWaypoints((v) => !v), [setShowWaypoints]);
  const toggleHouses = React.useCallback(() => setShowHouses((v) => !v), [setShowHouses]);
  const toggleBlocking = React.useCallback(() => setShowBlocking((v) => !v), [setShowBlocking]);
  const toggleAnimation = React.useCallback(() => setShowAnimation((v) => !v), [setShowAnimation]);
  const toggleTechnical = React.useCallback(() => setShowTechnical((v) => !v), [setShowTechnical]);
  const toggleLights = React.useCallback(() => setShowLights((v) => !v), [setShowLights]);
  const toggleShade = React.useCallback(() => setShowShade((v) => !v), [setShowShade]);
  const toggleTooltips = React.useCallback(() => setShowTooltips((v) => !v), [setShowTooltips]);
  const toggleTooltipType = React.useCallback(
    (key: TooltipTypeKey) => setTooltipTypes((v) => ({ ...v, [key]: !v[key] })),
    [setTooltipTypes]
  );
  const toggleTooltipTypes = React.useCallback(
    (keys: TooltipTypeKey[]) =>
      setTooltipTypes((v) => {
        const next = !keys.every((k) => v[k]);
        const updated = { ...v };
        for (const k of keys) updated[k] = next;
        return updated;
      }),
    [setTooltipTypes]
  );
  const toggleRenderStats = React.useCallback(() => setShowRenderStats((v) => !v), [setShowRenderStats]);
  const toggleCompensateSelection = React.useCallback(() => setCompensateSelection((v) => !v), [setCompensateSelection]);
  const toggleZone = React.useCallback(
    (key: keyof ZoneVisibility) => setZoneVisibility((v) => ({ ...v, [key]: !v[key] })),
    [setZoneVisibility]
  );
  const setAllZones = React.useCallback(
    (visible: boolean) => setZoneVisibility({ pz: visible, nopvp: visible, nologout: visible, pvp: visible }),
    [setZoneVisibility]
  );

  const value = React.useMemo<EditorSettingsValue>(
    () => ({
      automagic,
      doorLocked,
      eraserLeaveUnique,
      groundBlocksFill,
      floodContiguous,
      showSpawns,
      showCreatures,
      showWaypoints,
      showHouses,
      showBlocking,
      showAnimation,
      showTechnical,
      showLights,
      showShade,
      showTooltips,
      tooltipTypes,
      showRenderStats,
      selectionMode,
      compensateSelection,
      spawnSize,
      spawnTime,
      autoCreateSpawn,
      eraseMonsters,
      eraseSpawns,
      defaultFloor,
      undoSteps,
      undoMemoryMb,
      mergePaste,
      fillAreaSize,
      copyPositionFormat,
      infiniteMouse,
      autoSave,
      autoSaveDelay,
      zoneVisibility,
      reloadEditor,
      reloadGeneral,
      toggleSpawns,
      toggleAutomagic,
      toggleDoorLocked,
      toggleEraserLeaveUnique,
      toggleGroundBlocksFill,
      toggleFloodContiguous,
      toggleCreatures,
      toggleWaypoints,
      toggleHouses,
      toggleBlocking,
      toggleAnimation,
      toggleTechnical,
      toggleLights,
      toggleShade,
      toggleTooltips,
      toggleTooltipType,
      toggleTooltipTypes,
      toggleRenderStats,
      setSelectionMode,
      toggleCompensateSelection,
      toggleZone,
      setAllZones
    }),
    [
      automagic,
      doorLocked,
      eraserLeaveUnique,
      groundBlocksFill,
      floodContiguous,
      showSpawns,
      showCreatures,
      showWaypoints,
      showHouses,
      showBlocking,
      showAnimation,
      showTechnical,
      showLights,
      showShade,
      showTooltips,
      tooltipTypes,
      showRenderStats,
      selectionMode,
      compensateSelection,
      spawnSize,
      spawnTime,
      autoCreateSpawn,
      eraseMonsters,
      eraseSpawns,
      defaultFloor,
      undoSteps,
      undoMemoryMb,
      mergePaste,
      fillAreaSize,
      copyPositionFormat,
      infiniteMouse,
      autoSave,
      autoSaveDelay,
      zoneVisibility,
      reloadEditor,
      reloadGeneral,
      toggleSpawns,
      toggleAutomagic,
      toggleDoorLocked,
      toggleEraserLeaveUnique,
      toggleGroundBlocksFill,
      toggleFloodContiguous,
      toggleCreatures,
      toggleWaypoints,
      toggleHouses,
      toggleBlocking,
      toggleAnimation,
      toggleTechnical,
      toggleLights,
      toggleShade,
      toggleTooltips,
      toggleTooltipType,
      toggleTooltipTypes,
      toggleRenderStats,
      setSelectionMode,
      toggleCompensateSelection,
      toggleZone,
      setAllZones
    ]
  );

  return <EditorSettingsContext.Provider value={value}>{children}</EditorSettingsContext.Provider>;
};

export const useEditorSettings = () => React.useContext(EditorSettingsContext);
