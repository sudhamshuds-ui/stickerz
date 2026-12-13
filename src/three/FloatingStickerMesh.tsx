import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { ThreeEvent, useFrame } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import { getStickerTexture } from './textureCache';
import { createClothStickerMaterial } from './stickerShaders';
import type { PlacedSticker, StickerAsset } from '../types/stickers';

interface FloatingStickerMeshProps {
  sticker: PlacedSticker;
  asset: StickerAsset;
}

/**
 * Floating cloth/paper sticker in 3D space with visible organic wave motion,
 * matte paper tooth, matte cream reverse backing, and smooth crossfade into
 * curved decal preview when dragged onto the cat.
 */
export function FloatingStickerMesh({ sticker, asset }: FloatingStickerMeshProps) {
  const meshRef = useRef<THREE.Mesh>(null);
  const [hovered, setHovered] = useState(false);

  const dragSession = useStickerStore((s) => s.dragSession);
  const startSceneDrag = useStickerStore((s) => s.startSceneDrag);
  const isBeingDragged = dragSession?.stickerId === sticker.id;

  const texture = useMemo(() => getStickerTexture(asset.src), [asset.src]);
  const material = useMemo(
    () => createClothStickerMaterial(texture, sticker.floating.phase),
    [texture, sticker.floating.phase],
  );

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  // Register live mesh + wave uniforms for Forage SVG silhouette overlay & DeletePill projection
  useEffect(() => {
    const obj = meshRef.current;
    if (!obj) return;
    sceneRegistry.stickerObjects.set(sticker.id, obj);
    sceneRegistry.stickerVisuals.set(sticker.id, {
      id: sticker.id,
      mesh: obj,
      texture,
      kind: 'floating',
      phase: sticker.floating.phase,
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
  }, [sticker.id, sticker.floating.phase, texture, material]);

  useEffect(() => {
    if (!hovered) return;
    sceneRegistry.hoveredStickerId = sticker.id;
    document.body.style.cursor = isBeingDragged ? 'grabbing' : 'pointer';
    return () => {
      if (sceneRegistry.hoveredStickerId === sticker.id) {
        sceneRegistry.hoveredStickerId = null;
      }
      if (document.body.style.cursor === 'pointer') {
        document.body.style.cursor = 'auto';
      }
    };
  }, [hovered, isBeingDragged, sticker.id]);

  const clampedAspect = Math.min(Math.max(asset.aspect, 0.55), 1.75);
  const planeW = sticker.scale * clampedAspect;
  const planeH = sticker.scale;

  const targetPos = useMemo(() => new THREE.Vector3(), []);
  const smoothVel = useMemo(() => new THREE.Vector2(), []);
  const opacityRef = useRef(1.0);

  useFrame((state, delta) => {
    const mesh = meshRef.current;
    if (!mesh) return;

    const t = state.clock.elapsedTime;
    const ph = sticker.floating.phase;
    const store = useStickerStore.getState();
    const activeDrag = store.dragSession;
    const draggingThis = activeDrag?.stickerId === sticker.id;
    const snappedDuringDrag = draggingThis && activeDrag?.snapPreview !== null;

    // Smooth crossfade out when entering curved decal preview (eliminates jagged snap pop!)
    const targetOpacity = snappedDuringDrag ? 0.0 : 1.0;
    opacityRef.current = THREE.MathUtils.damp(opacityRef.current, targetOpacity, 22, delta);
    material.uniforms.uOpacity.value = opacityRef.current;
    mesh.visible = opacityRef.current > 0.02;
    if (!mesh.visible) return;

    if (draggingThis && activeDrag) {
      targetPos.set(
        activeDrag.worldPosition[0],
        activeDrag.worldPosition[1],
        activeDrag.worldPosition[2],
      );
      mesh.position.lerp(targetPos, 1 - Math.exp(-24 * delta));
      mesh.quaternion.slerp(state.camera.quaternion, 1 - Math.exp(-14 * delta));
      mesh.rotateZ(activeDrag.twist * 0.15);

      smoothVel.lerp(sceneRegistry.pointerVelocity, 1 - Math.exp(-12 * delta));
      material.uniforms.uDragVel.value.copy(smoothVel);
      material.uniforms.uWaveStrength.value = THREE.MathUtils.damp(
        material.uniforms.uWaveStrength.value,
        1.1,
        8,
        delta,
      );
    } else {
      const [bx, by, bz] = sticker.floating.position;
      const [rx, ry, rz] = sticker.floating.rotation;

      targetPos.set(
        bx + Math.sin(t * 0.72 + ph) * 0.08,
        by + Math.cos(t * 0.95 + ph * 1.3) * 0.1,
        bz + Math.sin(t * 0.61 + ph * 0.7) * 0.06,
      );
      mesh.position.lerp(targetPos, 1 - Math.exp(-7 * delta));

      mesh.rotation.x = rx + Math.sin(t * 0.9 + ph) * 0.16;
      mesh.rotation.y = ry + Math.cos(t * 0.72 + ph * 1.1) * 0.3;
      mesh.rotation.z = rz + Math.sin(t * 0.56 + ph * 0.6) * 0.07;

      smoothVel.lerp(new THREE.Vector2(0, 0), 1 - Math.exp(-8 * delta));
      material.uniforms.uDragVel.value.copy(smoothVel);
      material.uniforms.uWaveStrength.value = THREE.MathUtils.damp(
        material.uniforms.uWaveStrength.value,
        1.0,
        6,
        delta,
      );
    }

    const ageMs = performance.now() - sticker.settledAt;
    const settleBoost = ageMs < 220 ? Math.sin((ageMs / 220) * Math.PI) * 0.045 : 0;
    const targetScale = (hovered && !draggingThis ? 1.025 : 1.0) + settleBoost;
    const nextS = THREE.MathUtils.damp(mesh.scale.x, targetScale, 14, delta);
    mesh.scale.setScalar(nextS);

    material.uniforms.uTime.value = t;
    material.uniforms.uGoboEnabled.value = store.sunlightGobo ? 1.0 : 0.0;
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
      rotation={sticker.floating.rotation}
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

/**
 * Live floating cloth/paper preview while dragging a brand-new sticker
 * straight out of the bottom dock — smoothly crossfades into the curved decal preview!
 */
export function DockDragClothPreview() {
  const dragSession = useStickerStore((s) => s.dragSession);
  const catalog = useStickerStore((s) => s.catalog);

  const asset = useMemo(
    () => (dragSession ? catalog.find((a) => a.id === dragSession.assetId) ?? null : null),
    [dragSession, catalog],
  );

  if (!dragSession || dragSession.origin !== 'dock' || !asset) {
    return null;
  }

  return <DockDragClothPreviewInner asset={asset} />;
}

function DockDragClothPreviewInner({ asset }: { asset: StickerAsset }) {
  const meshRef = useRef<THREE.Mesh>(null);
  const texture = useMemo(() => getStickerTexture(asset.src), [asset.src]);
  const material = useMemo(() => createClothStickerMaterial(texture, 1.3), [texture]);

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  const smoothPos = useMemo(() => new THREE.Vector3(0, -1.4, 2.0), []);
  const smoothVel = useMemo(() => new THREE.Vector2(), []);
  const initializedRef = useRef(false);
  const opacityRef = useRef(0.0);

  const clampedAspect = Math.min(Math.max(asset.aspect, 0.55), 1.75);
  const scale = asset.defaultScale;
  const planeW = scale * clampedAspect;
  const planeH = scale;

  useFrame((state, delta) => {
    const mesh = meshRef.current;
    const store = useStickerStore.getState();
    const drag = store.dragSession;
    if (!mesh || !drag) return;

    const snapped = drag.snapPreview !== null;
    const targetOpacity = snapped ? 0.0 : 1.0;
    opacityRef.current = THREE.MathUtils.damp(opacityRef.current, targetOpacity, 22, delta);
    material.uniforms.uOpacity.value = opacityRef.current;
    mesh.visible = opacityRef.current > 0.02;

    const target = new THREE.Vector3(...drag.worldPosition);
    if (!initializedRef.current) {
      smoothPos.copy(target);
      initializedRef.current = true;
    } else {
      smoothPos.lerp(target, 1 - Math.exp(-26 * delta));
    }

    if (!mesh.visible) return;

    mesh.position.copy(smoothPos);
    mesh.quaternion.copy(state.camera.quaternion);
    mesh.rotateZ(drag.twist * 0.45);

    smoothVel.lerp(sceneRegistry.pointerVelocity, 1 - Math.exp(-14 * delta));
    material.uniforms.uDragVel.value.copy(smoothVel);
    material.uniforms.uWaveStrength.value = 1.15;
    material.uniforms.uGoboEnabled.value = store.sunlightGobo ? 1.0 : 0.0;
    material.uniforms.uTime.value = state.clock.elapsedTime;
  });

  return (
    <mesh ref={meshRef} renderOrder={400}>
      <planeGeometry args={[planeW, planeH, 28, 28]} />
      <primitive object={material} attach="material" />
    </mesh>
  );
}
