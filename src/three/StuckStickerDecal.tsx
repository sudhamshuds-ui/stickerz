import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { ThreeEvent, useFrame } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import { getStickerTexture } from './textureCache';
import type { DrapedGridMeta } from './fastDecal';
import { buildGeodesicStickerDecal, stickerWalkRadius } from './geodesicDecal';
import { HOVER_LIFT_HEIGHT, stuckSurfaceLift } from './stickerLift';
import { createDecalStickerMaterial } from './stickerShaders';
import {
  createSoftShadowMaterial,
  getStickerSoftShadowTexture,
  SHADOW_SCALE_MULT,
} from './softShadow';
import {
  buildDecalContour3D,
  getCachedStickerUvContour,
  getStickerUvContour,
} from './stickerContours';
import type { PlacedSticker, StickerAsset } from '../types/stickers';

const PRESS_DOWN_MS = 210; // Tactile press-down from hover height into flush surface contact
const INITIAL_HOVER_OFFSET = HOVER_LIFT_HEIGHT; // EXACTLY the drag preview's hover, so release never jumps

interface StuckStickerDecalProps {
  sticker: PlacedSticker;
  asset: StickerAsset;
  targetMesh: THREE.Mesh;
}

/**
 * Conformal BVH-draped matte-paper sticker on complex 3D geometry:
 *  - Wraps smoothly over muzzles, eye dimples, cheeks, ears, and paws with ZERO tears,
 *    ZERO straight-line box clipping, and ZERO spiderweb z-fighting!
 *  - Animates smoothly from hover height flush onto the clay on release while its soft
 *    Gaussian landing shadow gently melts away into the surface
 *  - O(1) bilinear grid contour lookup for zero-jitter Forage SVG highlighting
 */
export function StuckStickerDecal({
  sticker,
  asset,
  targetMesh,
}: StuckStickerDecalProps) {
  const meshRef = useRef<THREE.Mesh>(null);
  const shadowMeshRef = useRef<THREE.Mesh>(null);
  const [hovered, setHovered] = useState(false);

  const dragSession = useStickerStore((s) => s.dragSession);
  const startSceneDrag = useStickerStore((s) => s.startSceneDrag);

  const isActivelyMoving =
    dragSession?.stickerId === sticker.id && dragSession.hasMoved;

  const texture = useMemo(() => getStickerTexture(asset.src), [asset.src]);
  const shadowTex = useMemo(() => getStickerSoftShadowTexture(asset.src), [asset.src]);

  const material = useMemo(
    () => createDecalStickerMaterial(texture, sticker.layerIndex),
    [texture, sticker.layerIndex],
  );
  const shadowMaterial = useMemo(() => {
    const m = createSoftShadowMaterial(shadowTex);
    m.uniforms.uOpacity.value = 0;
    return m;
  }, [shadowTex]);

  useEffect(() => {
    return () => {
      material.dispose();
      shadowMaterial.dispose();
    };
  }, [material, shadowMaterial]);

  const stuck = sticker.stuck;

  // Build high-res 34x34 conformal draped sticker mesh + matching soft landing shadow mesh
  const decalData = useMemo(() => {
    if (!stuck) return null;
    const localPos = new THREE.Vector3(...stuck.localPosition);
    const localNorm = new THREE.Vector3(...stuck.localNormal);
    const lift = stuckSurfaceLift(sticker.layerIndex);
    const walkRadius = stickerWalkRadius(asset.aspect, sticker.scale);

    // Shadow first: it is the bigger footprint, so the decal reuses the same geodesic walk
    const shadowGeo = buildGeodesicStickerDecal(
      targetMesh,
      localPos,
      localNorm,
      asset.aspect,
      sticker.scale * SHADOW_SCALE_MULT,
      stuck.twist,
      0.004,
      { segments: 20, walkRadius },
    );
    const geo = buildGeodesicStickerDecal(
      targetMesh,
      localPos,
      localNorm,
      asset.aspect,
      sticker.scale,
      stuck.twist,
      lift,
      { segments: 44, walkRadius },
    );

    const meta = geo.userData.gridMeta as DrapedGridMeta | undefined;
    const basePos =
      meta?.basePos ??
      new Float32Array(geo.attributes.position.array as Float32Array);
    const liftDir = meta?.liftDir ?? null;

    // Start freshly dropped sticker cleanly at hover height on frame 0 (zero flash at flush!)
    const posAttr = geo.attributes.position;
    if (posAttr && liftDir && performance.now() - sticker.settledAt < PRESS_DOWN_MS) {
      const pArr = posAttr.array as Float32Array;
      for (let i = 0; i < pArr.length; i += 3) {
        pArr[i] = basePos[i] + liftDir[i] * INITIAL_HOVER_OFFSET;
        pArr[i + 1] = basePos[i + 1] + liftDir[i + 1] * INITIAL_HOVER_OFFSET;
        pArr[i + 2] = basePos[i + 2] + liftDir[i + 2] * INITIAL_HOVER_OFFSET;
      }
      posAttr.needsUpdate = true;
    }

    return { geo, shadowGeo, basePos, liftDir };
  }, [
    targetMesh,
    stuck?.localPosition[0],
    stuck?.localPosition[1],
    stuck?.localPosition[2],
    stuck?.localNormal[0],
    stuck?.localNormal[1],
    stuck?.localNormal[2],
    stuck?.twist,
    asset.aspect,
    sticker.scale,
    sticker.layerIndex,
  ]);

  useEffect(() => {
    return () => {
      decalData?.geo.dispose();
      decalData?.shadowGeo.dispose();
    };
  }, [decalData]);

  // Precompute exact 3D local contour points ONCE via O(1) bilinear lookup on the draped grid
  const contour3DRef = useRef<Float32Array | null>(null);
  useEffect(() => {
    contour3DRef.current = null;
    if (!decalData) return;

    let cancelled = false;
    const cached = getCachedStickerUvContour(asset.src);
    if (cached) {
      contour3DRef.current = buildDecalContour3D(decalData.geo, cached, decalData.basePos);
    } else {
      void getStickerUvContour(asset.src).then((uvContour) => {
        if (!cancelled) {
          contour3DRef.current = buildDecalContour3D(decalData.geo, uvContour, decalData.basePos);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [decalData, asset.src]);

  useEffect(() => {
    const obj = meshRef.current;
    if (!obj || !decalData) return;
    sceneRegistry.stickerVisuals.set(sticker.id, {
      id: sticker.id,
      src: asset.src,
      mesh: obj,
      kind: 'stuck',
      getDecalContour3D: () => contour3DRef.current,
    });
    return () => {
      sceneRegistry.stickerVisuals.delete(sticker.id);
      if (sceneRegistry.hoveredStickerId === sticker.id) {
        sceneRegistry.hoveredStickerId = null;
      }
    };
  }, [sticker.id, asset.src, decalData]);

  useEffect(() => {
    if (!hovered) return;
    sceneRegistry.hoveredStickerId = sticker.id;
    document.body.style.cursor = 'pointer';
    return () => {
      if (sceneRegistry.hoveredStickerId === sticker.id) {
        sceneRegistry.hoveredStickerId = null;
      }
      if (document.body.style.cursor === 'pointer') {
        document.body.style.cursor = 'auto';
      }
    };
  }, [hovered, sticker.id]);

  const settledPressDoneRef = useRef(false);
  useEffect(() => {
    settledPressDoneRef.current = false;
  }, [sticker.settledAt, decalData]);

  useFrame((state) => {
    const mesh = meshRef.current;
    const shadowMesh = shadowMeshRef.current;
    if (!mesh || !stuck || !decalData) return;

    mesh.visible = !isActivelyMoving;
    if (isActivelyMoving) {
      if (shadowMesh) shadowMesh.visible = false;
      return;
    }

    const store = useStickerStore.getState();
    material.uniforms.uTime.value = state.clock.elapsedTime;
    material.uniforms.uGoboEnabled.value = store.sunlightGobo ? 1.0 : 0.0;

    // Tactile press-down settle from hover height -> flush onto clay + soft shadow melt-out!
    if (!settledPressDoneRef.current) {
      const elapsed = performance.now() - sticker.settledAt;
      const t = Math.min(1, elapsed / PRESS_DOWN_MS);
      const eased = 1 - Math.pow(1 - t, 3.2);
      const remainLift = INITIAL_HOVER_OFFSET * (1 - eased);

      const posAttr = decalData.geo.attributes.position;
      const basePos = decalData.basePos;
      const liftDir = decalData.liftDir;

      if (posAttr && liftDir) {
        const pArr = posAttr.array as Float32Array;
        for (let i = 0; i < pArr.length; i += 3) {
          pArr[i] = basePos[i] + liftDir[i] * remainLift;
          pArr[i + 1] = basePos[i + 1] + liftDir[i + 1] * remainLift;
          pArr[i + 2] = basePos[i + 2] + liftDir[i + 2] * remainLift;
        }
        posAttr.needsUpdate = true;
      }

      material.uniforms.uOpacity.value = 0.96 + 0.04 * eased;

      if (shadowMesh) {
        const shadowFade = 1 - eased;
        shadowMesh.visible = shadowFade > 0.015;
        shadowMaterial.uniforms.uOpacity.value = shadowFade * 0.9;
      }

      if (t >= 1) {
        settledPressDoneRef.current = true;
        if (shadowMesh) shadowMesh.visible = false;
      }
    } else if (shadowMesh && shadowMesh.visible) {
      shadowMesh.visible = false;
    }
  });

  if (!decalData || !stuck) return null;

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    const worldPt = e.point;
    startSceneDrag(sticker.id, e.nativeEvent.clientX, e.nativeEvent.clientY, [
      worldPt.x,
      worldPt.y,
      worldPt.z,
    ]);
  };

  return (
    <>
      <mesh
        ref={shadowMeshRef}
        geometry={decalData.shadowGeo}
        material={shadowMaterial}
        renderOrder={15 + sticker.layerIndex}
        visible={false}
      />
      <mesh
        ref={meshRef}
        geometry={decalData.geo}
        material={material}
        renderOrder={20 + sticker.layerIndex}
        onPointerOver={(e) => {
          e.stopPropagation();
          setHovered(true);
        }}
        onPointerOut={() => setHovered(false)}
        onPointerDown={handlePointerDown}
        onClick={(e) => {
          e.stopPropagation();
        }}
      />
    </>
  );
}
