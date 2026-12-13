import { Suspense, useMemo } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { useStickerStore } from '../store/useStickerStore';
import { ClayModelStage } from './ClayModelStage';
import { FloatingStickerMesh } from './FloatingStickerMesh';
import { DragStickerRig } from './DragStickerRig';
import { StickerOutlineCapturer } from './StickerOutlineCapturer';
import { sceneRegistry } from './sceneRegistry';

/**
 * Clean flat warm-stone (#DFDCD4) studio stage with zoomed-out airy default framing,
 * imperative zero-jitter sticker sticking rig, and camera-facing floating stickers.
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
    <div className="fixed inset-0 h-full w-full bg-[#dfdcd4]">
      <Canvas
        shadows={false}
        dpr={[1, 2]}
        camera={{ position: [0, 0.24, 6.85], fov: 36, near: 0.1, far: 50 }}
        gl={{
          antialias: true,
          alpha: false,
          powerPreference: 'high-performance',
        }}
        onPointerMissed={() => {
          selectSticker(null);
        }}
      >
        <color attach="background" args={['#dfdcd4']} />

        {/* Ultra-smooth rounded White Clay cat + stuck surface-conforming decals */}
        <Suspense fallback={null}>
          <ClayModelStage modelUrl={activeModel.url} />
        </Suspense>

        {/* Camera-facing floating cloth/paper wavy stickers with unique wave seeds */}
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

        {/* 100% Imperative 60fps Drag & Stick Rig (hovering decal + soft contact shadow) */}
        <DragStickerRig />

        {/* Zero-jitter sub-pixel vector contour projector for Forage SVG highlight */}
        <StickerOutlineCapturer />

        {/* OrbitControls locked during sticker drag; optically centers cat above bottom dock */}
        <OrbitControls
          makeDefault
          target={[0, -0.14, 0]}
          enabled={!isDragging}
          enablePan={false}
          enableDamping
          dampingFactor={0.07}
          rotateSpeed={0.7}
          zoomSpeed={0.75}
          minDistance={2.8}
          maxDistance={10.5}
          minPolarAngle={0.25}
          maxPolarAngle={Math.PI - 0.25}
          onStart={() => {
            sceneRegistry.isOrbiting = true;
            sceneRegistry.markInteraction();
          }}
          onEnd={() => {
            sceneRegistry.isOrbiting = false;
            sceneRegistry.markInteraction();
          }}
        />
      </Canvas>
    </div>
  );
}
