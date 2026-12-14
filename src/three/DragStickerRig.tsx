import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import { getStickerTexture } from './textureCache';
import { createClothStickerMaterial, createDecalStickerMaterial } from './stickerShaders';
import { computeMacroSurfaceNormal, type DrapedGridMeta } from './fastDecal';
import { buildGeodesicStickerDecal, stickerWalkRadius } from './geodesicDecal';
import { HOVER_LIFT_HEIGHT, stuckSurfaceLift } from './stickerLift';
import {
  createSoftShadowMaterial,
  getStickerSoftShadowTexture,
  SHADOW_SCALE_MULT,
} from './softShadow';
import { getStickerUvContour } from './stickerContours';
import type { DragSession, SnapPreview, StickerAsset, Vec3 } from '../types/stickers';

const DRAG_MOVE_THRESHOLD_PX = 5;
const DETACH_HYSTERESIS_MS = 70; // Prevents jittery snap-in/snap-out flicker on cat silhouette edge!
const PEEL_RATE = 16; // How fast a re-grabbed stuck sticker peels up to hover height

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
    smoothLocalPos: new THREE.Vector3(),
    smoothLocalNorm: new THREE.Vector3(0, 0, 1),
    lastBuiltPos: new THREE.Vector3(999, 999, 999),
    lastBuiltNorm: new THREE.Vector3(0, 0, 1),
    latestSnap: null as SnapPreview | null,
    prevClient: null as { x: number; y: number } | null,
    /** 0 = flush on the clay, 1 = full hover height (peels up when re-grabbing a stuck sticker) */
    hover: 1,
    /** Screen-space offset (px) from pointer to the sticker's center, kept for the whole drag */
    grabOffsetX: 0,
    grabOffsetY: 0,
    grabInit: false,
    /** Layer the sticker will get when dropped (its preview rests at that exact height) */
    targetLift: stuckSurfaceLift(useStickerStore.getState().nextLayerIndex),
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

  const clampedAspect = Math.min(Math.max(asset.aspect, 0.55), 1.75);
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

    // First moving frame of a re-grab: start exactly where the sticker already is
    // (no snap of its center to the cursor, no fly-in from the cat's middle)
    if (!rt.grabInit) {
      rt.grabInit = true;
      initGrabFromExisting(rt, session, camera, rect);
    }

    ndc.set(
      ((sceneRegistry.pointerClientX + rt.grabOffsetX - rect.left) / rect.width) * 2 - 1,
      -((sceneRegistry.pointerClientY + rt.grabOffsetY - rect.top) / rect.height) * 2 + 1,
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

        const shown = currentDecalGeoRef.current ? rt.lastBuiltPos : rt.smoothLocalPos;
        const shownN = currentDecalGeoRef.current ? rt.lastBuiltNorm : rt.smoothLocalNorm;
        rt.latestSnap = {
          localPosition: [shown.x, shown.y, shown.z],
          localNormal: [shownN.x, shownN.y, shownN.z],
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
    rt.hover = THREE.MathUtils.damp(rt.hover, 1, PEEL_RATE, delta);

    const t = state.clock.elapsedTime;
    const goboVal = useStickerStore.getState().sunlightGobo ? 1.0 : 0.0;

    // 4. Update Floating Cloth Mesh (glides down toward cat surface during snap crossfade!)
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
        clothMesh.scale.setScalar(1.0 + (1 - clothAlpha) * -0.04);

        rt.smoothVel.lerp(sceneRegistry.pointerVelocity, 1 - Math.exp(-14 * delta));
        clothMaterial.uniforms.uDragVel.value.copy(rt.smoothVel);
        clothMaterial.uniforms.uWaveStrength.value = 1.1 * (1 - rt.snapBlend * 0.7);
        clothMaterial.uniforms.uOpacity.value = clothAlpha;
        clothMaterial.uniforms.uGoboEnabled.value = goboVal;
        clothMaterial.uniforms.uTime.value = t;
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

        // Rebuild the geodesic preview drape whenever the sticker glides a few mm. It rests at
        // the exact height the stuck decal will have, then is lifted by `hover` per frame.
        const movedDist = rt.smoothLocalPos.distanceTo(rt.lastBuiltPos);
        const normDelta = 1 - rt.smoothLocalNorm.dot(rt.lastBuiltNorm);
        if (directHit && (movedDist > 0.003 || normDelta > 0.002 || !currentDecalGeoRef.current)) {
          rt.lastBuiltPos.copy(rt.smoothLocalPos);
          rt.lastBuiltNorm.copy(rt.smoothLocalNorm);

          const walkRadius = stickerWalkRadius(asset.aspect, session.scale);
          const nextShadowGeo = buildGeodesicStickerDecal(
            modelMesh,
            rt.smoothLocalPos,
            rt.smoothLocalNorm,
            asset.aspect,
            session.scale * SHADOW_SCALE_MULT,
            session.twist,
            0.004,
            { segments: 18, walkRadius },
          );
          const nextDecalGeo = buildGeodesicStickerDecal(
            modelMesh,
            rt.smoothLocalPos,
            rt.smoothLocalNorm,
            asset.aspect,
            session.scale,
            session.twist,
            rt.targetLift,
            { segments: 24, walkRadius },
          );
          // Snap the drop target to what is actually shown, so release never shifts it
          rt.latestSnap = {
            ...(rt.latestSnap as SnapPreview),
            localPosition: [rt.lastBuiltPos.x, rt.lastBuiltPos.y, rt.lastBuiltPos.z],
            localNormal: [rt.lastBuiltNorm.x, rt.lastBuiltNorm.y, rt.lastBuiltNorm.z],
          };

          currentDecalGeoRef.current?.dispose();
          currentShadowGeoRef.current?.dispose();
          currentDecalGeoRef.current = nextDecalGeo;
          currentShadowGeoRef.current = nextShadowGeo;
          previewMesh.geometry = nextDecalGeo;
          shadowMesh.geometry = nextShadowGeo;
        }

        // Lift the resting drape along its smooth surface normals by the live hover height
        const activeGeo = currentDecalGeoRef.current;
        const gridMeta = activeGeo?.userData?.gridMeta as DrapedGridMeta | undefined;
        if (activeGeo && gridMeta) {
          const posAttr = activeGeo.attributes.position;
          const pArr = posAttr.array as Float32Array;
          const bp = gridMeta.basePos;
          const ld = gridMeta.liftDir;
          const h = HOVER_LIFT_HEIGHT * rt.hover;
          for (let i = 0; i < pArr.length; i++) pArr[i] = bp[i] + ld[i] * h;
          posAttr.needsUpdate = true;
        }

        decalMaterial.uniforms.uOpacity.value = decalAlpha * 0.96;
        decalMaterial.uniforms.uGoboEnabled.value = goboVal;
        decalMaterial.uniforms.uTime.value = t;

        shadowMaterial.uniforms.uOpacity.value = decalAlpha * rt.hover;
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

type DragRuntime = {
  worldPos: THREE.Vector3;
  smoothClothPos: THREE.Vector3;
  initializedPos: boolean;
  isSnapped: boolean;
  snapBlend: number;
  smoothLocalPos: THREE.Vector3;
  smoothLocalNorm: THREE.Vector3;
  hover: number;
  grabOffsetX: number;
  grabOffsetY: number;
  targetLift: number;
};

const _proj = new THREE.Vector3();

/**
 * Seeds a re-grab (origin 'scene') from the sticker's current pose so the pickup is seamless:
 *  - keeps the screen offset between cursor and sticker center (it does not jump to the cursor)
 *  - stuck: preview starts at the exact stuck spot, flush (hover = 0), then peels up
 *  - floating: cloth starts exactly where the floating mesh is drifting
 */
function initGrabFromExisting(
  rt: DragRuntime,
  session: DragSession,
  camera: THREE.Camera,
  rect: DOMRect,
) {
  if (session.origin !== 'scene' || !session.stickerId) return;
  const sticker = useStickerStore.getState().placedStickers.find((s) => s.id === session.stickerId);
  if (!sticker) return;

  let haveCenter = false;
  if (sticker.mode === 'stuck' && sticker.stuck && sceneRegistry.modelMesh) {
    const mesh = sceneRegistry.modelMesh;
    mesh.updateWorldMatrix(true, false);
    rt.smoothLocalPos.set(...sticker.stuck.localPosition);
    rt.smoothLocalNorm.set(...sticker.stuck.localNormal).normalize();
    rt.isSnapped = true;
    rt.snapBlend = 1;
    rt.hover = 0;
    rt.targetLift = stuckSurfaceLift(sticker.layerIndex);
    _proj.copy(rt.smoothLocalPos).applyMatrix4(mesh.matrixWorld);
    haveCenter = true;
  } else if (sticker.mode === 'floating') {
    const obj = sceneRegistry.stickerObjects.get(sticker.id);
    if (obj) {
      obj.getWorldPosition(_proj);
      rt.worldPos.copy(_proj);
      rt.smoothClothPos.copy(_proj);
      rt.initializedPos = true;
      haveCenter = true;
    }
  }
  if (!haveCenter) return;

  _proj.project(camera);
  const cx = (_proj.x * 0.5 + 0.5) * rect.width + rect.left;
  const cy = (-_proj.y * 0.5 + 0.5) * rect.height + rect.top;
  rt.grabOffsetX = cx - session.startClientX;
  rt.grabOffsetY = cy - session.startClientY;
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
