import { Suspense, useMemo } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { useStickerStore } from '../store/useStickerStore';
import { ClayModelStage } from './ClayModelStage';
import { DockDragClothPreview, FloatingStickerMesh } from './FloatingStickerMesh';
import { DragController } from './DragController';
import { StickerOutlineCapturer } from './StickerOutlineCapturer';

/**
 * Clean, flat warm-stone (#DFDCD4) studio stage matching the Rapture reference:
 *  - Crisp uniform background with zero floor shadows or wall blotches
 *  - Bright dappled sunlight gobos projected cleanly onto the ultra-smooth white clay cat & stickers
 *  - Sticker-only Forage SVG silhouette highlighting (3D cat is never selected)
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
        camera={{ position: [0, 0.3, 4.75], fov: 36, near: 0.1, far: 50 }}
        gl={{
          antialias: true,
          alpha: false,
          powerPreference: 'high-performance',
        }}
        onPointerMissed={() => {
          selectSticker(null);
        }}
      >
        {/* Clean flat warm-stone studio background matching Image 5 reference */}
        <color attach="background" args={['#dfdcd4']} />

        {/* Ultra-smooth rounded White Clay cat + stuck surface-conforming stickers */}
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

        {/* Smooth floating cloth preview while dragging a new sticker from the dock */}
        <DockDragClothPreview />

        {/* Calm collision-free 3D drag + direct-hit snap + DeletePill screen projector */}
        <DragController />

        {/* Offscreen silhouette capturer feeding the Forage-exact SVG dashed highlight overlay */}
        <StickerOutlineCapturer />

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
