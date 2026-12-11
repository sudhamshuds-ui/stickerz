import * as THREE from 'three';

export interface SelectedAnchor {
  x: number;
  y: number;
  visible: boolean;
  stickerId: string | null;
}

type AnchorListener = (anchor: SelectedAnchor) => void;

const anchorListeners = new Set<AnchorListener>();

/**
 * High-frequency mutable registry shared between R3F's 60fps render loop
 * and lightweight DOM overlays (Delete pill, continuous dock-to-3D drag).
 * Keeps React re-renders at zero during 60fps camera/model/drag motion.
 */
export const sceneRegistry = {
  modelGroup: null as THREE.Group | null,
  modelMesh: null as THREE.Mesh | null,
  modelBoundingRadius: 1.45,
  camera: null as THREE.Camera | null,
  canvasEl: null as HTMLCanvasElement | null,

  // Live pointer tracking in viewport client coordinates for continuous dock-to-3D drag
  pointerClientX: 0,
  pointerClientY: 0,
  pointerVelocity: new THREE.Vector2(0, 0),

  // Live 3D mesh references for floating stickers so screen projection tracks their exact bobbing pos
  stickerObjects: new Map<string, THREE.Object3D>(),

  // Projected 2D anchor for the currently selected sticker (drives DeletePill)
  selectedAnchor: {
    x: 0,
    y: 0,
    visible: false,
    stickerId: null,
  } as SelectedAnchor,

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
};
