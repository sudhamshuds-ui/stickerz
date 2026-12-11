import { create } from 'zustand';
import { DEFAULT_STICKERS } from '../data/defaultStickers';
import type {
  CatMaterialMode,
  DragSession,
  ModelAsset,
  PlacedSticker,
  SnapPreview,
  StickerAsset,
  Vec3,
} from '../types/stickers';

const MAX_HISTORY = 40;

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36)}`;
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
  catMaterialMode: CatMaterialMode;
  sunlightGobo: boolean;
  nextLayerIndex: number;
  past: PlacedSticker[][];
  future: PlacedSticker[][];
  hasPlacedFirstSticker: boolean;

  // Appearance toggles
  setCatMaterialMode: (mode: CatMaterialMode) => void;
  toggleSunlightGobo: () => void;

  // Catalog actions
  shuffleCatalog: () => void;
  addUserStickerAsset: (asset: Omit<StickerAsset, 'source'>) => void;
  setActiveModel: (model: ModelAsset) => void;

  // Selection (stickers ONLY — never selects the 3D model)
  selectSticker: (id: string | null) => void;

  // Drag lifecycle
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
  updateDrag: (patch: {
    worldPosition?: Vec3;
    snapPreview?: SnapPreview | null;
    proximity?: number;
    hasMoved?: boolean;
  }) => void;
  commitDrag: () => { action: 'stuck' | 'floated' | 'selected' | 'cancelled'; stickerId?: string };
  cancelDrag: () => void;

  // Click-to-spawn floating sticker from dock
  spawnFloatingFromDock: (assetId: string) => string;

  // Deletion & History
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
    name: 'Cat',
    url: '/models/clay-cat.glb',
    source: 'builtin',
  },
  catMaterialMode: 'clay',
  sunlightGobo: true,
  nextLayerIndex: 1,
  past: [],
  future: [],
  hasPlacedFirstSticker: false,

  setCatMaterialMode: (mode) => set({ catMaterialMode: mode }),

  toggleSunlightGobo: () => set((state) => ({ sunlightGobo: !state.sunlightGobo })),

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

  selectSticker: (id) => set({ selectedStickerId: id }),

  startDockDrag: (assetId, clientX, clientY, initialWorldPos = [0, -1.4, 2.0]) => {
    const asset = get().catalog.find((a) => a.id === assetId);
    if (!asset) return;
    const twist = (Math.random() - 0.5) * 0.32;
    set({
      selectedStickerId: null,
      dragSession: {
        origin: 'dock',
        assetId,
        stickerId: null,
        worldPosition: initialWorldPos,
        twist,
        scale: asset.defaultScale,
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
    set({
      selectedStickerId: stickerId,
      dragSession: {
        origin: 'scene',
        assetId: existing.assetId,
        stickerId: existing.id,
        worldPosition: initialWorldPos,
        twist: existing.stuck?.twist ?? existing.floating.rotation[2],
        scale: existing.scale,
        snapPreview: null,
        proximity: existing.mode === 'stuck' ? 1 : 0,
        startClientX: clientX,
        startClientY: clientY,
        hasMoved: false,
      },
    });
  },

  updateDrag: (patch) =>
    set((state) => {
      if (!state.dragSession) return state;
      return {
        dragSession: {
          ...state.dragSession,
          ...patch,
        },
      };
    }),

  commitDrag: () => {
    const state = get();
    const session = state.dragSession;
    if (!session) return { action: 'cancelled' };

    // Click without dragging on an existing 3D sticker -> select it cleanly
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

    if (session.snapPreview) {
      // Gradually lay down & stick from the live tacky partial-stick progress!
      const snap = session.snapPreview;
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
            position: snap.worldPosition,
            rotation: [0, 0, snap.twist],
            phase: Math.random() * Math.PI * 2,
          },
          stuck: {
            localPosition: snap.localPosition,
            localNormal: snap.localNormal,
            twist: snap.twist,
            initialStickProgress: snap.tackyProgress,
            peelDir: snap.peelDir,
          },
        };
        set({
          placedStickers: [...state.placedStickers, created],
          nextLayerIndex: state.nextLayerIndex + 1,
          dragSession: null,
          selectedStickerId: null,
          past: nextHistory,
          future: [],
          hasPlacedFirstSticker: true,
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
                  localPosition: snap.localPosition,
                  localNormal: snap.localNormal,
                  twist: snap.twist,
                  initialStickProgress: snap.tackyProgress,
                  peelDir: snap.peelDir,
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
          hasPlacedFirstSticker: true,
        });
        return { action: 'stuck', stickerId: session.stickerId };
      }
    }

    // Released far from the 3D model -> float around as wavy cloth/paper in 3D space
    const floatRot: Vec3 = [
      (Math.random() - 0.5) * 0.14,
      (Math.random() - 0.5) * 0.24,
      session.twist,
    ];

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
          position: session.worldPosition,
          rotation: floatRot,
          phase: Math.random() * Math.PI * 2,
        },
      };
      set({
        placedStickers: [...state.placedStickers, created],
        nextLayerIndex: state.nextLayerIndex + 1,
        dragSession: null,
        selectedStickerId: id,
        past: nextHistory,
        future: [],
        hasPlacedFirstSticker: true,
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
                position: session.worldPosition,
                rotation: floatRot,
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
        hasPlacedFirstSticker: true,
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
    const floatingCount = state.placedStickers.filter((s) => s.mode === 'floating').length;
    const side = floatingCount % 2 === 0 ? -1 : 1;
    const x = side * (1.68 + (floatingCount % 3) * 0.14);
    const y = 0.28 - (floatingCount % 3) * 0.26 + (Math.random() - 0.5) * 0.12;
    const z = 0.48 + Math.random() * 0.2;

    const created: PlacedSticker = {
      id,
      assetId,
      mode: 'floating',
      scale: asset?.defaultScale ?? 0.62,
      layerIndex: state.nextLayerIndex,
      settledAt: performance.now(),
      floating: {
        position: [x, y, z],
        rotation: [(Math.random() - 0.5) * 0.14, -side * 0.24, (Math.random() - 0.5) * 0.26],
        phase: Math.random() * Math.PI * 2,
      },
    };

    set({
      placedStickers: [...state.placedStickers, created],
      nextLayerIndex: state.nextLayerIndex + 1,
      selectedStickerId: id,
      past: [...state.past.slice(-(MAX_HISTORY - 1)), state.placedStickers],
      future: [],
      hasPlacedFirstSticker: true,
    });
    return id;
  },

  deleteSticker: (id) => {
    const state = get();
    const target = state.placedStickers.find((s) => s.id === id) ?? null;
    if (!target) return null;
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
