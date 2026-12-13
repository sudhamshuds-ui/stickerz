import * as THREE from 'three';
import type { Vec4 } from '../types/stickers';

export interface SelectedAnchor {
  x: number;
  y: number;
  visible: boolean;
  stickerId: string | null;
}

export interface OutlinePayload {
  state: 'off' | 'hover' | 'selected';
  d: string;
  viewBox: string;
}

export interface StickerVisualEntry {
  id: string;
  src: string;
  mesh: THREE.Mesh;
  kind: 'floating' | 'stuck';
  /** For floating cloth stickers: plane size & unique wave seed */
  planeW?: number;
  planeH?: number;
  waveSeed?: Vec4;
  getWaveUniforms?: () => { waveStrength: number; dragVel: THREE.Vector2 };
  /** For stuck decals: cached 3D local contour points mapped onto the DecalGeometry */
  getDecalContour3D?: () => Float32Array | null;
}

type AnchorListener = (anchor: SelectedAnchor) => void;
type OutlineListener = (payload: OutlinePayload) => void;

const anchorListeners = new Set<AnchorListener>();
const outlineListeners = new Set<OutlineListener>();

const reducedMotionQuery =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

/**
 * High-frequency mutable registry shared between R3F's 60fps render loop
 * and lightweight DOM overlays (zero-jitter Forage SVG outline, DeletePill, interaction state).
 */
export const sceneRegistry = {
  modelGroup: null as THREE.Group | null,
  modelMesh: null as THREE.Mesh | null,
  modelBoundingRadius: 1.38,
  camera: null as THREE.Camera | null,
  canvasEl: null as HTMLCanvasElement | null,

  /** Live prefers-reduced-motion media query state for WebGL 60fps loops (Apple §14) */
  prefersReducedMotion: reducedMotionQuery?.matches ?? false,

  pointerClientX: 0,
  pointerClientY: 0,
  pointerVelocity: new THREE.Vector2(0, 0),

  /** True while user is actively orbiting / dragging the cat via OrbitControls */
  isOrbiting: false,
  /** Timestamp (ms) of last user interaction (orbit, drag, placement) -> pauses spin calmly */
  lastInteractionAt: 0,

  hoveredStickerId: null as string | null,
  stickerObjects: new Map<string, THREE.Object3D>(),
  stickerVisuals: new Map<string, StickerVisualEntry>(),

  selectedAnchor: {
    x: 0,
    y: 0,
    visible: false,
    stickerId: null,
  } as SelectedAnchor,

  outlineState: {
    state: 'off',
    d: '',
    viewBox: '0 0 1280 800',
  } as OutlinePayload,

  markInteraction() {
    this.lastInteractionAt = performance.now();
  },

  subscribeAnchor(fn: AnchorListener): () => void {
    anchorListeners.add(fn);
    fn(this.selectedAnchor);
    return () => {
      anchorListeners.delete(fn);
    };
  },

  emitAnchor(anchor: SelectedAnchor) {
    this.selectedAnchor = anchor;
    for (const fn of anchorListeners) {
      fn(anchor);
    }
  },

  subscribeOutline(fn: OutlineListener): () => void {
    outlineListeners.add(fn);
    fn(this.outlineState);
    return () => {
      outlineListeners.delete(fn);
    };
  },

  emitOutline(payload: OutlinePayload) {
    this.outlineState = payload;
    for (const fn of outlineListeners) {
      fn(payload);
    }
  },
};

reducedMotionQuery?.addEventListener?.('change', (e) => {
  sceneRegistry.prefersReducedMotion = e.matches;
});
