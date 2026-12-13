import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { ThreeEvent, useFrame } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import { getStickerTexture } from './textureCache';
import { createClothStickerMaterial } from './stickerShaders';
import { getStickerUvContour } from './stickerContours';
import type { PlacedSticker, StickerAsset } from '../types/stickers';

interface FloatingStickerMeshProps {
  sticker: PlacedSticker;
  asset: StickerAsset;
}

/**
 * Floating cloth/paper sticker in 3D space:
 *  - ALWAYS faces the camera (billboarded + subtle local sway -> never flips to white back!)
 *  - Unique per-sticker randomized cloth wave seed (phase, frequency, speed, direction)
 *  - Pre-warms exact vector UV contour for zero-jitter Forage SVG highlighting
 */
export function FloatingStickerMesh({ sticker, asset }: FloatingStickerMeshProps) {
  const meshRef = useRef<THREE.Mesh>(null);
  const [hovered, setHovered] = useState(false);

  const dragSession = useStickerStore((s) => s.dragSession);
  const startSceneDrag = useStickerStore((s) => s.startSceneDrag);
  const isActivelyMoving =
    dragSession?.stickerId === sticker.id && dragSession.hasMoved;

  const texture = useMemo(() => getStickerTexture(asset.src), [asset.src]);
  const material = useMemo(
    () => createClothStickerMaterial(texture, sticker.floating.waveSeed),
    [texture, sticker.floating.waveSeed],
  );

  useEffect(() => {
    void getStickerUvContour(asset.src);
  }, [asset.src]);

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  const clampedAspect = Math.min(Math.max(asset.aspect, 0.5), 2.4);
  const planeW = sticker.scale * clampedAspect;
  const planeH = sticker.scale;

  // Register live camera-facing floating mesh + unique wave seed for zero-jitter SVG outline
  useEffect(() => {
    const obj = meshRef.current;
    if (!obj) return;
    sceneRegistry.stickerObjects.set(sticker.id, obj);
    sceneRegistry.stickerVisuals.set(sticker.id, {
      id: sticker.id,
      src: asset.src,
      mesh: obj,
      kind: 'floating',
      planeW,
      planeH,
      waveSeed: sticker.floating.waveSeed,
      getWaveUniforms: () => ({
        waveStrength: material.uniforms.uWaveStrength.value as number,
        dragVel: material.uniforms.uDragVel.value as THREE.Vector2,
      }),
    });
    return () => {
      sceneRegistry.stickerObjects.delete(sticker.id);
      sceneRegistry.stickerVisuals.delete(sticker.id);
      if (sceneRegistry.hoveredStickerId === sticker.id) {
        sceneRegistry.hoveredStickerId = null;
      }
    };
  }, [sticker.id, asset.src, planeW, planeH, sticker.floating.waveSeed, material]);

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

  const targetPos = useMemo(() => new THREE.Vector3(), []);

  useFrame((state, delta) => {
    const mesh = meshRef.current;
    if (!mesh) return;

    // Hide cleanly while DragStickerRig imperatively carries this sticker
    mesh.visible = !isActivelyMoving;
    if (isActivelyMoving) return;

    const t = state.clock.elapsedTime;
    const reduced = sceneRegistry.prefersReducedMotion;
    const [ph, freqMult, speedMult] = sticker.floating.waveSeed;
    const [bx, by, bz] = sticker.floating.position;

    // Unique gentle weightless drift per sticker seed (stills calmly under prefers-reduced-motion)
    if (reduced) {
      targetPos.set(bx, by, bz);
    } else {
      targetPos.set(
        bx + Math.sin(t * 0.65 * speedMult + ph) * 0.085,
        by + Math.cos(t * 0.85 * speedMult + ph * 1.3) * 0.105,
        bz + Math.sin(t * 0.55 * freqMult + ph * 0.7) * 0.06,
      );
    }
    mesh.position.lerp(targetPos, 1 - Math.exp(-7 * delta));

    // ALWAYS face camera (never flips to back!) + delicate organic paper sway in camera space
    mesh.quaternion.copy(state.camera.quaternion);
    if (!reduced) {
      mesh.rotateX(Math.sin(t * 0.8 * speedMult + ph) * 0.11);
      mesh.rotateY(Math.cos(t * 0.65 * speedMult + ph * 1.15) * 0.14);
      mesh.rotateZ(sticker.floating.twist + Math.sin(t * 0.5 * speedMult + ph * 0.6) * 0.05);
    } else {
      mesh.rotateZ(sticker.floating.twist);
    }

    const ageMs = performance.now() - sticker.settledAt;
    const settleBoost = !reduced && ageMs < 200 ? Math.sin((ageMs / 200) * Math.PI) * 0.04 : 0;
    const targetScale = (hovered ? 1.03 : 1.0) + settleBoost;
    const nextS = THREE.MathUtils.damp(mesh.scale.x, targetScale, 14, delta);
    mesh.scale.setScalar(nextS);

    material.uniforms.uTime.value = reduced ? 0 : t;
    material.uniforms.uGoboEnabled.value = useStickerStore.getState().sunlightGobo ? 1.0 : 0.0;
    material.uniforms.uWaveStrength.value = reduced ? 0.08 : 1.0;
  });

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    const pos = meshRef.current?.position;
    startSceneDrag(
      sticker.id,
      e.nativeEvent.clientX,
      e.nativeEvent.clientY,
      pos ? [pos.x, pos.y, pos.z] : sticker.floating.position,
    );
  };

  return (
    <mesh
      ref={meshRef}
      position={sticker.floating.position}
      renderOrder={10 + sticker.layerIndex}
      onPointerOver={(e) => {
        e.stopPropagation();
        setHovered(true);
      }}
      onPointerOut={() => setHovered(false)}
      onPointerDown={handlePointerDown}
      onClick={(e) => {
        e.stopPropagation();
      }}
    >
      <planeGeometry args={[planeW, planeH, 28, 28]} />
      <primitive object={material} attach="material" />
    </mesh>
  );
}
