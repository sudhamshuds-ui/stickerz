import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import { useStickerStore } from '../store/useStickerStore';
import { createWhiteClayMaterial } from './catMaterials';
import { sceneRegistry } from './sceneRegistry';
import { warmMeshBVH } from './fastDecal';
import { StuckStickerDecal } from './StuckStickerDecal';

const IDLE_SPIN_SPEED = 0.075; // Serene, slow gallery turntable drift (~84s per revolution)
const INTERACTION_PAUSE_GRACE_MS = 5500; // Stays calm & steady while decorating, browsing dock, or orbiting

interface ClayModelStageProps {
  modelUrl: string;
}

/**
 * Hero 3D ultra-smooth rounded White Clay cat stage with dappled sunlight gobos.
 * - Ultra-slow serene rotation when idle
 * - Pauses immediately whenever the user interacts with the cat (orbiting),
 *   picks up / drags / places a sticker, or selects a sticker
 * - Hosts all stuck surface-conforming decals; the cat itself is never selectable
 */
export function ClayModelStage({ modelUrl }: ClayModelStageProps) {
  const groupRef = useRef<THREE.Group>(null);
  const [modelMesh, setModelMesh] = useState<THREE.Mesh | null>(null);
  const spinSpeedRef = useRef(IDLE_SPIN_SPEED);

  const gltf = useGLTF(modelUrl);
  const placedStickers = useStickerStore((s) => s.placedStickers);
  const catalog = useStickerStore((s) => s.catalog);
  const selectSticker = useStickerStore((s) => s.selectSticker);

  const normalizedGeometry = useMemo(() => {
    let sourceGeo: THREE.BufferGeometry | null = null;
    gltf.scene.traverse((child) => {
      if (!sourceGeo && (child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        sourceGeo = mesh.geometry.clone();
        mesh.updateWorldMatrix(true, false);
        sourceGeo.applyMatrix4(mesh.matrixWorld);
      }
    });

    if (!sourceGeo) {
      return new THREE.SphereGeometry(1, 64, 48);
    }

    const geo: THREE.BufferGeometry = sourceGeo;
    geo.computeBoundingBox();
    const box = geo.boundingBox!;
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);

    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const targetScale = 2.25 / maxDim;

    geo.translate(-center.x, -center.y, -center.z);
    geo.scale(targetScale, targetScale, targetScale);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    if (geo.boundingSphere) {
      sceneRegistry.modelBoundingRadius = geo.boundingSphere.radius;
    }

    return geo;
  }, [gltf.scene]);

  useEffect(() => {
    return () => {
      normalizedGeometry.dispose();
    };
  }, [normalizedGeometry]);

  const whiteClayMaterial = useMemo(() => createWhiteClayMaterial(), []);

  useEffect(() => {
    return () => {
      whiteClayMaterial.dispose();
    };
  }, [whiteClayMaterial]);

  useEffect(() => {
    sceneRegistry.modelGroup = groupRef.current;
    sceneRegistry.modelMesh = modelMesh;
    if (modelMesh) {
      // Pre-build local AABB BVH once on load so first sticker drag has 0ms latency
      warmMeshBVH(modelMesh);
    }
    return () => {
      if (sceneRegistry.modelGroup === groupRef.current) {
        sceneRegistry.modelGroup = null;
      }
      if (sceneRegistry.modelMesh === modelMesh) {
        sceneRegistry.modelMesh = null;
      }
    };
  }, [normalizedGeometry, modelMesh]);

  useFrame((state, delta) => {
    const group = groupRef.current;
    if (!group) return;

    const store = useStickerStore.getState();
    const t = state.clock.elapsedTime;
    const now = performance.now();

    whiteClayMaterial.uniforms.uTime.value = t;
    whiteClayMaterial.uniforms.uGoboEnabled.value = store.sunlightGobo ? 1.0 : 0.0;

    // Pause rotation immediately on ANY user interaction (orbiting cat, dragging/placing, or selection)
    const recentlyInteracted =
      sceneRegistry.lastInteractionAt > 0 &&
      now - sceneRegistry.lastInteractionAt < INTERACTION_PAUSE_GRACE_MS;

    const shouldPause =
      sceneRegistry.prefersReducedMotion ||
      sceneRegistry.isOrbiting ||
      sceneRegistry.hoveredStickerId !== null ||
      store.dragSession !== null ||
      store.selectedStickerId !== null ||
      recentlyInteracted;

    const targetSpeed = shouldPause ? 0 : IDLE_SPIN_SPEED;
    const damping = shouldPause ? 10.0 : 2.0;

    spinSpeedRef.current = THREE.MathUtils.damp(
      spinSpeedRef.current,
      targetSpeed,
      damping,
      delta,
    );

    group.rotation.y += spinSpeedRef.current * delta;
    const breathFactor = spinSpeedRef.current / IDLE_SPIN_SPEED;
    const targetY = Math.sin(t * 0.9) * 0.02 * breathFactor;
    group.position.y = THREE.MathUtils.damp(group.position.y, targetY, 4, delta);
  });

  const stuckStickers = useMemo(
    () => placedStickers.filter((s) => s.mode === 'stuck' && s.stuck),
    [placedStickers],
  );

  const assetMap = useMemo(() => new Map(catalog.map((a) => [a.id, a])), [catalog]);

  return (
    <group ref={groupRef} position={[0, 0.08, 0]} rotation={[0, -0.35, 0]}>
      <mesh
        ref={setModelMesh}
        geometry={normalizedGeometry}
        material={whiteClayMaterial}
        castShadow={false}
        receiveShadow={false}
        onClick={(e) => {
          if (e.delta > 5) return;
          e.stopPropagation();
          selectSticker(null);
        }}
      />

      {modelMesh &&
        stuckStickers.map((sticker) => {
          const asset = assetMap.get(sticker.assetId);
          if (!asset) return null;
          return (
            <StuckStickerDecal
              key={sticker.id}
              sticker={sticker}
              asset={asset}
              targetMesh={modelMesh}
            />
          );
        })}
    </group>
  );
}

useGLTF.preload('/models/clay-cat.glb');
