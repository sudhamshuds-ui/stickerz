import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import type { SnapPreview, Vec2, Vec3 } from '../types/stickers';

const DRAG_MOVE_THRESHOLD_PX = 5;
const MAGNETIC_CATCH_MARGIN = 0.42; // Distance outside cat edge where sticker starts catching & sticking!
const PROXIMITY_OUTER_RADIUS = 2.65;

/**
 * Unified 3D interaction engine:
 *  - Bridges continuous pointer drags straight from the DOM StickerDock into 3D space
 *  - Collision-free floating drag surface (NEVER slices or intersects into the 3D cat!)
 *  - Magnetic tacky catch zone: as a sticker nears the cat, its nearest edge catches & starts
 *    sticking first while the trailing flap stays peeled up toward the cursor!
 *  - Projects the selected sticker's 3D world position to screen coords at 60fps for DeletePill
 */
export function DragController() {
  const { camera, gl, size } = useThree();

  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const magnetRaycaster = useMemo(() => new THREE.Raycaster(), []);
  const ndc = useMemo(() => new THREE.Vector2(), []);
  const dragPlane = useMemo(() => new THREE.Plane(), []);
  const camDir = useMemo(() => new THREE.Vector3(), []);
  const camRight = useMemo(() => new THREE.Vector3(), []);
  const camUp = useMemo(() => new THREE.Vector3(), []);
  const planeHit = useMemo(() => new THREE.Vector3(), []);
  const modelCenter = useMemo(() => new THREE.Vector3(), []);
  const invModelMatrix = useMemo(() => new THREE.Matrix4(), []);
  const normalMatrix = useMemo(() => new THREE.Matrix3(), []);
  const localPos = useMemo(() => new THREE.Vector3(), []);
  const localNorm = useMemo(() => new THREE.Vector3(), []);
  const worldNorm = useMemo(() => new THREE.Vector3(), []);
  const projVec = useMemo(() => new THREE.Vector3(), []);
  const smoothPeelDir = useRef<Vec2>([0.72, 0.69]);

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
          THREE.MathUtils.clamp(dx * 28, -2.0, 2.0),
          THREE.MathUtils.clamp(dy * 28, -2.0, 2.0),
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

    // 1. Live Drag Raycasting + Collision-Free Floating + Tacky Magnetic Partial-Stick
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
      camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      camUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();

      modelCenter.set(0, 0, 0);
      if (modelGroup) {
        modelGroup.getWorldPosition(modelCenter);
      }

      // Base floating drag plane sits safely in FRONT of the model's front hemisphere
      // so floating stickers can NEVER slice or clip through the cat!
      const safeFrontOffset = -(modelRadius * 0.42);
      const planeOrigin = modelCenter.clone().addScaledVector(camDir, safeFrontOffset);
      dragPlane.setFromNormalAndCoplanarPoint(camDir.clone().negate(), planeOrigin);

      if (raycaster.ray.intersectPlane(dragPlane, planeHit)) {
        const offset = planeHit.clone().sub(modelCenter);
        if (offset.length() > 3.5) {
          offset.setLength(3.5);
          planeHit.copy(modelCenter).add(offset);
        }

        // Spherical collision repulsion: push floating plane cleanly outside cat's bounding volume!
        const toHit = planeHit.clone().sub(modelCenter);
        const minClearDist = modelRadius + drag.scale * 0.48;
        if (toHit.length() < minClearDist) {
          // Slide cleanly forward toward camera along -camDir until outside bounding sphere
          const radial = toHit.clone().addScaledVector(camDir, -toHit.dot(camDir));
          const r2 = radial.lengthSq();
          const needZ = Math.sqrt(Math.max(0.01, minClearDist * minClearDist - r2));
          planeHit.copy(modelCenter).add(radial).addScaledVector(camDir, -needZ);
        }

        worldPos = [planeHit.x, planeHit.y, planeHit.z];
      }

      if (modelMesh && modelGroup) {
        modelGroup.updateWorldMatrix(true, true);
        modelMesh.updateWorldMatrix(true, false);

        const hits = raycaster.intersectObject(modelMesh, false);
        const directHit = hits[0];

        if (directHit && directHit.face) {
          // Directly over the cat: ~46% of the sticker is already tacked onto the curved surface,
          // while the trailing flap stays visibly peeled back & fluttering toward drag direction!
          invModelMatrix.copy(modelMesh.matrixWorld).invert();
          localPos.copy(directHit.point).applyMatrix4(invModelMatrix);

          localNorm.copy(directHit.face.normal).normalize();
          normalMatrix.getNormalMatrix(modelMesh.matrixWorld);
          worldNorm.copy(localNorm).applyMatrix3(normalMatrix).normalize();

          if (worldNorm.dot(raycaster.ray.direction) > 0) {
            localNorm.negate();
            worldNorm.negate();
          }

          // Blend drag velocity into peel direction so the trailing corner naturally lags behind
          const vx = sceneRegistry.pointerVelocity.x;
          const vy = sceneRegistry.pointerVelocity.y;
          const vLen = Math.hypot(vx, vy);
          const targetPeelX = vLen > 0.08 ? -vx / vLen : 0.68;
          const targetPeelY = vLen > 0.08 ? -vy / vLen : 0.73;
          smoothPeelDir.current = [
            THREE.MathUtils.damp(smoothPeelDir.current[0], targetPeelX, 7, delta),
            THREE.MathUtils.damp(smoothPeelDir.current[1], targetPeelY, 7, delta),
          ];

          // Faster movement lifts the flap slightly more; holding still lets it settle tackier!
          const tackyProgress = THREE.MathUtils.clamp(0.48 - Math.min(vLen * 0.14, 0.16), 0.30, 0.50);

          snapPreview = {
            localPosition: [localPos.x, localPos.y, localPos.z],
            localNormal: [localNorm.x, localNorm.y, localNorm.z],
            worldPosition: [directHit.point.x, directHit.point.y, directHit.point.z],
            worldNormal: [worldNorm.x, worldNorm.y, worldNorm.z],
            twist: drag.twist,
            scale: drag.scale,
            tackyProgress,
            peelDir: [...smoothPeelDir.current],
          };
          worldPos = [directHit.point.x, directHit.point.y, directHit.point.z];
          proximity = 1.0;
        } else {
          // Not directly hitting the cat: check distance from cursor ray to cat center!
          const closestOnRay = new THREE.Vector3();
          raycaster.ray.closestPointToPoint(modelCenter, closestOnRay);
          const distFromCenter = closestOnRay.distanceTo(modelCenter);

          // Proximity smoothly slows down cat rotation well before contact
          const outer = Math.max(PROXIMITY_OUTER_RADIUS, modelRadius * 1.95);
          proximity = THREE.MathUtils.clamp(
            1 - (distFromCenter - modelRadius * 0.95) / Math.max(outer - modelRadius * 0.95, 0.01),
            0,
            1,
          );

          // Magnetic Tacky Catch Zone just outside the cat's edge:
          // The edge closest to the cat catches and starts sticking FIRST while the rest peels toward cursor!
          if (distFromCenter < modelRadius + MAGNETIC_CATCH_MARGIN) {
            const inwardDir = modelCenter.clone().sub(closestOnRay).normalize();
            magnetRaycaster.set(closestOnRay, inwardDir);
            const magnetHits = magnetRaycaster.intersectObject(modelMesh, false);
            const mHit = magnetHits[0];

            if (mHit && mHit.face) {
              const gap = mHit.distance;
              if (gap < MAGNETIC_CATCH_MARGIN) {
                invModelMatrix.copy(modelMesh.matrixWorld).invert();
                localPos.copy(mHit.point).applyMatrix4(invModelMatrix);

                localNorm.copy(mHit.face.normal).normalize();
                normalMatrix.getNormalMatrix(modelMesh.matrixWorld);
                worldNorm.copy(localNorm).applyMatrix3(normalMatrix).normalize();

                // Direction from the cat's surface outward toward the user's cursor -> free flap lifts that way!
                const pullVec = closestOnRay.clone().sub(mHit.point);
                const pullX = pullVec.dot(camRight);
                const pullY = pullVec.dot(camUp);
                const pLen = Math.hypot(pullX, pullY) || 1;
                smoothPeelDir.current = [
                  THREE.MathUtils.damp(smoothPeelDir.current[0], pullX / pLen, 10, delta),
                  THREE.MathUtils.damp(smoothPeelDir.current[1], pullY / pLen, 10, delta),
                ];

                // Closer to edge = more of the sticker catches (0.18 at outer rim -> 0.44 at surface)
                const catchRatio = 1 - THREE.MathUtils.clamp(gap / MAGNETIC_CATCH_MARGIN, 0, 1);
                const tackyProgress = 0.18 + catchRatio * 0.26;

                snapPreview = {
                  localPosition: [localPos.x, localPos.y, localPos.z],
                  localNormal: [localNorm.x, localNorm.y, localNorm.z],
                  worldPosition: [mHit.point.x, mHit.point.y, mHit.point.z],
                  worldNormal: [worldNorm.x, worldNorm.y, worldNorm.z],
                  twist: drag.twist,
                  scale: drag.scale,
                  tackyProgress,
                  peelDir: [...smoothPeelDir.current],
                };
                proximity = Math.max(proximity, 0.85);
              }
            }
          }
        }
      }

      const snapKey = snapPreview
        ? `${snapPreview.localPosition[0].toFixed(3)},${snapPreview.localPosition[1].toFixed(3)},${snapPreview.localPosition[2].toFixed(3)},${snapPreview.tackyProgress.toFixed(2)},${snapPreview.peelDir[0].toFixed(2)},${snapPreview.peelDir[1].toFixed(2)}`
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
      lastSnapKeyRef.current = '';
    }

    // 2. Project currently selected sticker to 2D viewport pixels for Forage-style floating Remove button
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
          0.16,
        )
        .applyMatrix4(sceneRegistry.modelMesh.matrixWorld);
      projVec.y += selected.scale * 0.38;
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
