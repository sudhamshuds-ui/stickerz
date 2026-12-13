import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { ThreeEvent, useFrame } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import { getStickerTexture } from './textureCache';
import { buildFastStickerDecal } from './fastDecal';
import { createDecalStickerMaterial } from './stickerShaders';
import type { PlacedSticker, SnapPreview, StickerAsset } from '../types/stickers';

interface StuckStickerDecalProps {
  sticker: PlacedSticker;
  asset: StickerAsset;
  targetMesh: THREE.Mesh;
}

/**
 * Clean surface-conforming matte-paper sticker projected onto the 3D cat mesh.
 * Normal-filtered DecalGeometry prevents tail streaking & back-side bleed-through.
 * Highlighting is handled by the razor-sharp Forage SVG silhouette overlay!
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

  const geometry = useMemo(() => {
    if (!stuck) return null;
    const localPos = new THREE.Vector3(...stuck.localPosition);
    const localNorm = new THREE.Vector3(...stuck.localNormal);
    const lift = 0.002 + Math.min(sticker.layerIndex, 40) * 0.00055;
    return buildFastStickerDecal(
      targetMesh,
      localPos,
      localNorm,
      asset.aspect,
      sticker.scale,
      stuck.twist,
      lift,
    );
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
      geometry?.dispose();
    };
  }, [geometry]);

  // Register live decal mesh for Forage SVG silhouette overlay
  useEffect(() => {
    const obj = meshRef.current;
    if (!obj || !geometry) return;
    sceneRegistry.stickerVisuals.set(sticker.id, {
      id: sticker.id,
      mesh: obj,
      texture,
      kind: 'stuck',
      phase: 0,
    });
    return () => {
      sceneRegistry.stickerVisuals.delete(sticker.id);
      if (sceneRegistry.hoveredStickerId === sticker.id) {
        sceneRegistry.hoveredStickerId = null;
      }
    };
  }, [sticker.id, texture, geometry]);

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

  useFrame((state) => {
    const mesh = meshRef.current;
    if (!mesh || !stuck) return;

    mesh.visible = !isActivelyMoving;
    if (isActivelyMoving) return;

    const store = useStickerStore.getState();
    material.uniforms.uTime.value = state.clock.elapsedTime;
    material.uniforms.uGoboEnabled.value = store.sunlightGobo ? 1.0 : 0.0;

    // Gentle tactile 150ms settle from preview opacity -> 1.0
    const ageMs = performance.now() - sticker.settledAt;
    const settleT = Math.min(1, ageMs / 150);
    const eased = 1 - Math.pow(1 - settleT, 3);
    material.uniforms.uOpacity.value = 0.9 + 0.1 * eased;
  });

  if (!geometry || !stuck) return null;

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
      geometry={geometry}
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

interface SnapPreviewDecalProps {
  preview: SnapPreview;
  asset: StickerAsset;
  targetMesh: THREE.Mesh;
}

/**
 * Smooth, non-jagged curved decal preview while hovering a dragged sticker over the cat.
 * Crossfades in gently (~100ms) hovering softly ~9mm above the clay surface.
 */
export function SnapPreviewDecal({
  preview,
  asset,
  targetMesh,
}: SnapPreviewDecalProps) {
  const texture = useMemo(() => getStickerTexture(asset.src), [asset.src]);
  const opacityRef = useRef(0.0);

  const material = useMemo(() => {
    const m = createDecalStickerMaterial(texture, 95);
    m.uniforms.uOpacity.value = 0.0;
    return m;
  }, [texture]);

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  const geometry = useMemo(() => {
    const localPos = new THREE.Vector3(...preview.localPosition);
    const localNorm = new THREE.Vector3(...preview.localNormal);
    return buildFastStickerDecal(
      targetMesh,
      localPos,
      localNorm,
      asset.aspect,
      preview.scale * 1.02,
      preview.twist,
      0.011,
    );
  }, [
    targetMesh,
    preview.localPosition[0],
    preview.localPosition[1],
    preview.localPosition[2],
    preview.localNormal[0],
    preview.localNormal[1],
    preview.localNormal[2],
    preview.scale,
    preview.twist,
    asset.aspect,
  ]);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  useFrame((state, delta) => {
    const store = useStickerStore.getState();
    material.uniforms.uTime.value = state.clock.elapsedTime;
    material.uniforms.uGoboEnabled.value = store.sunlightGobo ? 1.0 : 0.0;
    opacityRef.current = THREE.MathUtils.damp(opacityRef.current, 0.92, 20, delta);
    material.uniforms.uOpacity.value = opacityRef.current;
  });

  return <mesh geometry={geometry} material={material} renderOrder={450} />;
}
