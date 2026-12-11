import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import { useStickerStore } from '../store/useStickerStore';
import { getSharedClayMaterial } from './clayMaterial';
import { sceneRegistry } from './sceneRegistry';
import { SnapPreviewDecal, StuckStickerDecal } from './StuckStickerDecal';

const IDLE_SPIN_SPEED = 0.24; // Calm meditative studio turntable speed (rad/s)

interface ClayModelStageProps {
  modelUrl: string;
}

/**
 * Hero 3D model stage. Loads the Blender clay cat (or any future user-uploaded GLB),
 * applies the shared procedural stoneware ClayMaterial, rotates calmly in white space,
 * smoothly pauses rotation when a sticker approaches or is selected on the model,
 * and hosts all surface-conforming DecalGeometry stickers as children.
 */
export function ClayModelStage({ modelUrl }: ClayModelStageProps) {
  const groupRef = useRef<THREE.Group>(null);
  const [modelMesh, setModelMesh] = useState<THREE.Mesh | null>(null);
  const spinSpeedRef = useRef(IDLE_SPIN_SPEED);

  const gltf = useGLTF(modelUrl);
  const placedStickers = useStickerStore((s) => s.placedStickers);
  const catalog = useStickerStore((s) => s.catalog);
  const dragSession = useStickerStore((s) => s.dragSession);

  // Extract & normalize primary geometry so ANY loaded GLB (default cat OR future upload)
  // is centered at origin with a consistent ~2.0-unit height and smooth normals.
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
      return new THREE.SphereGeometry(1, 48, 36);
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

  const clayMaterial = useMemo(() => getSharedClayMaterial(), []);

  useEffect(() => {
    sceneRegistry.modelGroup = groupRef.current;
    sceneRegistry.modelMesh = modelMesh;
    return () => {
      if (sceneRegistry.modelGroup === groupRef.current) {
        sceneRegistry.modelGroup = null;
      }
      if (sceneRegistry.modelMesh === modelMesh) {
        sceneRegistry.modelMesh = null;
      }
    };
  }, [normalizedGeometry, modelMesh]);

  // Calm idle turntable rotation that smoothly eases to zero when a sticker comes near!
  useFrame((state, delta) => {
    const group = groupRef.current;
    if (!group) return;

    const store = useStickerStore.getState();
    const drag = store.dragSession;
    const selected = store.selectedStickerId
      ? store.placedStickers.find((s) => s.id === store.selectedStickerId)
      : null;

    // Pause smoothly when dragging a sticker near/onto the model OR inspecting a stuck sticker
    let targetSpeed = IDLE_SPIN_SPEED;
    if (drag) {
      if (drag.snapPreview || drag.proximity > 0.15) {
        targetSpeed = IDLE_SPIN_SPEED * Math.max(0, 1 - drag.proximity * 1.45);
      }
    } else if (selected && selected.mode === 'stuck') {
      targetSpeed = 0;
    }

    const damping = targetSpeed < spinSpeedRef.current ? 9.5 : 3.2;
    spinSpeedRef.current = THREE.MathUtils.damp(
      spinSpeedRef.current,
      targetSpeed,
      damping,
      delta,
    );

    group.rotation.y += spinSpeedRef.current * delta;
    // Ultra-subtle serene vertical breathing float (pauses proportionally with spin)
    const breathFactor = spinSpeedRef.current / IDLE_SPIN_SPEED;
    const targetY = Math.sin(state.clock.elapsedTime * 1.1) * 0.032 * breathFactor;
    group.position.y = THREE.MathUtils.damp(group.position.y, targetY, 4, delta);
  });

  const stuckStickers = useMemo(
    () => placedStickers.filter((s) => s.mode === 'stuck' && s.stuck),
    [placedStickers],
  );

  const assetMap = useMemo(() => {
    const map = new Map(catalog.map((a) => [a.id, a]));
    return map;
  }, [catalog]);

  const previewAsset =
    dragSession?.snapPreview ? assetMap.get(dragSession.assetId) ?? null : null;

  return (
    <group ref={groupRef} position={[0, 0, 0]} rotation={[0, -0.35, 0]}>
      <mesh
        ref={setModelMesh}
        geometry={normalizedGeometry}
        material={clayMaterial}
        castShadow={false}
        receiveShadow={false}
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

      {modelMesh && dragSession?.snapPreview && previewAsset && (
        <SnapPreviewDecal
          preview={dragSession.snapPreview}
          asset={previewAsset}
          targetMesh={modelMesh}
        />
      )}
    </group>
  );
}

useGLTF.preload('/models/clay-cat.glb');
