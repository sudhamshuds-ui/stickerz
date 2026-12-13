export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];

export interface StickerAsset {
  id: string;
  name: string;
  src: string;
  /** Natural width / height ratio after tight alpha crop */
  aspect: number;
  /** Relative default physical scale in 3D world units */
  defaultScale: number;
  source: 'builtin' | 'user';
}

export interface StuckPlacement {
  /** Position in the 3D model's local coordinate space */
  localPosition: Vec3;
  /** Outward surface normal in the 3D model's local coordinate space */
  localNormal: Vec3;
  /** In-plane twist angle (radians) */
  twist: number;
}

export interface FloatingPlacement {
  /** World-space anchor position where the wavy sticker drifts */
  position: Vec3;
  /** Base in-plane roll twist (radians) — floating stickers always face the camera */
  twist: number;
  /** Unique per-sticker cloth-wave seed: [phase, freqMult, speedMult, waveAngleRad] */
  waveSeed: Vec4;
}

export interface PlacedSticker {
  id: string;
  assetId: string;
  mode: 'floating' | 'stuck';
  scale: number;
  /** Monotonically increasing layer order so newer stickers sit cleanly atop older ones */
  layerIndex: number;
  /** Timestamp (ms) of last stick/drop for smooth subtle settle */
  settledAt: number;
  floating: FloatingPlacement;
  stuck?: StuckPlacement;
}

export interface SnapPreview {
  localPosition: Vec3;
  localNormal: Vec3;
  worldPosition: Vec3;
  worldNormal: Vec3;
  twist: number;
  scale: number;
}

export interface DragSession {
  /** Whether spawning a brand-new sticker from the dock or moving an existing one */
  origin: 'dock' | 'scene';
  assetId: string;
  /** Existing sticker ID if origin === 'scene' */
  stickerId: string | null;
  /** Current world-space position while dragging in floating mode */
  worldPosition: Vec3;
  /** Twist angle preserved during drag */
  twist: number;
  /** Physical scale of the dragged sticker */
  scale: number;
  /** Unique cloth-wave seed for this drag session */
  waveSeed: Vec4;
  /** Non-null when pointer ray is smoothly over the 3D model surface */
  snapPreview: SnapPreview | null;
  /** 0 = far away, 1 = right next to / over the 3D model */
  proximity: number;
  /** Pointer started position (px) to distinguish click-select vs drag */
  startClientX: number;
  startClientY: number;
  /** Becomes true once pointer moves past drag threshold or always true for dock drag */
  hasMoved: boolean;
}

export interface ModelAsset {
  id: string;
  name: string;
  url: string;
  source: 'builtin' | 'user';
}
