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
 * Unified 3D interaction engine:
 *  - Bridges continuous pointer drags straight from the DOM StickerDock into 3D space
 *  - Handles dragging floating or stuck stickers in 3D space
 *  - Computes raycast snap targets on the rotating 3D model + proximity slow-to-stop
 *  - Projects the selected sticker's 3D world position to screen coords at 60fps for DeletePill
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

  const prevClientRef = useRef<{ x: number; y: number } | null>(null);
  const lastSnapKeyRef = useRef<string>('');

  useEffect(() => {
    sceneRegistry.camera = camera;
    sceneRegistry.canvasEl = gl.domElement;
  }, [camera, gl.domElement]);

  // Global window pointer listeners so dock -> 3D drag never drops if pointer moves fast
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

      // If user dropped a brand-new dock sticker back onto the bottom dock tray, cancel cleanly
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
    // Decay pointer velocity smoothly when pointer stops moving
    sceneRegistry.pointerVelocity.multiplyScalar(Math.exp(-10 * delta));

    const store = useStickerStore.getState();
    const drag = store.dragSession;
    const canvas = gl.domElement;
    const rect = canvas.getBoundingClientRect();

    // 1. Live Drag Raycasting + Magnetic Surface Snap
    if (drag && drag.hasMoved && rect.width > 0 && rect.height > 0) {
      document.body.style.cursor = 'grabbing';

      ndc.set(
        ((sceneRegistry.pointerClientX - rect.left) / rect.width) * 2 - 1,
        -((sceneRegistry.pointerClientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);

      const modelGroup = sceneRegistry.modelGroup;
      const modelMesh = sceneRegistry.modelMesh;

      let snapPreview: SnapPreview | null = null;
      let worldPos: Vec3 = drag.worldPosition;
      let proximity = 0;

      // Compute camera-facing drag plane passing near the model center (slightly forward for visibility)
      camera.getWorldDirection(camDir);
      modelCenter.set(0, 0, 0);
      if (modelGroup) {
        modelGroup.getWorldPosition(modelCenter);
      }
      const planeOrigin = modelCenter.clone().addScaledVector(camDir, -0.35);
      dragPlane.setFromNormalAndCoplanarPoint(camDir.clone().negate(), planeOrigin);

      if (raycaster.ray.intersectPlane(dragPlane, planeHit)) {
        // Clamp dragged floating sticker within a pleasant studio radius
        const offset = planeHit.clone().sub(modelCenter);
        if (offset.length() > 3.6) {
          offset.setLength(3.6);
          planeHit.copy(modelCenter).add(offset);
        }
        worldPos = [planeHit.x, planeHit.y, planeHit.z];
      }

      if (modelMesh && modelGroup) {
        modelGroup.updateWorldMatrix(true, true);
        modelMesh.updateWorldMatrix(true, false);

        const hits = raycaster.intersectObject(modelMesh, false);
        const hit = hits[0];
        if (hit && hit.face) {
          // Convert world hit point + surface normal into modelMesh local space
          invModelMatrix.copy(modelMesh.matrixWorld).invert();
          localPos.copy(hit.point).applyMatrix4(invModelMatrix);

          localNorm.copy(hit.face.normal).normalize();
          normalMatrix.getNormalMatrix(modelMesh.matrixWorld);
          worldNorm.copy(localNorm).applyMatrix3(normalMatrix).normalize();

          // Ensure normal points outward toward the camera
          if (worldNorm.dot(raycaster.ray.direction) > 0) {
            localNorm.negate();
            worldNorm.negate();
          }

          snapPreview = {
            localPosition: [localPos.x, localPos.y, localPos.z],
            localNormal: [localNorm.x, localNorm.y, localNorm.z],
            worldPosition: [hit.point.x, hit.point.y, hit.point.z],
            worldNormal: [worldNorm.x, worldNorm.y, worldNorm.z],
            twist: drag.twist,
            scale: drag.scale,
          };
          worldPos = [hit.point.x, hit.point.y, hit.point.z];
          proximity = 1.0;
        } else {
          // Compute proximity to model bounding sphere so cat smoothly slows down BEFORE contact!
          const distToCenter = Math.hypot(
            worldPos[0] - modelCenter.x,
            worldPos[1] - modelCenter.y,
            worldPos[2] - modelCenter.z,
          );
          const radius = sceneRegistry.modelBoundingRadius || 1.35;
          const inner = Math.max(PROXIMITY_INNER_RADIUS, radius * 1.02);
          const outer = Math.max(PROXIMITY_OUTER_RADIUS, radius * 1.95);
          proximity = THREE.MathUtils.clamp(
            1 - (distToCenter - inner) / Math.max(outer - inner, 0.01),
            0,
            1,
          );
        }
      }

      // Quantize snap updates slightly so DecalGeometry only rebuilds on visible movement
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
      lastSnapKeyRef.current = '';
    }

    // 2. Project currently selected sticker to 2D viewport pixels for floating DeletePill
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
      projVec.y += selected.scale * 0.36;
      anchorReady = true;
    }

    if (!anchorReady) return;

    projVec.project(camera);
    const inFront = projVec.z >= -1 && projVec.z <= 1;
    const screenX = (projVec.x * 0.5 + 0.5) * size.width + rect.left;
    const screenY = (-projVec.y * 0.5 + 0.5) * size.height + rect.top;

    // Clamp cleanly inside viewport so DeletePill is always reachable
    const clampedX = THREE.MathUtils.clamp(screenX, 76, window.innerWidth - 76);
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
