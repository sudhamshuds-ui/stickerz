import { Suspense, useMemo } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { useStickerStore } from '../store/useStickerStore';
import { ClayModelStage } from './ClayModelStage';
import { DockDragClothPreview, FloatingStickerMesh } from './FloatingStickerMesh';
import { DragController } from './DragController';
import { SelectionOutlinePass } from './SelectionOutlinePass';

/**
 * Pure white (#FFFFFF) interactive 3D studio stage with ZERO floor or background shadows.
 * Soft sculptural studio lighting showcases the stoneware clay model and crisp vinyl stickers.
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

  const assetMap = useMemo(
    () => new Map(catalog.map((a) => [a.id, a])),
    [catalog],
  );

  const isDragging = dragSession !== null && dragSession.hasMoved;

  return (
    <div className="fixed inset-0 h-full w-full bg-white">
      <Canvas
        shadows={false}
        dpr={[1, 2]}
        camera={{ position: [0, 0.35, 4.75], fov: 36, near: 0.1, far: 50 }}
        gl={{
          antialias: true,
          alpha: false,
          powerPreference: 'high-performance',
        }}
        onPointerMissed={() => {
          selectSticker(null);
        }}
      >
        {/* Pure crisp white studio backdrop — zero floor, zero cast shadows */}
        <color attach="background" args={['#ffffff']} />

        {/* Soft sculptural three-point + hemisphere studio lighting */}
        <hemisphereLight args={['#ffffff', '#e4dfd8', 1.15]} />
        <directionalLight
          position={[-3.4, 4.4, 4.2]}
          intensity={1.45}
          color="#fffcf7"
          castShadow={false}
        />
        <directionalLight
          position={[4.4, 1.4, 2.8]}
          intensity={0.58}
          color="#f2f6ff"
          castShadow={false}
        />
        <directionalLight
          position={[0.6, 3.2, -4.6]}
          intensity={0.68}
          color="#ffffff"
          castShadow={false}
        />

        {/* Hero 3D clay model + stuck surface-conforming stickers */}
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

        {/* Live floating cloth preview when dragging a new sticker straight out of the dock */}
        <DockDragClothPreview />

        {/* Unified 3D drag + magnetic snap + 60fps DeletePill screen projector */}
        <DragController />

        {/* Outline-only fading glow + marching dotted contour for the 3D model */}
        <SelectionOutlinePass />

        {/* OrbitControls automatically locked while dragging a sticker so gestures never fight */}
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
