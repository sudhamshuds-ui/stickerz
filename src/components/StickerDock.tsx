import { useEffect, useRef, useState } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import { Shuffle } from 'lucide-react';
import clsx from 'clsx';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from '../three/sceneRegistry';
import type { StickerAsset } from '../types/stickers';

interface PendingPress {
  asset: StickerAsset;
  startX: number;
  startY: number;
  promotedToDrag: boolean;
}

/**
 * Apple-translucent bottom sticker dock:
 *  - Smooth horizontal scroll (with wheel-to-horizontal support + fade edge masks)
 *  - Zero main-thread layout thrashing during WebGL rendering (pure GPU CSS transitions)
 *  - Hover lifts strictly gated to fine pointer devices (no sticky touch hovers)
 *  - Base UI tooltips with instant subsequent switching (`closeDelay={0}`)
 *  - Seamless pointer-down drag right out of the dock into 3D space
 */
export function StickerDock() {
  const catalog = useStickerStore((s) => s.catalog);
  const shuffleCatalog = useStickerStore((s) => s.shuffleCatalog);
  const startDockDrag = useStickerStore((s) => s.startDockDrag);
  const spawnFloatingFromDock = useStickerStore((s) => s.spawnFloatingFromDock);
  const isDragging = useStickerStore((s) => s.dragSession !== null && s.dragSession.hasMoved);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<PendingPress | null>(null);
  const [shufflePulse, setShufflePulse] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const pending = pendingRef.current;
      if (!pending || pending.promotedToDrag) return;

      const dx = e.clientX - pending.startX;
      const dy = e.clientY - pending.startY;
      const dist = Math.hypot(dx, dy);

      if (dist < 6) return;

      const isTouch = e.pointerType === 'touch';
      const wantsScroll = isTouch && Math.abs(dx) > Math.abs(dy) * 1.15 && dy > -10;
      if (wantsScroll) {
        pendingRef.current = null;
        return;
      }

      pending.promotedToDrag = true;
      sceneRegistry.pointerClientX = e.clientX;
      sceneRegistry.pointerClientY = e.clientY;
      startDockDrag(pending.asset.id, e.clientX, e.clientY);
    };

    const onUp = () => {
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending && !pending.promotedToDrag) {
        spawnFloatingFromDock(pending.asset.id);
      }
    };

    const onCancel = () => {
      pendingRef.current = null;
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, [startDockDrag, spawnFloatingFromDock]);

  const handleShuffle = () => {
    shuffleCatalog();
    setShufflePulse(true);
    window.setTimeout(() => setShufflePulse(false), 180);
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ left: 0, behavior: 'smooth' });
    }
  };

  return (
    <Tooltip.Provider delay={450} closeDelay={0}>
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center px-3 pb-[max(2.5rem,calc(env(safe-area-inset-bottom)+1.75rem))]">
        <div
          id="sticker-dock-surface"
          onPointerEnter={() => sceneRegistry.markInteraction()}
          onPointerMove={() => sceneRegistry.markInteraction()}
          onWheel={() => sceneRegistry.markInteraction()}
          className={clsx(
            'surface-glass pointer-events-auto relative flex w-full max-w-[740px] items-center gap-2 rounded-[22px] p-2 transition-opacity duration-200',
            isDragging && 'opacity-72',
          )}
        >
          {/* Scrollable horizontal sticker strip with soft edge fade masks */}
          <div className="relative min-w-0 flex-1 overflow-hidden">
            <div
              ref={scrollRef}
              className={clsx(
                'no-scrollbar flex items-center gap-1.5 overflow-x-auto px-2 py-1 transition-opacity duration-150',
                shufflePulse && 'opacity-80',
              )}
              style={{
                maskImage:
                  'linear-gradient(to right, transparent 0%, black 20px, black calc(100% - 20px), transparent 100%)',
                WebkitMaskImage:
                  'linear-gradient(to right, transparent 0%, black 20px, black calc(100% - 20px), transparent 100%)',
              }}
            >
              {catalog.map((asset) => (
                <Tooltip.Root key={asset.id}>
                  <Tooltip.Trigger
                    render={
                      <button
                        type="button"
                        aria-label={`Drag or click ${asset.name} sticker`}
                        onPointerDown={(e) => {
                          if (e.button !== 0 && e.pointerType === 'mouse') return;
                          sceneRegistry.pointerClientX = e.clientX;
                          sceneRegistry.pointerClientY = e.clientY;
                          pendingRef.current = {
                            asset,
                            startX: e.clientX,
                            startY: e.clientY,
                            promotedToDrag: false,
                          };
                        }}
                        className="sticker-tile relative flex h-[62px] w-[62px] shrink-0 cursor-grab items-center justify-center rounded-2xl bg-black/[0.028] p-1.5 active:cursor-grabbing"
                      />
                    }
                  >
                    <img
                      src={asset.src}
                      alt={asset.name}
                      draggable={false}
                      loading="eager"
                      className="sticker-tile-img pointer-events-none h-full w-full object-contain drop-shadow-[0_2px_4px_rgba(40,32,20,0.12)]"
                    />
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Positioner side="top" sideOffset={10} className="z-40">
                      <Tooltip.Popup className="studio-tooltip rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium tracking-tight text-white shadow-md">
                        {asset.name}
                      </Tooltip.Popup>
                    </Tooltip.Positioner>
                  </Tooltip.Portal>
                </Tooltip.Root>
              ))}
            </div>
          </div>

          <div className="h-9 w-px shrink-0 bg-neutral-900/[0.08]" />

          {/* Shuffle button */}
          <Tooltip.Root>
            <Tooltip.Trigger
              render={
                <button
                  type="button"
                  onClick={handleShuffle}
                  aria-label="Shuffle stickers"
                  className="pressable flex h-[62px] w-[54px] shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl bg-black/[0.03] text-neutral-700 hover:bg-black/[0.065] hover:text-neutral-950"
                />
              }
            >
              <Shuffle className="h-4 w-4" />
              <span className="text-[10px] font-medium tracking-tight">Shuffle</span>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Positioner side="top" sideOffset={10} className="z-40">
                <Tooltip.Popup className="studio-tooltip rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-md">
                  Shuffle pack
                </Tooltip.Popup>
              </Tooltip.Positioner>
            </Tooltip.Portal>
          </Tooltip.Root>
        </div>
      </div>
    </Tooltip.Provider>
  );
}
