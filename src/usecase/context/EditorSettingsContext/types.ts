import React from 'react';

import { ZoneVisibility } from '~/domain/zones';
import { SelectionMode } from '~/usecase/floors';
import { AutoSaveMode } from '~/adapter/preferences';
import { TooltipTypes, TooltipTypeKey } from '~/domain/tooltips';

export interface EditorSettingsValue {
  automagic: boolean;
  doorLocked: boolean;
  eraserLeaveUnique: boolean;
  groundBlocksFill: boolean;
  floodContiguous: boolean;
  showSpawns: boolean;
  showCreatures: boolean;
  showWaypoints: boolean;
  showHouses: boolean;
  showBlocking: boolean;
  showAnimation: boolean;
  showTechnical: boolean;
  showLights: boolean;
  showShade: boolean;
  showTooltips: boolean;
  tooltipTypes: TooltipTypes;
  showRenderStats: boolean;
  selectionMode: SelectionMode;
  compensateSelection: boolean;
  spawnSize: number;
  spawnTime: number;
  autoCreateSpawn: boolean;
  eraseMonsters: boolean;
  eraseSpawns: boolean;
  defaultFloor: number;
  undoSteps: number;
  undoMemoryMb: number;
  mergePaste: boolean;
  fillAreaSize: number;
  copyPositionFormat: string;
  infiniteMouse: boolean;
  autoSave: AutoSaveMode;
  autoSaveDelay: number;
  zoneVisibility: ZoneVisibility;
  reloadEditor: () => void;
  reloadGeneral: () => void;
  toggleSpawns: () => void;
  toggleAutomagic: () => void;
  toggleDoorLocked: () => void;
  toggleEraserLeaveUnique: () => void;
  toggleGroundBlocksFill: () => void;
  toggleFloodContiguous: () => void;
  toggleCreatures: () => void;
  toggleWaypoints: () => void;
  toggleHouses: () => void;
  toggleBlocking: () => void;
  toggleAnimation: () => void;
  toggleTechnical: () => void;
  toggleLights: () => void;
  toggleShade: () => void;
  toggleTooltips: () => void;
  toggleTooltipType: (key: TooltipTypeKey) => void;
  toggleTooltipTypes: (keys: TooltipTypeKey[]) => void;
  toggleRenderStats: () => void;
  setSelectionMode: (mode: SelectionMode) => void;
  toggleCompensateSelection: () => void;
  toggleZone: (key: keyof ZoneVisibility) => void;
  setAllZones: (visible: boolean) => void;
}

export interface EditorSettingsProviderProps {
  children: React.ReactNode;
}
