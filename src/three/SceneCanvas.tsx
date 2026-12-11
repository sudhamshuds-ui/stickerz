import { Suspense, useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { useStickerStore } from '../store/useStickerStore';
import { ClayModelStage } from './ClayModelStage';
import { DockDragClothPreview, FloatingStickerMesh } from './FloatingStickerMesh';
import { DragController } from './DragController';
import { getSunlightGoboTexture } from './goboTexture';

/**
 * Subtle architectural slight-gray (#E8E8E5) studio backdrop with whisper-soft
 * dappled afternoon sunlight gobo glow floating across the studio air (zero floor shadow).
 */
function StudioBackdrop() {
  const goboMap = useMemo(() => getSunlightGoboTexture(), []);

  const material = useMemo(() => {
    return new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uGoboMap: { value: goboMap },
        uGoboEnabled: { value: 1.0 },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.9999, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uGoboMap;
        uniform float uGoboEnabled;
        uniform float uTime;

        varying vec2 vUv;

        void main() {
          // Slight architectural gallery gray (#E7E7E4 -> softly lighter center)
          vec3 baseGray = vec3(0.878, 0.878, 0.868);
          float centerLift = 1.0 - smoothstep(0.0, 0.92, length((vUv - vec2(0.5, 0.52)) * vec2(1.15, 1.0)));
          vec3 col = mix(baseGray, vec3(0.916, 0.914, 0.905), centerLift * 0.55);

          // Soft dappled afternoon sunlight gobo drifting gently across the slight-gray gallery wall
          vec2 gUv = vUv * vec2(0.92, 0.86) + vec2(0.04, 0.05);
          gUv.x += sin(uTime * 0.38) * 0.016;
          gUv.y += cos(uTime * 0.30) * 0.012;
          float gobo = texture2D(uGoboMap, gUv).r;

          float sunWash = smoothstep(0.02, 0.95, (1.0 - vUv.x) * 0.45 + vUv.y * 0.65);
          vec3 warmSun = vec3(0.980, 0.962, 0.925);
          vec3 coolAir = vec3(0.825, 0.832, 0.842);
          vec3 goboCol = mix(coolAir, warmSun, gobo);

          col = mix(col, goboCol, uGoboEnabled * (0.24 + 0.18 * sunWash));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
  }, [goboMap]);

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  useFrame((state, delta) => {
    const enabled = useStickerStore.getState().sunlightGobo ? 1.0 : 0.0;
    material.uniforms.uTime.value = state.clock.elapsedTime;
    material.uniforms.uGoboEnabled.value = THREE.MathUtils.damp(
      material.uniforms.uGoboEnabled.value,
      enabled,
      6,
      delta,
    );
  });

  return (
    <mesh frustumCulled={false} renderOrder={-100} material={material}>
      <planeGeometry args={[2, 2]} />
    </mesh>
  );
}

/**
 * Interactive 3D studio stage on a slight-gray gallery backdrop with dappled sunlight gobos,
 * zero floor/background shadows, and sticker-only selection (3D model is never selected).
 */
export function SceneCanvas() {
  const activeModel = useStickerStore((s) => s.activeModel);
  const placedStickers = useStickerStore((s) => s.placedStickers);
  const catalog = useStickerStore((s) => s.catalog);
  const dragSession = useStickerStore((s) => s.dragSession);
  const selectSticker = useStickerStore((s) => s.selectSticker);

  const floatingStickers = useMemo(
    () => placedStickers.filter((s) => s.mode === 'floating'),
    [placedStickers],
  );

  const assetMap = useMemo(() => new Map(catalog.map((a) => [a.id, a])), [catalog]);

  const isDragging = dragSession !== null && dragSession.hasMoved;

  return (
    <div className="fixed inset-0 h-full w-full bg-[#e8e8e5]">
      <Canvas
        shadows={false}
        dpr={[1, 2]}
        camera={{ position: [0, 0.32, 4.75], fov: 36, near: 0.1, far: 50 }}
        gl={{
          antialias: true,
          alpha: false,
          powerPreference: 'high-performance',
        }}
        onPointerMissed={() => {
          selectSticker(null);
        }}
      >
        <color attach="background" args={['#e8e8e5']} />

        {/* Subtle gray studio wall catching whispered sunlight gobos */}
        <StudioBackdrop />

        {/* Hero 3D ultra-smooth cat (White Clay or Aura Glass) + stuck decals */}
        <Suspense fallback={null}>
          <ClayModelStage modelUrl={activeModel.url} />
        </Suspense>

        {/* Floating cloth/paper wavy stickers in 3D space */}
        {floatingStickers.map((sticker) => {
          const asset = assetMap.get(sticker.assetId);
          if (!asset) return null;
          return (
            <FloatingStickerMesh
              key={sticker.id}
              sticker={sticker}
              asset={asset}
            />
          );
        })}

        {/* Live floating cloth preview while dragging a new sticker from the dock */}
        <DockDragClothPreview />

        {/* Collision-free 3D drag + magnetic tacky catch + DeletePill screen projector */}
        <DragController />

        {/* OrbitControls locked during sticker drag so orbiting never fights sticking */}
        <OrbitControls
          makeDefault
          enabled={!isDragging}
          enablePan={false}
          enableDamping
          dampingFactor={0.07}
          rotateSpeed={0.7}
          zoomSpeed={0.75}
          minDistance={2.85}
          maxDistance={7.6}
          minPolarAngle={0.25}
          maxPolarAngle={Math.PI - 0.25}
        />
      </Canvas>
    </div>
  );
}
