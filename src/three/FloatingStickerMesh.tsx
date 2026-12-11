import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { ThreeEvent, useFrame } from '@react-three/fiber';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from './sceneRegistry';
import { getStickerTexture } from './textureCache';
import {
  createClothStickerMaterial,
  STICKER_PAD_SCALE,
  STICKER_UV_PAD,
} from './stickerShaders';
import type { PlacedSticker, StickerAsset } from '../types/stickers';

interface FloatingStickerMeshProps {
  sticker: PlacedSticker;
  asset: StickerAsset;
}

/**
 * Floating cloth/paper sticker in 3D space with visible organic wave motion,
 * matte paper tooth (zero glossy glare), matte cream peel-off reverse backing,
 * and Forage-style crisp white-over-ink dashed highlight + pulsing veil on select.
 */
export function FloatingStickerMesh({ sticker, asset }: FloatingStickerMeshProps) {
  const meshRef = useRef<THREE.Mesh>(null);
  const [hovered, setHovered] = useState(false);

  const selectedStickerId = useStickerStore((s) => s.selectedStickerId);
  const dragSession = useStickerStore((s) => s.dragSession);
  const startSceneDrag = useStickerStore((s) => s.startSceneDrag);

  const isSelected = selectedStickerId === sticker.id;
  const isBeingDragged = dragSession?.stickerId === sticker.id;
  const isSnappedDuringDrag = isBeingDragged && dragSession?.snapPreview !== null;

  const texture = useMemo(() => getStickerTexture(asset.src), [asset.src]);

  const material = useMemo(
    () => createClothStickerMaterial(texture, asset.aspect, sticker.floating.phase),
    [texture, asset.aspect, sticker.floating.phase],
  );

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  useEffect(() => {
    const obj = meshRef.current;
    if (!obj) return;
    sceneRegistry.stickerObjects.set(sticker.id, obj);
    return () => {
      sceneRegistry.stickerObjects.delete(sticker.id);
    };
  }, [sticker.id]);

  useEffect(() => {
    if (!hovered) return;
    document.body.style.cursor = isBeingDragged ? 'grabbing' : 'pointer';
    return () => {
      if (document.body.style.cursor === 'pointer') {
        document.body.style.cursor = 'auto';
      }
    };
  }, [hovered, isBeingDragged]);

  const reducedMotionRef = useRef(
    typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  );

  const clampedAspect = Math.min(Math.max(asset.aspect, 0.55), 1.75);
  const planeW = sticker.scale * clampedAspect * STICKER_PAD_SCALE;
  const planeH = sticker.scale * STICKER_PAD_SCALE;

  const targetPos = useMemo(() => new THREE.Vector3(), []);
  const smoothVel = useMemo(() => new THREE.Vector2(), []);

  useFrame((state, delta) => {
    const mesh = meshRef.current;
    if (!mesh) return;

    const t = state.clock.elapsedTime;
    const ph = sticker.floating.phase;
    const store = useStickerStore.getState();
    const activeDrag = store.dragSession;
    const draggingThis = activeDrag?.stickerId === sticker.id;

    // Smooth handoff into live tacky partial-stick decal when catching onto the cat
    const shouldHide = draggingThis && activeDrag?.snapPreview !== null;
    mesh.visible = !shouldHide;
    if (shouldHide) return;

    if (draggingThis && activeDrag) {
      targetPos.set(
        activeDrag.worldPosition[0],
        activeDrag.worldPosition[1],
        activeDrag.worldPosition[2],
      );
      mesh.position.lerp(targetPos, 1 - Math.exp(-26 * delta));
      mesh.quaternion.slerp(state.camera.quaternion, 1 - Math.exp(-14 * delta));
      mesh.rotateZ(activeDrag.twist * 0.15);

      smoothVel.lerp(sceneRegistry.pointerVelocity, 1 - Math.exp(-12 * delta));
      material.uniforms.uDragVel.value.copy(smoothVel);
      material.uniforms.uWaveStrength.value = THREE.MathUtils.damp(
        material.uniforms.uWaveStrength.value,
        1.15,
        8,
        delta,
      );
    } else {
      const [bx, by, bz] = sticker.floating.position;
      const [rx, ry, rz] = sticker.floating.rotation;

      targetPos.set(
        bx + Math.sin(t * 0.72 + ph) * 0.085,
        by + Math.cos(t * 0.95 + ph * 1.3) * 0.105,
        bz + Math.sin(t * 0.61 + ph * 0.7) * 0.065,
      );
      mesh.position.lerp(targetPos, 1 - Math.exp(-7 * delta));

      mesh.rotation.x = rx + Math.sin(t * 0.9 + ph) * 0.17;
      mesh.rotation.y = ry + Math.cos(t * 0.72 + ph * 1.1) * 0.32;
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
    const settleBoost = ageMs < 240 ? Math.sin((ageMs / 240) * Math.PI) * 0.05 : 0;
    const targetScale = (hovered && !draggingThis ? 1.03 : 1.0) + settleBoost;
    const nextS = THREE.MathUtils.damp(mesh.scale.x, targetScale, 14, delta);
    mesh.scale.setScalar(nextS);

    material.uniforms.uTime.value = t;
    material.uniforms.uGoboEnabled.value = store.sunlightGobo ? 1.0 : 0.0;
    material.uniforms.uReducedMotion.value = reducedMotionRef.current ? 1.0 : 0.0;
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
  });

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
    if (e.uv) {
      const m = STICKER_UV_PAD * 0.75;
      if (e.uv.x < m || e.uv.x > 1 - m || e.uv.y < m || e.uv.y > 1 - m) {
        return;
      }
    }
    e.stopPropagation();
    const pos = meshRef.current?.position;
    startSceneDrag(
      sticker.id,
      e.nativeEvent.clientX,
      e.nativeEvent.clientY,
      pos ? [pos.x, pos.y, pos.z] : sticker.floating.position,
    );
  };

  if (isSnappedDuringDrag) {
    return (
      <mesh
        ref={meshRef}
        visible={false}
        position={sticker.floating.position}
        renderOrder={10 + sticker.layerIndex}
      >
        <planeGeometry args={[planeW, planeH, 28, 28]} />
        <primitive object={material} attach="material" />
      </mesh>
    );
  }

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
        if (e.uv) {
          const m = STICKER_UV_PAD * 0.75;
          if (e.uv.x < m || e.uv.x > 1 - m || e.uv.y < m || e.uv.y > 1 - m) return;
        }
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
 * straight out of the bottom dock (before it enters the magnetic tacky catch zone).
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
  const material = useMemo(
    () => createClothStickerMaterial(texture, asset.aspect, 1.3),
    [texture, asset.aspect],
  );

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  const smoothPos = useMemo(() => new THREE.Vector3(0, -1.4, 2.0), []);
  const smoothVel = useMemo(() => new THREE.Vector2(), []);
  const initializedRef = useRef(false);

  const clampedAspect = Math.min(Math.max(asset.aspect, 0.55), 1.75);
  const scale = asset.defaultScale;
  const planeW = scale * clampedAspect * STICKER_PAD_SCALE;
  const planeH = scale * STICKER_PAD_SCALE;

  useFrame((state, delta) => {
    const mesh = meshRef.current;
    const store = useStickerStore.getState();
    const drag = store.dragSession;
    if (!mesh || !drag) return;

    const snapped = drag.snapPreview !== null;
    mesh.visible = !snapped;
    if (snapped) return;

    const target = new THREE.Vector3(...drag.worldPosition);
    if (!initializedRef.current) {
      smoothPos.copy(target);
      initializedRef.current = true;
    } else {
      smoothPos.lerp(target, 1 - Math.exp(-28 * delta));
    }

    mesh.position.copy(smoothPos);
    mesh.quaternion.copy(state.camera.quaternion);
    mesh.rotateZ(drag.twist * 0.45);

    smoothVel.lerp(sceneRegistry.pointerVelocity, 1 - Math.exp(-14 * delta));
    material.uniforms.uDragVel.value.copy(smoothVel);
    material.uniforms.uWaveStrength.value = 1.2;
    material.uniforms.uHover.value = 0.7;
    material.uniforms.uSelected.value = 0.0;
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
