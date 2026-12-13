import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import { getStickerTexture } from './textureCache';
import { createClothStickerMaterial, createDecalStickerMaterial } from './stickerShaders';
import { buildFastStickerDecal, computeMacroSurfaceNormal, type DrapedGridMeta } from './fastDecal';
import {
  createSoftShadowMaterial,
  getStickerSoftShadowTexture,
  SHADOW_SCALE_MULT,
} from './softShadow';
import { getStickerUvContour } from './stickerContours';
import type { DragSession, SnapPreview, StickerAsset, Vec3 } from '../types/stickers';

const DRAG_MOVE_THRESHOLD_PX = 5;
const DETACH_HYSTERESIS_MS = 70; // Prevents jittery snap-in/snap-out flicker on cat silhouette edge!
const HOVER_LIFT_HEIGHT = 0.042; // Crisp hover gap above clay so soft Gaussian shadow reads physically!

/**
 * 100% Imperative 60fps Drag & Stick Rig:
 *  - ZERO React re-renders during the entire drag gesture (eliminates all drag/snap jitter!)
 *  - Smooth camera-facing wavy floating cloth mesh when dragging in free space
 *  - Smooth hysteresis-stabilized curved decal hovering ~1.5cm above the cat + soft contact shadow
 *    projected directly onto the white clay underneath so you physically FEEL where it will stick!
 *  - Also projects the selected sticker anchor at 60fps for DeletePill.
 */
export function DragStickerRig() {
  const dragSession = useStickerStore((s) => s.dragSession);
  const catalog = useStickerStore((s) => s.catalog);

  const asset = useMemo(
    () => (dragSession ? catalog.find((a) => a.id === dragSession.assetId) ?? null : null),
    [dragSession, catalog],
  );

  return (
    <>
      <SelectedAnchorProjector />
      {dragSession && asset && (
        <ActiveDragSessionRig session={dragSession} asset={asset} />
      )}
    </>
  );
}

/**
 * Dedicated imperative rig mounted ONLY while a drag session is active.
 */
function ActiveDragSessionRig({
  session,
  asset,
}: {
  session: DragSession;
  asset: StickerAsset;
}) {
  const { camera, gl } = useThree();

  const clothMeshRef = useRef<THREE.Mesh>(null);
  const previewDecalRef = useRef<THREE.Mesh>(null);
  const shadowDecalRef = useRef<THREE.Mesh>(null);

  const texture = useMemo(() => getStickerTexture(asset.src), [asset.src]);
  const shadowTexture = useMemo(() => getStickerSoftShadowTexture(asset.src), [asset.src]);
  const clothMaterial = useMemo(
    () => createClothStickerMaterial(texture, session.waveSeed),
    [texture, session.waveSeed],
  );
  const decalMaterial = useMemo(() => {
    const m = createDecalStickerMaterial(texture, 95);
    m.uniforms.uOpacity.value = 0;
    return m;
  }, [texture]);
  const shadowMaterial = useMemo(
    () => createSoftShadowMaterial(shadowTexture),
    [shadowTexture],
  );

  useEffect(() => {
    void getStickerUvContour(asset.src);
  }, [asset.src]);

  useEffect(() => {
    return () => {
      clothMaterial.dispose();
      decalMaterial.dispose();
      shadowMaterial.dispose();
    };
  }, [clothMaterial, decalMaterial, shadowMaterial]);

  // Dispose imperative preview geometries cleanly on unmount
  const currentDecalGeoRef = useRef<THREE.BufferGeometry | null>(null);
  const currentShadowGeoRef = useRef<THREE.BufferGeometry | null>(null);
  useEffect(() => {
    return () => {
      currentDecalGeoRef.current?.dispose();
      currentShadowGeoRef.current?.dispose();
    };
  }, []);

  // Reusable math scratch objects (zero per-frame heap allocations!)
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  const ndc = useMemo(() => new THREE.Vector2(), []);
  const dragPlane = useMemo(() => new THREE.Plane(), []);
  const camDir = useMemo(() => new THREE.Vector3(), []);
  const planeHit = useMemo(() => new THREE.Vector3(), []);
  const modelCenter = useMemo(() => new THREE.Vector3(), []);
  const invModelMatrix = useMemo(() => new THREE.Matrix4(), []);
  const normalMatrix = useMemo(() => new THREE.Matrix3(), []);
  const hitLocalPos = useMemo(() => new THREE.Vector3(), []);
  const hitLocalNorm = useMemo(() => new THREE.Vector3(), []);
  const hitWorldNorm = useMemo(() => new THREE.Vector3(), []);
  const clothTargetPos = useMemo(() => new THREE.Vector3(), []);

  // Live imperative drag state (read once on pointerup -> ZERO Zustand set() during drag!)
  const runtimeRef = useRef({
    hasMoved: session.hasMoved,
    initializedPos: false,
    worldPos: new THREE.Vector3(...session.worldPosition),
    smoothClothPos: new THREE.Vector3(...session.worldPosition),
    lastHitWorldPos: new THREE.Vector3(...session.worldPosition),
    lastHitWorldNorm: new THREE.Vector3(0, 0, 1),
    smoothVel: new THREE.Vector2(0, 0),
    isSnapped: session.proximity > 0.5,
    lastHitMs: performance.now(),
    snapBlend: session.proximity,
    pickupLift: 0, // Smooth 0 -> 1 Allo-style pick-up scale lift on grab!
    peelLift: session.proximity > 0.5 ? 0 : 1, // Smoothly peels off clay when re-grabbing a stuck sticker!
    smoothLocalPos: new THREE.Vector3(),
    smoothLocalNorm: new THREE.Vector3(0, 0, 1),
    lastBuiltPos: new THREE.Vector3(999, 999, 999),
    lastBuiltNorm: new THREE.Vector3(0, 0, 1),
    latestSnap: null as SnapPreview | null,
    prevClient: null as { x: number; y: number } | null,
  });

  // Global pointer tracking for this drag session
  useEffect(() => {
    const rt = runtimeRef.current;

    const onPointerMove = (e: PointerEvent) => {
      if (rt.prevClient) {
        const dx = (e.clientX - rt.prevClient.x) / Math.max(window.innerWidth, 1);
        const dy = -(e.clientY - rt.prevClient.y) / Math.max(window.innerHeight, 1);
        sceneRegistry.pointerVelocity.set(
          THREE.MathUtils.clamp(dx * 24, -1.6, 1.6),
          THREE.MathUtils.clamp(dy * 24, -1.6, 1.6),
        );
      }
      rt.prevClient = { x: e.clientX, y: e.clientY };
      sceneRegistry.pointerClientX = e.clientX;
      sceneRegistry.pointerClientY = e.clientY;

      if (!rt.hasMoved) {
        const dist = Math.hypot(
          e.clientX - session.startClientX,
          e.clientY - session.startClientY,
        );
        if (dist >= DRAG_MOVE_THRESHOLD_PX) {
          rt.hasMoved = true;
          useStickerStore.getState().markDragMoved();
        }
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      sceneRegistry.pointerVelocity.set(0, 0);
      document.body.style.cursor = 'auto';

      const store = useStickerStore.getState();
      if (!store.dragSession) return;

      // Cancel if a brand-new dock sticker is dropped right back onto the dock tray
      if (session.origin === 'dock') {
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
            return;
          }
        }
      }

      const finalPos: Vec3 = [rt.worldPos.x, rt.worldPos.y, rt.worldPos.z];
      const finalSnap = rt.isSnapped ? rt.latestSnap : null;
      store.commitDrag(finalPos, finalSnap);
    };

    const onPointerCancel = () => {
      sceneRegistry.pointerVelocity.set(0, 0);
      document.body.style.cursor = 'auto';
      useStickerStore.getState().cancelDrag();
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
    };
  }, [session.origin, session.startClientX, session.startClientY]);

  const clampedAspect = Math.min(Math.max(asset.aspect, 0.5), 2.4);
  const planeW = session.scale * clampedAspect;
  const planeH = session.scale;

  useFrame((state, delta) => {
    const rt = runtimeRef.current;
    sceneRegistry.pointerVelocity.multiplyScalar(Math.exp(-10 * delta));

    const clothMesh = clothMeshRef.current;
    const previewMesh = previewDecalRef.current;
    const shadowMesh = shadowDecalRef.current;

    if (!rt.hasMoved) {
      if (clothMesh) clothMesh.visible = false;
      if (previewMesh) previewMesh.visible = false;
      if (shadowMesh) shadowMesh.visible = false;
      return;
    }

    document.body.style.cursor = 'grabbing';
    sceneRegistry.markInteraction();

    const rect = gl.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    ndc.set(
      ((sceneRegistry.pointerClientX - rect.left) / rect.width) * 2 - 1,
      -((sceneRegistry.pointerClientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(ndc, camera);

    const modelGroup = sceneRegistry.modelGroup;
    const modelMesh = sceneRegistry.modelMesh;
    const modelRadius = sceneRegistry.modelBoundingRadius || 1.38;

    camera.getWorldDirection(camDir);
    modelCenter.set(0, 0, 0);
    if (modelGroup) modelGroup.getWorldPosition(modelCenter);

    // 1. Compute clean collision-free floating world position in front of cat
    const planeOrigin = modelCenter.clone().addScaledVector(camDir, -(modelRadius * 0.48));
    dragPlane.setFromNormalAndCoplanarPoint(camDir.clone().negate(), planeOrigin);

    if (raycaster.ray.intersectPlane(dragPlane, planeHit)) {
      const offset = planeHit.clone().sub(modelCenter);
      if (offset.length() > 4.2) {
        offset.setLength(4.2);
        planeHit.copy(modelCenter).add(offset);
      }
      const toHit = planeHit.clone().sub(modelCenter);
      const minDist = modelRadius + 0.18;
      if (toHit.length() < minDist) {
        const radial = toHit.clone().addScaledVector(camDir, -toHit.dot(camDir));
        const r2 = radial.lengthSq();
        const needZ = Math.sqrt(Math.max(0.01, minDist * minDist - r2));
        planeHit.copy(modelCenter).add(radial).addScaledVector(camDir, -needZ);
      }
      rt.worldPos.copy(planeHit);
    }

    // 2. Raycast against cat mesh with clean detach hysteresis (zero edge flicker!)
    const now = performance.now();
    let directHit = false;

    if (modelMesh && modelGroup) {
      modelGroup.updateWorldMatrix(true, true);
      modelMesh.updateWorldMatrix(true, false);

      const hits = raycaster.intersectObject(modelMesh, false);
      const hit = hits[0];

      if (hit && hit.face) {
        directHit = true;
        rt.lastHitMs = now;

        invModelMatrix.copy(modelMesh.matrixWorld).invert();
        hitLocalPos.copy(hit.point).applyMatrix4(invModelMatrix);

        hitLocalNorm.copy(hit.face.normal).normalize();
        normalMatrix.getNormalMatrix(modelMesh.matrixWorld);
        hitWorldNorm.copy(hitLocalNorm).applyMatrix3(normalMatrix).normalize();

        if (hitWorldNorm.dot(raycaster.ray.direction) > 0) {
          hitLocalNorm.negate();
          hitWorldNorm.negate();
        }

        // Smooth normal over a local macro neighborhood so small features (muzzle/eyes) never skew the sticker!
        const macroNorm = computeMacroSurfaceNormal(
          modelMesh,
          hitLocalPos,
          hitLocalNorm,
          session.scale * 0.24,
        );

        if (!rt.isSnapped) {
          rt.smoothLocalPos.copy(hitLocalPos);
          rt.smoothLocalNorm.copy(macroNorm);
          rt.isSnapped = true;
        } else {
          const follow = 1 - Math.exp(-26 * delta);
          rt.smoothLocalPos.lerp(hitLocalPos, follow);
          rt.smoothLocalNorm.lerp(macroNorm, follow).normalize();
        }

        rt.lastHitWorldPos.copy(hit.point);
        rt.lastHitWorldNorm.copy(hitWorldNorm);

        rt.latestSnap = {
          localPosition: [rt.smoothLocalPos.x, rt.smoothLocalPos.y, rt.smoothLocalPos.z],
          localNormal: [rt.smoothLocalNorm.x, rt.smoothLocalNorm.y, rt.smoothLocalNorm.z],
          worldPosition: [hit.point.x, hit.point.y, hit.point.z],
          worldNormal: [hitWorldNorm.x, hitWorldNorm.y, hitWorldNorm.z],
          twist: session.twist,
          scale: session.scale,
        };
      } else if (rt.isSnapped && now - rt.lastHitMs > DETACH_HYSTERESIS_MS) {
        rt.isSnapped = false;
        rt.latestSnap = null;
      }
    }

    // 3. Smooth blend between floating cloth (0) and hovering curved surface decal + shadow (1)
    const blendTarget = rt.isSnapped ? 1 : 0;
    rt.snapBlend = THREE.MathUtils.damp(rt.snapBlend, blendTarget, 18, delta);
    rt.pickupLift = THREE.MathUtils.damp(rt.pickupLift, 1, 20, delta);
    rt.peelLift = THREE.MathUtils.damp(rt.peelLift, 1, 24, delta);

    const t = state.clock.elapsedTime;
    const reduced = sceneRegistry.prefersReducedMotion;
    const goboVal = useStickerStore.getState().sunlightGobo ? 1.0 : 0.0;

    // 4. Update Floating Cloth Mesh (Allo-style 1.065x pick-up lift + glides down during snap!)
    if (clothMesh) {
      const clothAlpha = Math.max(0, 1 - rt.snapBlend * 1.25);
      clothMesh.visible = clothAlpha > 0.01;
      clothTargetPos.copy(rt.worldPos);
      if (rt.snapBlend > 0.005 && rt.latestSnap) {
        clothTargetPos.lerp(
          rt.lastHitWorldPos.clone().addScaledVector(rt.lastHitWorldNorm, HOVER_LIFT_HEIGHT + 0.02),
          rt.snapBlend,
        );
      }
      if (!rt.initializedPos) {
        rt.smoothClothPos.copy(clothTargetPos);
        rt.initializedPos = true;
      } else {
        rt.smoothClothPos.lerp(clothTargetPos, 1 - Math.exp(-28 * delta));
      }
      if (clothMesh.visible) {
        clothMesh.position.copy(rt.smoothClothPos);
        clothMesh.quaternion.copy(camera.quaternion);
        clothMesh.rotateZ(session.twist * 0.45);
        const airLiftScale = reduced ? 1.0 : 1.0 + rt.pickupLift * 0.065 * clothAlpha;
        clothMesh.scale.setScalar(airLiftScale);

        rt.smoothVel.lerp(sceneRegistry.pointerVelocity, 1 - Math.exp(-14 * delta));
        clothMaterial.uniforms.uDragVel.value.copy(rt.smoothVel);
        clothMaterial.uniforms.uWaveStrength.value = reduced ? 0.1 : 1.1 * (1 - rt.snapBlend * 0.7);
        clothMaterial.uniforms.uOpacity.value = clothAlpha;
        clothMaterial.uniforms.uGoboEnabled.value = goboVal;
        clothMaterial.uniforms.uTime.value = reduced ? 0 : t;
      }
    }

    // 5. Imperatively update Hovering Curved Decal + Soft Contact Shadow on the cat (ZERO React renders!)
    if (previewMesh && shadowMesh && modelMesh) {
      const decalAlpha = Math.min(1, rt.snapBlend * 1.15);
      const showDecal = decalAlpha > 0.01 && rt.latestSnap !== null;
      previewMesh.visible = showDecal;
      shadowMesh.visible = showDecal;

      if (showDecal) {
        // Sync both meshes directly to the rotating cat's world transform
        previewMesh.matrixAutoUpdate = false;
        shadowMesh.matrixAutoUpdate = false;
        previewMesh.matrix.copy(modelMesh.matrixWorld);
        previewMesh.matrixWorld.copy(modelMesh.matrixWorld);
        shadowMesh.matrix.copy(modelMesh.matrixWorld);
        shadowMesh.matrixWorld.copy(modelMesh.matrixWorld);

        // Rebuild draped preview & silky Gaussian shadow imperatively ONLY when pointer glided > 0.008 units!
        const movedDist = rt.smoothLocalPos.distanceTo(rt.lastBuiltPos);
        const normDelta = 1 - rt.smoothLocalNorm.dot(rt.lastBuiltNorm);
        if (directHit && (movedDist > 0.008 || normDelta > 0.004 || !currentDecalGeoRef.current)) {
          rt.lastBuiltPos.copy(rt.smoothLocalPos);
          rt.lastBuiltNorm.copy(rt.smoothLocalNorm);

          // Build flush at surface (0.011) so peelLift can smoothly lift it 0 -> HOVER_LIFT_HEIGHT!
          const nextDecalGeo = buildFastStickerDecal(
            modelMesh,
            rt.smoothLocalPos,
            rt.smoothLocalNorm,
            asset.aspect,
            session.scale * (reduced ? 1.0 : 1.028),
            session.twist,
            0.011,
            { segments: 20, skipMacroSmooth: true },
          );
          const nextShadowGeo = buildFastStickerDecal(
            modelMesh,
            rt.smoothLocalPos,
            rt.smoothLocalNorm,
            asset.aspect,
            session.scale * SHADOW_SCALE_MULT,
            session.twist,
            0.005,
            { segments: 18, skipMacroSmooth: true },
          );

          currentDecalGeoRef.current?.dispose();
          currentShadowGeoRef.current?.dispose();
          currentDecalGeoRef.current = nextDecalGeo;
          currentShadowGeoRef.current = nextShadowGeo;
          previewMesh.geometry = nextDecalGeo;
          shadowMesh.geometry = nextShadowGeo;
        }

        // Smooth peel-off elevation along outward drape normals when grabbing a stuck sticker
        const activeGeo = currentDecalGeoRef.current;
        const gridMeta = activeGeo?.userData?.gridMeta as DrapedGridMeta | undefined;
        if (activeGeo && gridMeta) {
          const posAttr = activeGeo.attributes.position;
          const pArr = posAttr.array as Float32Array;
          const bp = gridMeta.basePos;
          const ld = gridMeta.liftDir;
          const liveLift = (HOVER_LIFT_HEIGHT - 0.011) * rt.peelLift;
          for (let i = 0; i < pArr.length; i += 3) {
            pArr[i] = bp[i] + ld[i] * liveLift;
            pArr[i + 1] = bp[i + 1] + ld[i + 1] * liveLift;
            pArr[i + 2] = bp[i + 2] + ld[i + 2] * liveLift;
          }
          posAttr.needsUpdate = true;
        }

        decalMaterial.uniforms.uOpacity.value = decalAlpha * 0.98;
        decalMaterial.uniforms.uGoboEnabled.value = goboVal;
        decalMaterial.uniforms.uTime.value = t;

        shadowMaterial.uniforms.uOpacity.value = decalAlpha * rt.peelLift;
      }
    }
  });

  return (
    <>
      <mesh ref={clothMeshRef} renderOrder={420} visible={false}>
        <planeGeometry args={[planeW, planeH, 28, 28]} />
        <primitive object={clothMaterial} attach="material" />
      </mesh>
      <mesh
        ref={shadowDecalRef}
        material={shadowMaterial}
        renderOrder={430}
        frustumCulled={false}
        visible={false}
      />
      <mesh
        ref={previewDecalRef}
        material={decalMaterial}
        renderOrder={440}
        frustumCulled={false}
        visible={false}
      />
    </>
  );
}

/**
 * Lightweight 60fps projector keeping the floating DeletePill anchored cleanly
 * above whichever sticker is currently selected.
 */
function SelectedAnchorProjector() {
  const { camera, gl, size } = useThree();
  const projVec = useMemo(() => new THREE.Vector3(), []);
  const localNorm = useMemo(() => new THREE.Vector3(), []);

  useEffect(() => {
    sceneRegistry.camera = camera;
    sceneRegistry.canvasEl = gl.domElement;
  }, [camera, gl.domElement]);

  useFrame(() => {
    const store = useStickerStore.getState();
    const selectedId = store.selectedStickerId;
    const hideWhileDragging = store.dragSession !== null && store.dragSession.hasMoved;

    if (!selectedId || hideWhileDragging) {
      if (sceneRegistry.selectedAnchor.visible) {
        sceneRegistry.emitAnchor({ x: 0, y: 0, visible: false, stickerId: null });
      }
      return;
    }

    const selected = store.placedStickers.find((s) => s.id === selectedId);
    if (!selected) {
      if (sceneRegistry.selectedAnchor.visible) {
        sceneRegistry.emitAnchor({ x: 0, y: 0, visible: false, stickerId: null });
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
      projVec.y += selected.scale * 0.48;
      anchorReady = true;
    }

    if (!anchorReady) return;

    const rect = gl.domElement.getBoundingClientRect();
    projVec.project(camera);
    const inFront = projVec.z >= -1 && projVec.z <= 1;
    const screenX = (projVec.x * 0.5 + 0.5) * size.width + rect.left;
    const screenY = (-projVec.y * 0.5 + 0.5) * size.height + rect.top;

    const clampedX = THREE.MathUtils.clamp(screenX, 64, window.innerWidth - 64);
    const clampedY = THREE.MathUtils.clamp(screenY, 64, window.innerHeight - 176);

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
