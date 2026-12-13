import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import type { SnapPreview, Vec3 } from '../types/stickers';

const DRAG_MOVE_THRESHOLD_PX = 5;
const PROXIMITY_OUTER_RADIUS = 2.55;
const PROXIMITY_INNER_RADIUS = 1.38;

/**
 * Clean, calm, collision-free 3D drag controller:
 *  - Smooth floating drag plane kept gently in front of the cat (no harsh clipping!)
 *  - Direct-hit snap ONLY when pointer is over the cat mesh (no jumpy magnetic edge snatching!)
 *  - Smoothly damps snap position/normal so curved preview glides cleanly across the rounded cat
 *  - Projects selected sticker anchor at 60fps for DeletePill
 */
export function DragController() {
  const { camera, gl, size } = useThree();

  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const ndc = useMemo(() => new THREE.Vector2(), []);
  const dragPlane = useMemo(() => new THREE.Plane(), []);
  const camDir = useMemo(() => new THREE.Vector3(), []);
  const planeHit = useMemo(() => new THREE.Vector3(), []);
  const modelCenter = useMemo(() => new THREE.Vector3(), []);
  const invModelMatrix = useMemo(() => new THREE.Matrix4(), []);
  const normalMatrix = useMemo(() => new THREE.Matrix3(), []);
  const localPos = useMemo(() => new THREE.Vector3(), []);
  const localNorm = useMemo(() => new THREE.Vector3(), []);
  const worldNorm = useMemo(() => new THREE.Vector3(), []);
  const projVec = useMemo(() => new THREE.Vector3(), []);

  // Smoothed snap target so curved preview glides smoothly without jagged jumping
  const smoothLocalPos = useMemo(() => new THREE.Vector3(), []);
  const smoothLocalNorm = useMemo(() => new THREE.Vector3(0, 0, 1), []);
  const wasSnappedRef = useRef(false);

  const prevClientRef = useRef<{ x: number; y: number } | null>(null);
  const lastSnapKeyRef = useRef<string>('');

  useEffect(() => {
    sceneRegistry.camera = camera;
    sceneRegistry.canvasEl = gl.domElement;
  }, [camera, gl.domElement]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const prev = prevClientRef.current;
      if (prev) {
        const dx = (e.clientX - prev.x) / Math.max(window.innerWidth, 1);
        const dy = -(e.clientY - prev.y) / Math.max(window.innerHeight, 1);
        sceneRegistry.pointerVelocity.set(
          THREE.MathUtils.clamp(dx * 24, -1.8, 1.8),
          THREE.MathUtils.clamp(dy * 24, -1.8, 1.8),
        );
      }
      prevClientRef.current = { x: e.clientX, y: e.clientY };
      sceneRegistry.pointerClientX = e.clientX;
      sceneRegistry.pointerClientY = e.clientY;

      const store = useStickerStore.getState();
      const drag = store.dragSession;
      if (drag && !drag.hasMoved) {
        const dist = Math.hypot(
          e.clientX - drag.startClientX,
          e.clientY - drag.startClientY,
        );
        if (dist >= DRAG_MOVE_THRESHOLD_PX) {
          store.updateDrag({ hasMoved: true });
        }
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      prevClientRef.current = null;
      wasSnappedRef.current = false;
      sceneRegistry.pointerVelocity.set(0, 0);

      const store = useStickerStore.getState();
      if (!store.dragSession) return;

      if (store.dragSession.origin === 'dock') {
        const dockEl = document.getElementById('sticker-dock-surface');
        if (dockEl) {
          const rect = dockEl.getBoundingClientRect();
          if (
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom
          ) {
            store.cancelDrag();
            document.body.style.cursor = 'auto';
            return;
          }
        }
      }

      store.commitDrag();
      document.body.style.cursor = 'auto';
    };

    const onPointerCancel = () => {
      prevClientRef.current = null;
      wasSnappedRef.current = false;
      sceneRegistry.pointerVelocity.set(0, 0);
      const store = useStickerStore.getState();
      if (store.dragSession) {
        store.cancelDrag();
        document.body.style.cursor = 'auto';
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);

    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
    };
  }, []);

  useFrame((_, delta) => {
    sceneRegistry.pointerVelocity.multiplyScalar(Math.exp(-10 * delta));

    const store = useStickerStore.getState();
    const drag = store.dragSession;
    const canvas = gl.domElement;
    const rect = canvas.getBoundingClientRect();

    // 1. Live Drag Raycasting (smooth floating plane + calm direct-hit snap)
    if (drag && drag.hasMoved && rect.width > 0 && rect.height > 0) {
      document.body.style.cursor = 'grabbing';

      ndc.set(
        ((sceneRegistry.pointerClientX - rect.left) / rect.width) * 2 - 1,
        -((sceneRegistry.pointerClientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);

      const modelGroup = sceneRegistry.modelGroup;
      const modelMesh = sceneRegistry.modelMesh;
      const modelRadius = sceneRegistry.modelBoundingRadius || 1.38;

      let snapPreview: SnapPreview | null = null;
      let worldPos: Vec3 = drag.worldPosition;
      let proximity = 0;

      camera.getWorldDirection(camDir);
      modelCenter.set(0, 0, 0);
      if (modelGroup) {
        modelGroup.getWorldPosition(modelCenter);
      }

      // Smooth front-tangent floating plane sits cleanly forward of the cat's center
      // so floating stickers glide near the cat without ever awkwardly slicing inside it
      const planeOrigin = modelCenter.clone().addScaledVector(camDir, -(modelRadius * 0.52));
      dragPlane.setFromNormalAndCoplanarPoint(camDir.clone().negate(), planeOrigin);

      if (raycaster.ray.intersectPlane(dragPlane, planeHit)) {
        const offset = planeHit.clone().sub(modelCenter);
        if (offset.length() > 3.5) {
          offset.setLength(3.5);
          planeHit.copy(modelCenter).add(offset);
        }

        // Gentle smooth clearance outside the cat's front sphere so floating edges don't clip
        const toHit = planeHit.clone().sub(modelCenter);
        const minDist = modelRadius + 0.14;
        if (toHit.length() < minDist) {
          const radial = toHit.clone().addScaledVector(camDir, -toHit.dot(camDir));
          const r2 = radial.lengthSq();
          const needZ = Math.sqrt(Math.max(0.01, minDist * minDist - r2));
          planeHit.copy(modelCenter).add(radial).addScaledVector(camDir, -needZ);
        }

        worldPos = [planeHit.x, planeHit.y, planeHit.z];
      }

      if (modelMesh && modelGroup) {
        modelGroup.updateWorldMatrix(true, true);
        modelMesh.updateWorldMatrix(true, false);

        const hits = raycaster.intersectObject(modelMesh, false);
        const hit = hits[0];

        if (hit && hit.face) {
          invModelMatrix.copy(modelMesh.matrixWorld).invert();
          localPos.copy(hit.point).applyMatrix4(invModelMatrix);

          localNorm.copy(hit.face.normal).normalize();
          normalMatrix.getNormalMatrix(modelMesh.matrixWorld);
          worldNorm.copy(localNorm).applyMatrix3(normalMatrix).normalize();

          if (worldNorm.dot(raycaster.ray.direction) > 0) {
            localNorm.negate();
            worldNorm.negate();
          }

          // Smoothly damp hit position & normal while gliding across the curved cat
          if (!wasSnappedRef.current) {
            smoothLocalPos.copy(localPos);
            smoothLocalNorm.copy(localNorm);
            wasSnappedRef.current = true;
          } else {
            const alpha = 1 - Math.exp(-24 * delta);
            smoothLocalPos.lerp(localPos, alpha);
            smoothLocalNorm.lerp(localNorm, alpha).normalize();
          }

          snapPreview = {
            localPosition: [smoothLocalPos.x, smoothLocalPos.y, smoothLocalPos.z],
            localNormal: [smoothLocalNorm.x, smoothLocalNorm.y, smoothLocalNorm.z],
            worldPosition: [hit.point.x, hit.point.y, hit.point.z],
            worldNormal: [worldNorm.x, worldNorm.y, worldNorm.z],
            twist: drag.twist,
            scale: drag.scale,
          };
          worldPos = [hit.point.x, hit.point.y, hit.point.z];
          proximity = 1.0;
        } else {
          wasSnappedRef.current = false;
          // Smoothly slow down cat rotation as sticker approaches
          const distToCenter = Math.hypot(
            worldPos[0] - modelCenter.x,
            worldPos[1] - modelCenter.y,
            worldPos[2] - modelCenter.z,
          );
          const inner = Math.max(PROXIMITY_INNER_RADIUS, modelRadius * 1.02);
          const outer = Math.max(PROXIMITY_OUTER_RADIUS, modelRadius * 1.95);
          proximity = THREE.MathUtils.clamp(
            1 - (distToCenter - inner) / Math.max(outer - inner, 0.01),
            0,
            1,
          );
        }
      }

      const snapKey = snapPreview
        ? `${snapPreview.localPosition[0].toFixed(3)},${snapPreview.localPosition[1].toFixed(3)},${snapPreview.localPosition[2].toFixed(3)}`
        : 'none';

      const posChanged =
        Math.abs(worldPos[0] - drag.worldPosition[0]) > 0.002 ||
        Math.abs(worldPos[1] - drag.worldPosition[1]) > 0.002 ||
        Math.abs(worldPos[2] - drag.worldPosition[2]) > 0.002;
      const snapChanged = snapKey !== lastSnapKeyRef.current;
      const proxChanged = Math.abs(proximity - drag.proximity) > 0.01;

      if (posChanged || snapChanged || proxChanged) {
        lastSnapKeyRef.current = snapKey;
        store.updateDrag({
          worldPosition: worldPos,
          snapPreview: snapChanged ? snapPreview : drag.snapPreview,
          proximity,
        });
      }
    } else {
      wasSnappedRef.current = false;
      lastSnapKeyRef.current = '';
    }

    // 2. Project currently selected sticker to 2D viewport pixels for DeletePill
    const selectedId = store.selectedStickerId;
    const hidePillWhileDragging = drag !== null && drag.hasMoved;
    if (!selectedId || hidePillWhileDragging) {
      if (sceneRegistry.selectedAnchor.visible) {
        sceneRegistry.emitAnchor({
          x: 0,
          y: 0,
          visible: false,
          stickerId: null,
        });
      }
      return;
    }

    const selected = store.placedStickers.find((s) => s.id === selectedId);
    if (!selected) {
      if (sceneRegistry.selectedAnchor.visible) {
        sceneRegistry.emitAnchor({
          x: 0,
          y: 0,
          visible: false,
          stickerId: null,
        });
      }
      return;
    }

    let anchorReady = false;
    if (selected.mode === 'floating') {
      const obj = sceneRegistry.stickerObjects.get(selected.id);
      if (obj) {
        obj.getWorldPosition(projVec);
        projVec.y += selected.scale * 0.56;
        anchorReady = true;
      }
    } else if (selected.mode === 'stuck' && selected.stuck && sceneRegistry.modelMesh) {
      sceneRegistry.modelMesh.updateWorldMatrix(true, false);
      projVec
        .set(...selected.stuck.localPosition)
        .addScaledVector(
          localNorm.set(...selected.stuck.localNormal).normalize(),
          0.14,
        )
        .applyMatrix4(sceneRegistry.modelMesh.matrixWorld);
      projVec.y += selected.scale * 0.36;
      anchorReady = true;
    }

    if (!anchorReady) return;

    projVec.project(camera);
    const inFront = projVec.z >= -1 && projVec.z <= 1;
    const screenX = (projVec.x * 0.5 + 0.5) * size.width + rect.left;
    const screenY = (-projVec.y * 0.5 + 0.5) * size.height + rect.top;

    const clampedX = THREE.MathUtils.clamp(screenX, 64, window.innerWidth - 64);
    const clampedY = THREE.MathUtils.clamp(screenY, 72, window.innerHeight - 168);

    const prev = sceneRegistry.selectedAnchor;
    if (
      !prev.visible ||
      prev.stickerId !== selected.id ||
      Math.abs(prev.x - clampedX) > 0.35 ||
      Math.abs(prev.y - clampedY) > 0.35
    ) {
      sceneRegistry.emitAnchor({
        x: clampedX,
        y: clampedY,
        visible: inFront,
        stickerId: selected.id,
      });
    }
  });

  return null;
}
