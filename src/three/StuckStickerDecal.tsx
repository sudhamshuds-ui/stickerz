import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { ThreeEvent, useFrame } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { getStickerTexture } from './textureCache';
import { buildFastStickerDecal } from './fastDecal';
import { createDecalStickerMaterial, STICKER_UV_PAD } from './stickerShaders';
import type { PlacedSticker, SnapPreview, StickerAsset } from '../types/stickers';

interface StuckStickerDecalProps {
  sticker: PlacedSticker;
  asset: StickerAsset;
  targetMesh: THREE.Mesh;
}

/**
 * Surface-conforming vinyl sticker projected onto the 3D model mesh via
 * spatial-filtered DecalGeometry. Layers cleanly atop previous stickers via
 * progressive renderOrder + polygonOffset, and supports click-select & peel-off drag.
 */
export function StuckStickerDecal({
  sticker,
  asset,
  targetMesh,
}: StuckStickerDecalProps) {
  const meshRef = useRef<THREE.Mesh>(null);
  const [hovered, setHovered] = useState(false);

  const selectedStickerId = useStickerStore((s) => s.selectedStickerId);
  const dragSession = useStickerStore((s) => s.dragSession);
  const startSceneDrag = useStickerStore((s) => s.startSceneDrag);

  const isSelected = selectedStickerId === sticker.id;
  const isActivelyMoving =
    dragSession?.stickerId === sticker.id && dragSession.hasMoved;

  const texture = useMemo(() => getStickerTexture(asset.src), [asset.src]);

  const material = useMemo(
    () => createDecalStickerMaterial(texture, asset.aspect, sticker.layerIndex),
    [texture, asset.aspect, sticker.layerIndex],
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
    // Tiny progressive radial lift per layer prevents z-fighting on overlapping stickers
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

  useEffect(() => {
    if (!hovered) return;
    document.body.style.cursor = 'grab';
    return () => {
      if (document.body.style.cursor === 'grab') {
        document.body.style.cursor = 'auto';
      }
    };
  }, [hovered]);

  useFrame((state, delta) => {
    const mesh = meshRef.current;
    if (!mesh) return;

    // Hide the committed decal while it is being dragged to a new position or peeled off
    mesh.visible = !isActivelyMoving;
    if (isActivelyMoving) return;

    material.uniforms.uTime.value = state.clock.elapsedTime;
    material.uniforms.uSelected.value = THREE.MathUtils.damp(
      material.uniforms.uSelected.value,
      isSelected ? 1 : 0,
      12,
      delta,
    );
    material.uniforms.uHover.value = THREE.MathUtils.damp(
      material.uniforms.uHover.value,
      hovered ? 1 : 0,
      14,
      delta,
    );

    // Quick tactile slap-on opacity/settle ramp (150ms ease-out)
    const ageMs = performance.now() - sticker.settledAt;
    const settleT = Math.min(1, ageMs / 150);
    const eased = 1 - Math.pow(1 - settleT, 3);
    material.uniforms.uOpacity.value = 0.86 + 0.14 * eased;
  });

  if (!geometry || !stuck) return null;

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
    // Only grab if click is inside the actual die-cut sticker region (not transparent glow pad)
    if (e.uv) {
      const m = STICKER_UV_PAD * 0.72;
      if (e.uv.x < m || e.uv.x > 1 - m || e.uv.y < m || e.uv.y > 1 - m) {
        return;
      }
    }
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
        if (e.uv) {
          const m = STICKER_UV_PAD * 0.72;
          if (e.uv.x < m || e.uv.x > 1 - m || e.uv.y < m || e.uv.y > 1 - m) return;
        }
        e.stopPropagation();
        setHovered(true);
      }}
      onPointerOut={() => setHovered(false)}
      onPointerDown={handlePointerDown}
    />
  );
}

interface SnapPreviewDecalProps {
  preview: SnapPreview;
  asset: StickerAsset;
  targetMesh: THREE.Mesh;
}

/**
 * Live curved surface-conformed preview while dragging a sticker over the 3D model.
 * Floats ~14mm off the clay surface so the slap-on release feels visibly physical!
 */
export function SnapPreviewDecal({
  preview,
  asset,
  targetMesh,
}: SnapPreviewDecalProps) {
  const texture = useMemo(() => getStickerTexture(asset.src), [asset.src]);
  const material = useMemo(() => {
    const m = createDecalStickerMaterial(texture, asset.aspect, 95);
    m.uniforms.uIsPreview.value = 1.0;
    m.uniforms.uSelected.value = 1.0;
    return m;
  }, [texture, asset.aspect]);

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
      preview.scale * 1.03,
      preview.twist,
      0.022,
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

  useFrame((state) => {
    material.uniforms.uTime.value = state.clock.elapsedTime;
  });

  return <mesh geometry={geometry} material={material} renderOrder={450} />;
}
