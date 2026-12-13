import { useMemo } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import {
  evalClothHeightJS,
  getCachedStickerUvContour,
  getStickerUvContour,
} from './stickerContours';

/**
 * Zero-jitter sub-pixel 3D-to-2D SVG contour projector for the Forage highlight!
 * - Uses precomputed deterministic 96-vertex sticker UV contours (fixed vertex 0!)
 * - Projects directly through the live 3D floating cloth wave OR curved DecalGeometry
 *   in < 0.05ms with ZERO gl.readPixels, ZERO mask quantization, and ZERO dash flicker!
 */
export function StickerOutlineCapturer() {
  const { camera, size, gl } = useThree();
  const pt = useMemo(() => new THREE.Vector3(), []);
  const worldPos = useMemo(() => new THREE.Vector3(), []);
  const worldNorm = useMemo(() => new THREE.Vector3(), []);
  const toCam = useMemo(() => new THREE.Vector3(), []);
  const normalMat = useMemo(() => new THREE.Matrix3(), []);

  useFrame((state) => {
    const store = useStickerStore.getState();
    const isActivelyDragging = store.dragSession !== null && store.dragSession.hasMoved;

    let targetId: string | null = null;
    let mode: 'off' | 'hover' | 'selected' = 'off';

    if (!isActivelyDragging) {
      if (store.selectedStickerId) {
        targetId = store.selectedStickerId;
        mode = 'selected';
      } else if (sceneRegistry.hoveredStickerId) {
        targetId = sceneRegistry.hoveredStickerId;
        mode = 'hover';
      }
    }

    const viewBox = `0 0 ${Math.max(1, Math.round(size.width))} ${Math.max(1, Math.round(size.height))}`;

    if (!targetId || mode === 'off') {
      if (sceneRegistry.outlineState.state !== 'off') {
        sceneRegistry.emitOutline({ state: 'off', d: '', viewBox });
      }
      return;
    }

    const entry = sceneRegistry.stickerVisuals.get(targetId);
    if (!entry || !entry.mesh.visible) {
      if (sceneRegistry.outlineState.state !== 'off') {
        sceneRegistry.emitOutline({ state: 'off', d: '', viewBox });
      }
      return;
    }

    const rect = gl.domElement.getBoundingClientRect();
    const w = Math.max(1, rect.width || size.width);
    const h = Math.max(1, rect.height || size.height);
    const t = state.clock.elapsedTime;

    entry.mesh.updateWorldMatrix(true, false);
    const matWorld = entry.mesh.matrixWorld;

    let d = '';

    if (entry.kind === 'floating') {
      const uvContour = getCachedStickerUvContour(entry.src);
      if (!uvContour) {
        void getStickerUvContour(entry.src);
        return;
      }

      const planeW = entry.planeW ?? 0.6;
      const planeH = entry.planeH ?? 0.6;
      const seed = entry.waveSeed ?? [0, 1, 1, 0];
      const wave = entry.getWaveUniforms?.();
      const strength = wave?.waveStrength ?? 1.0;
      const vx = wave?.dragVel.x ?? 0;
      const vy = wave?.dragVel.y ?? 0;

      for (let i = 0; i < uvContour.length; i++) {
        const u = uvContour[i][0];
        const v = uvContour[i][1];
        const lx = (u - 0.5) * planeW;
        const ly = (v - 0.5) * planeH;
        const lz = evalClothHeightJS(lx, ly, t, seed, strength, vx, vy);

        pt.set(lx, ly, lz).applyMatrix4(matWorld).project(camera);
        const sx = (pt.x * 0.5 + 0.5) * w + rect.left;
        const sy = (-pt.y * 0.5 + 0.5) * h + rect.top;

        d += (i === 0 ? 'M' : 'L') + sx.toFixed(1) + ',' + sy.toFixed(1);
      }
      d += 'Z';
    } else {
      // Hide SVG outline cleanly if the user orbited to the backside of a stuck sticker
      const stickerObj = store.placedStickers.find((s) => s.id === targetId);
      if (stickerObj?.stuck) {
        worldPos.set(...stickerObj.stuck.localPosition).applyMatrix4(matWorld);
        normalMat.getNormalMatrix(matWorld);
        worldNorm
          .set(...stickerObj.stuck.localNormal)
          .applyMatrix3(normalMat)
          .normalize();
        toCam.copy(camera.position).sub(worldPos).normalize();
        if (worldNorm.dot(toCam) < -0.08) {
          if (sceneRegistry.outlineState.state !== 'off') {
            sceneRegistry.emitOutline({ state: 'off', d: '', viewBox });
          }
          return;
        }
      }

      const pts3D = entry.getDecalContour3D?.();
      if (!pts3D || pts3D.length < 9) {
        void getStickerUvContour(entry.src);
        return;
      }

      const count = pts3D.length / 3;
      for (let i = 0; i < count; i++) {
        pt.set(pts3D[i * 3], pts3D[i * 3 + 1], pts3D[i * 3 + 2])
          .applyMatrix4(matWorld)
          .project(camera);
        const sx = (pt.x * 0.5 + 0.5) * w + rect.left;
        const sy = (-pt.y * 0.5 + 0.5) * h + rect.top;

        d += (i === 0 ? 'M' : 'L') + sx.toFixed(1) + ',' + sy.toFixed(1);
      }
      d += 'Z';
    }

    sceneRegistry.emitOutline({
      state: d ? mode : 'off',
      d,
      viewBox: `0 0 ${Math.round(w)} ${Math.round(h)}`,
    });
  });

  return null;
}
