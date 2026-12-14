/**
 * Shared sticker heights (model-local units) so the drag preview, the drop press-down
 * and the re-grab peel all line up exactly: no pop when ownership changes hands.
 */

/** Gap between a hovering (dragged) sticker and its resting spot */
export const HOVER_LIFT_HEIGHT = 0.042;

/**
 * Resting clearance of a stuck sticker above the clay. Stacking order is handled by
 * renderOrder + polygonOffset, so this only grows by a hair per layer (newer stickers
 * never visibly float above older ones).
 */
export function stuckSurfaceLift(layerIndex: number): number {
  return 0.008 + Math.min(Math.max(layerIndex, 0), 40) * 0.0002;
}
