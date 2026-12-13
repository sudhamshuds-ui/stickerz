import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { ThreeEvent, useFrame } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import { getStickerTexture } from './textureCache';
import { buildFastStickerDecal } from './fastDecal';
import { createDecalStickerMaterial } from './stickerShaders';
import {
  buildDecalContour3D,
  getCachedStickerUvContour,
  getStickerUvContour,
} from './stickerContours';
import type { PlacedSticker, StickerAsset } from '../types/stickers';

const PRESS_DOWN_MS = 210; // Crisp tactile press-down from hover height into flush surface contact!
const INITIAL_HOVER_OFFSET = 0.041; // Matches DragStickerRig's HOVER_LIFT_HEIGHT seamlessly!

interface StuckStickerDecalProps {
  sticker: PlacedSticker;
  asset: StickerAsset;
  targetMesh: THREE.Mesh;
}

/**
 * Clean surface-conforming matte-paper sticker on the 3D cat mesh:
 *  - Animates smoothly from hover height down flush onto the clay surface on release
 *    (so dropping a sticker physically presses it onto the cat!)
 *  - Precomputes exact 3D local contour points ONCE for zero-jitter Forage SVG highlighting!
 */
export function StuckStickerDecal({
  sticker,
  asset,
  targetMesh,
}: StuckStickerDecalProps) {
  const meshRef = useRef<THREE.Mesh>(null);
  const [hovered, setHovered] = useState(false);

  const dragSession = useStickerStore((s) => s.dragSession);
  const startSceneDrag = useStickerStore((s) => s.startSceneDrag);

  const isActivelyMoving =
    dragSession?.stickerId === sticker.id && dragSession.hasMoved;

  const texture = useMemo(() => getStickerTexture(asset.src), [asset.src]);
  const material = useMemo(
    () => createDecalStickerMaterial(texture, sticker.layerIndex),
    [texture, sticker.layerIndex],
  );

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  const stuck = sticker.stuck;

  // Build flush decal geometry + store original base positions for smooth press-down settle
  const decalData = useMemo(() => {
    if (!stuck) return null;
    const localPos = new THREE.Vector3(...stuck.localPosition);
    const localNorm = new THREE.Vector3(...stuck.localNormal);
    const lift = 0.0025 + Math.min(sticker.layerIndex, 40) * 0.00055;
    const geo = buildFastStickerDecal(
      targetMesh,
      localPos,
      localNorm,
      asset.aspect,
      sticker.scale,
      stuck.twist,
      lift,
    );
    const basePos = new Float32Array((geo.attributes.position.array as Float32Array).length);
    basePos.set(geo.attributes.position.array as Float32Array);

    // If freshly placed, start vertices at hover lift immediately (zero 1-frame flash at flush!)
    const posAttr = geo.attributes.position;
    const normAttr = geo.attributes.normal;
    if (posAttr && normAttr && performance.now() - sticker.settledAt < PRESS_DOWN_MS) {
      const pArr = posAttr.array as Float32Array;
      const nArr = normAttr.array as Float32Array;
      const nUnit = localNorm.clone().normalize();
      for (let i = 0; i < pArr.length; i += 3) {
        let lx = nArr[i] * 0.15 + nUnit.x * 0.85;
        let ly = nArr[i + 1] * 0.15 + nUnit.y * 0.85;
        let lz = nArr[i + 2] * 0.15 + nUnit.z * 0.85;
        const len = Math.hypot(lx, ly, lz) || 1;
        pArr[i] = basePos[i] + (lx / len) * INITIAL_HOVER_OFFSET;
        pArr[i + 1] = basePos[i + 1] + (ly / len) * INITIAL_HOVER_OFFSET;
        pArr[i + 2] = basePos[i + 2] + (lz / len) * INITIAL_HOVER_OFFSET;
      }
      posAttr.needsUpdate = true;
    }

    return { geo, basePos, localNorm: localNorm.clone().normalize() };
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
    };
  }, [decalData]);

  // Precompute exact 3D contour points on this decal ONCE for zero-jitter Forage SVG outline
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
    if (!mesh || !stuck || !decalData) return;

    mesh.visible = !isActivelyMoving;
    if (isActivelyMoving) return;

    const store = useStickerStore.getState();
    material.uniforms.uTime.value = state.clock.elapsedTime;
    material.uniforms.uGoboEnabled.value = store.sunlightGobo ? 1.0 : 0.0;

    // Tactile press-down animation from hover height (0.041) -> flush onto the white clay (0)!
    if (!settledPressDoneRef.current) {
      const elapsed = performance.now() - sticker.settledAt;
      const t = Math.min(1, elapsed / PRESS_DOWN_MS);
      // Strong Apple critically-damped ease-out: quick decisive press, silky flush finish
      const eased = 1 - Math.pow(1 - t, 3.2);
      const remainLift = INITIAL_HOVER_OFFSET * (1 - eased);

      const posAttr = decalData.geo.attributes.position;
      const normAttr = decalData.geo.attributes.normal;
      const basePos = decalData.basePos;

      if (posAttr && normAttr) {
        const pArr = posAttr.array as Float32Array;
        const nArr = normAttr.array as Float32Array;
        const pn = decalData.localNorm;
        for (let i = 0; i < pArr.length; i += 3) {
          let lx = nArr[i] * 0.15 + pn.x * 0.85;
          let ly = nArr[i + 1] * 0.15 + pn.y * 0.85;
          let lz = nArr[i + 2] * 0.15 + pn.z * 0.85;
          const len = Math.hypot(lx, ly, lz) || 1;
          pArr[i] = basePos[i] + (lx / len) * remainLift;
          pArr[i + 1] = basePos[i + 1] + (ly / len) * remainLift;
          pArr[i + 2] = basePos[i + 2] + (lz / len) * remainLift;
        }
        posAttr.needsUpdate = true;
      }

      material.uniforms.uOpacity.value = 0.96 + 0.04 * eased;
      if (t >= 1) {
        settledPressDoneRef.current = true;
      }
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
  );
}
