import { create } from 'zustand';
import { DEFAULT_STICKERS } from '../data/defaultStickers';
import { sceneRegistry } from '../three/sceneRegistry';
import type {
  DragSession,
  ModelAsset,
  PlacedSticker,
  SnapPreview,
  StickerAsset,
  Vec3,
  Vec4,
} from '../types/stickers';

const MAX_HISTORY = 40;

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36)}`;
}

/** Generates a distinct cloth-wave seed: [phase, freqMult, speedMult, waveAngleRad] */
export function randomWaveSeed(): Vec4 {
  return [
    Math.random() * Math.PI * 2,
    0.78 + Math.random() * 0.5,
    0.76 + Math.random() * 0.5,
    Math.random() * Math.PI * 2,
  ];
}

function fisherYates<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

interface StickerState {
  catalog: StickerAsset[];
  placedStickers: PlacedSticker[];
  selectedStickerId: string | null;
  dragSession: DragSession | null;
  activeModel: ModelAsset;
  sunlightGobo: boolean;
  nextLayerIndex: number;
  past: PlacedSticker[][];
  future: PlacedSticker[][];

  shuffleCatalog: () => void;
  addUserStickerAsset: (asset: Omit<StickerAsset, 'source'>) => void;
  setActiveModel: (model: ModelAsset) => void;

  selectSticker: (id: string | null) => void;

  startDockDrag: (
    assetId: string,
    clientX: number,
    clientY: number,
    initialWorldPos?: Vec3,
  ) => void;
  startSceneDrag: (
    stickerId: string,
    clientX: number,
    clientY: number,
    initialWorldPos: Vec3,
  ) => void;
  markDragMoved: () => void;
  commitDrag: (
    finalWorldPos: Vec3,
    finalSnap: SnapPreview | null,
  ) => { action: 'stuck' | 'floated' | 'selected' | 'cancelled'; stickerId?: string };
  cancelDrag: () => void;

  spawnFloatingFromDock: (assetId: string) => string;

  deleteSticker: (id: string) => PlacedSticker | null;
  clearAllStickers: () => void;
  undo: () => boolean;
  redo: () => boolean;
}

export const useStickerStore = create<StickerState>((set, get) => ({
  catalog: DEFAULT_STICKERS,
  placedStickers: [],
  selectedStickerId: null,
  dragSession: null,
  activeModel: {
    id: 'clay-cat',
    name: 'Clay Cat',
    url: '/models/clay-cat.glb',
    source: 'builtin',
  },
  sunlightGobo: true,
  nextLayerIndex: 1,
  past: [],
  future: [],

  shuffleCatalog: () =>
    set((state) => ({
      catalog: fisherYates(state.catalog),
    })),

  addUserStickerAsset: (asset) =>
    set((state) => ({
      catalog: [{ ...asset, source: 'user' }, ...state.catalog],
    })),

  setActiveModel: (model) =>
    set((state) => ({
      activeModel: model,
      past: [...state.past.slice(-(MAX_HISTORY - 1)), state.placedStickers],
      future: [],
      placedStickers: state.placedStickers.filter((s) => s.mode === 'floating'),
      selectedStickerId: null,
    })),

  selectSticker: (id) => {
    if (id !== null) sceneRegistry.markInteraction();
    set({ selectedStickerId: id });
  },

  startDockDrag: (assetId, clientX, clientY, initialWorldPos = [0, -1.6, 2.2]) => {
    const asset = get().catalog.find((a) => a.id === assetId);
    if (!asset) return;
    sceneRegistry.markInteraction();
    const twist = (Math.random() - 0.5) * 0.28;
    set({
      selectedStickerId: null,
      dragSession: {
        origin: 'dock',
        assetId,
        stickerId: null,
        worldPosition: initialWorldPos,
        twist,
        scale: asset.defaultScale,
        waveSeed: randomWaveSeed(),
        snapPreview: null,
        proximity: 0,
        startClientX: clientX,
        startClientY: clientY,
        hasMoved: true,
      },
    });
  },

  startSceneDrag: (stickerId, clientX, clientY, initialWorldPos) => {
    const existing = get().placedStickers.find((s) => s.id === stickerId);
    if (!existing) return;
    sceneRegistry.markInteraction();
    set({
      selectedStickerId: stickerId,
      dragSession: {
        origin: 'scene',
        assetId: existing.assetId,
        stickerId: existing.id,
        worldPosition: initialWorldPos,
        twist: existing.stuck?.twist ?? existing.floating.twist,
        scale: existing.scale,
        waveSeed: existing.floating.waveSeed,
        snapPreview: null,
        proximity: existing.mode === 'stuck' ? 1 : 0,
        startClientX: clientX,
        startClientY: clientY,
        hasMoved: false,
      },
    });
  },

  markDragMoved: () =>
    set((state) => {
      if (!state.dragSession || state.dragSession.hasMoved) return state;
      sceneRegistry.markInteraction();
      return {
        dragSession: {
          ...state.dragSession,
          hasMoved: true,
        },
      };
    }),

  commitDrag: (finalWorldPos, finalSnap) => {
    const state = get();
    const session = state.dragSession;
    if (!session) return { action: 'cancelled' };

    sceneRegistry.markInteraction();

    if (session.origin === 'scene' && !session.hasMoved && session.stickerId) {
      set({
        dragSession: null,
        selectedStickerId: session.stickerId,
      });
      return { action: 'selected', stickerId: session.stickerId };
    }

    const now = performance.now();
    const snapshot = state.placedStickers;
    const nextHistory = [...state.past.slice(-(MAX_HISTORY - 1)), snapshot];

    if (finalSnap) {
      if (session.origin === 'dock') {
        const id = uid('stk');
        const created: PlacedSticker = {
          id,
          assetId: session.assetId,
          mode: 'stuck',
          scale: session.scale,
          layerIndex: state.nextLayerIndex,
          settledAt: now,
          floating: {
            position: finalSnap.worldPosition,
            twist: finalSnap.twist,
            waveSeed: session.waveSeed,
          },
          stuck: {
            localPosition: finalSnap.localPosition,
            localNormal: finalSnap.localNormal,
            twist: finalSnap.twist,
          },
        };
        set({
          placedStickers: [...state.placedStickers, created],
          nextLayerIndex: state.nextLayerIndex + 1,
          dragSession: null,
          selectedStickerId: null,
          past: nextHistory,
          future: [],
        });
        return { action: 'stuck', stickerId: id };
      } else if (session.stickerId) {
        const updated = state.placedStickers.map((s) =>
          s.id === session.stickerId
            ? {
                ...s,
                mode: 'stuck' as const,
                layerIndex: state.nextLayerIndex,
                settledAt: now,
                stuck: {
                  localPosition: finalSnap.localPosition,
                  localNormal: finalSnap.localNormal,
                  twist: finalSnap.twist,
                },
              }
            : s,
        );
        set({
          placedStickers: updated,
          nextLayerIndex: state.nextLayerIndex + 1,
          dragSession: null,
          selectedStickerId: session.stickerId,
          past: nextHistory,
          future: [],
        });
        return { action: 'stuck', stickerId: session.stickerId };
      }
    }

    // Released outside the 3D model -> float gently as camera-facing wavy cloth/paper
    if (session.origin === 'dock') {
      const id = uid('stk');
      const created: PlacedSticker = {
        id,
        assetId: session.assetId,
        mode: 'floating',
        scale: session.scale,
        layerIndex: state.nextLayerIndex,
        settledAt: now,
        floating: {
          position: finalWorldPos,
          twist: session.twist,
          waveSeed: session.waveSeed,
        },
      };
      set({
        placedStickers: [...state.placedStickers, created],
        nextLayerIndex: state.nextLayerIndex + 1,
        dragSession: null,
        selectedStickerId: id,
        past: nextHistory,
        future: [],
      });
      return { action: 'floated', stickerId: id };
    }

    if (session.stickerId) {
      const updated = state.placedStickers.map((s) =>
        s.id === session.stickerId
          ? {
              ...s,
              mode: 'floating' as const,
              settledAt: now,
              floating: {
                ...s.floating,
                position: finalWorldPos,
                twist: session.twist,
              },
              stuck: undefined,
            }
          : s,
      );
      set({
        placedStickers: updated,
        dragSession: null,
        selectedStickerId: session.stickerId,
        past: nextHistory,
        future: [],
      });
      return { action: 'floated', stickerId: session.stickerId };
    }

    set({ dragSession: null });
    return { action: 'cancelled' };
  },

  cancelDrag: () => set({ dragSession: null }),

  spawnFloatingFromDock: (assetId) => {
    const state = get();
    const asset = state.catalog.find((a) => a.id === assetId);
    const id = uid('stk');
    sceneRegistry.markInteraction();

    const floatingCount = state.placedStickers.filter((s) => s.mode === 'floating').length;
    const side = floatingCount % 2 === 0 ? -1 : 1;
    const x = side * (2.05 + (floatingCount % 3) * 0.24);
    const y = 0.35 - (floatingCount % 3) * 0.36 + (Math.random() - 0.5) * 0.16;
    const z = 0.25 + (Math.random() - 0.5) * 0.4;

    const created: PlacedSticker = {
      id,
      assetId,
      mode: 'floating',
      scale: asset?.defaultScale ?? 0.62,
      layerIndex: state.nextLayerIndex,
      settledAt: performance.now(),
      floating: {
        position: [x, y, z],
        twist: (Math.random() - 0.5) * 0.26,
        waveSeed: randomWaveSeed(),
      },
    };

    set({
      placedStickers: [...state.placedStickers, created],
      nextLayerIndex: state.nextLayerIndex + 1,
      selectedStickerId: id,
      past: [...state.past.slice(-(MAX_HISTORY - 1)), state.placedStickers],
      future: [],
    });
    return id;
  },

  deleteSticker: (id) => {
    const state = get();
    const target = state.placedStickers.find((s) => s.id === id) ?? null;
    if (!target) return null;
    sceneRegistry.markInteraction();
    set({
      placedStickers: state.placedStickers.filter((s) => s.id !== id),
      selectedStickerId: state.selectedStickerId === id ? null : state.selectedStickerId,
      past: [...state.past.slice(-(MAX_HISTORY - 1)), state.placedStickers],
      future: [],
    });
    return target;
  },

  clearAllStickers: () => {
    const state = get();
    if (state.placedStickers.length === 0) return;
    sceneRegistry.markInteraction();
    set({
      placedStickers: [],
      selectedStickerId: null,
      past: [...state.past.slice(-(MAX_HISTORY - 1)), state.placedStickers],
      future: [],
    });
  },

  undo: () => {
    const state = get();
    if (state.past.length === 0) return false;
    const previous = state.past[state.past.length - 1];
    set({
      placedStickers: previous,
      past: state.past.slice(0, -1),
      future: [state.placedStickers, ...state.future.slice(0, MAX_HISTORY - 1)],
      selectedStickerId: null,
    });
    return true;
  },

  redo: () => {
    const state = get();
    if (state.future.length === 0) return false;
    const next = state.future[0];
    set({
      placedStickers: next,
      past: [...state.past.slice(-(MAX_HISTORY - 1)), state.placedStickers],
      future: state.future.slice(1),
      selectedStickerId: null,
    });
    return true;
  },
}));
