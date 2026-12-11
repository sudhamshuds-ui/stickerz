import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { ThreeEvent, useFrame } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { getStickerTexture } from './textureCache';
import { buildFastStickerDecal } from './fastDecal';
import { createDecalStickerMaterial, STICKER_UV_PAD } from './stickerShaders';
import type { PlacedSticker, SnapPreview, StickerAsset } from '../types/stickers';

const LAY_DOWN_DURATION_MS = 440;

/**
 * Surface-conforming matte-paper sticker projected onto the 3D model mesh.
 * When released from tacky contact, gradually rolls and lays down flush across
 * the curved surface (`uStickProgress: initial -> 1.0`) like pressing vinyl by hand!
 */
interface StuckStickerDecalProps {
  sticker: PlacedSticker;
  asset: StickerAsset;
  targetMesh: THREE.Mesh;
}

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

  const material = useMemo(() => {
    const m = createDecalStickerMaterial(texture, asset.aspect, sticker.layerIndex);
    const initialP = sticker.stuck?.initialStickProgress ?? 0.36;
    const pDir = sticker.stuck?.peelDir ?? [0.72, 0.69];
    m.uniforms.uStickProgress.value = initialP;
    m.uniforms.uPeelDir.value.set(pDir[0], pDir[1]);
    m.uniforms.uPeelLift.value = 0.27;
    return m;
  }, [texture, asset.aspect, sticker.layerIndex]);

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  const stuck = sticker.stuck;

  // Update peel direction & initial stick start if sticker was repositioned
  useEffect(() => {
    if (!stuck) return;
    material.uniforms.uPeelDir.value.set(stuck.peelDir[0], stuck.peelDir[1]);
    material.uniforms.uStickProgress.value = stuck.initialStickProgress;
  }, [stuck?.peelDir[0], stuck?.peelDir[1], stuck?.initialStickProgress, sticker.settledAt, material]);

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

  useEffect(() => {
    if (!hovered) return;
    document.body.style.cursor = 'pointer';
    return () => {
      if (document.body.style.cursor === 'pointer') {
        document.body.style.cursor = 'auto';
      }
    };
  }, [hovered]);

  const reducedMotionRef = useRef(
    typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  );

  useFrame((state, delta) => {
    const mesh = meshRef.current;
    if (!mesh || !stuck) return;

    mesh.visible = !isActivelyMoving;
    if (isActivelyMoving) return;

    const store = useStickerStore.getState();
    material.uniforms.uTime.value = state.clock.elapsedTime;
    material.uniforms.uGoboEnabled.value = store.sunlightGobo ? 1.0 : 0.0;
    material.uniforms.uReducedMotion.value = reducedMotionRef.current ? 1.0 : 0.0;

    // Forage-style crisp hover & selected transitions
    material.uniforms.uSelected.value = THREE.MathUtils.damp(
      material.uniforms.uSelected.value,
      isSelected ? 1 : 0,
      14,
      delta,
    );
    material.uniforms.uHover.value = THREE.MathUtils.damp(
      material.uniforms.uHover.value,
      hovered ? 1 : 0,
      16,
      delta,
    );

    // Gradual tactile lay-down wave after release:
    // Smoothly rolls from the live tacky partial-stick progress -> 1.0 flush against the curved cat!
    if (reducedMotionRef.current) {
      material.uniforms.uStickProgress.value = 1.0;
    } else {
      const elapsed = performance.now() - sticker.settledAt;
      const t = Math.min(1, elapsed / LAY_DOWN_DURATION_MS);
      // Strong Apple-style critically-damped ease-out (fast initial tack, silky gentle final lay-down)
      const eased = 1 - Math.pow(1 - t, 3.4);
      const startP = stuck.initialStickProgress;
      material.uniforms.uStickProgress.value = startP + (1.0 - startP) * eased;
    }
  });

  if (!geometry || !stuck) return null;

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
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
      onClick={(e) => {
        if (e.uv) {
          const m = STICKER_UV_PAD * 0.72;
          if (e.uv.x < m || e.uv.x > 1 - m || e.uv.y < m || e.uv.y > 1 - m) return;
        }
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
 * Live tacky partial-stick preview while dragging near or over the 3D cat:
 * One edge/half catches onto the curved surface while the trailing flap curls
 * outward & flutters toward the pointer — zero mesh clipping!
 */
export function SnapPreviewDecal({
  preview,
  asset,
  targetMesh,
}: SnapPreviewDecalProps) {
  const texture = useMemo(() => getStickerTexture(asset.src), [asset.src]);
  const smoothProgressRef = useRef(0.16);

  const material = useMemo(() => {
    const m = createDecalStickerMaterial(texture, asset.aspect, 95);
    m.uniforms.uIsPreview.value = 1.0;
    m.uniforms.uSelected.value = 0.0;
    m.uniforms.uHover.value = 0.7;
    m.uniforms.uPeelLift.value = 0.30;
    m.uniforms.uStickProgress.value = 0.22;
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
      preview.scale,
      preview.twist,
      0.004,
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
      geometry?.dispose();
    };
  }, [geometry]);

  useFrame((state, delta) => {
    const store = useStickerStore.getState();
    material.uniforms.uTime.value = state.clock.elapsedTime;
    material.uniforms.uGoboEnabled.value = store.sunlightGobo ? 1.0 : 0.0;

    // Smoothly track tacky adhesion progress & peel direction as the user glides across the cat!
    smoothProgressRef.current = THREE.MathUtils.damp(
      smoothProgressRef.current,
      preview.tackyProgress,
      11,
      delta,
    );
    material.uniforms.uStickProgress.value = smoothProgressRef.current;

    const curDir = material.uniforms.uPeelDir.value as THREE.Vector2;
    curDir.x = THREE.MathUtils.damp(curDir.x, preview.peelDir[0], 10, delta);
    curDir.y = THREE.MathUtils.damp(curDir.y, preview.peelDir[1], 10, delta);
  });

  return <mesh geometry={geometry} material={material} renderOrder={450} />;
}
