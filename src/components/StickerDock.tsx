import { useEffect, useRef, useState } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import { motion } from 'motion/react';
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
 * Minimal, tactile bottom sticker dock:
 *  - Smooth horizontal scroll (with wheel-to-horizontal scroll + edge fade masks)
 *  - Playful Shuffle action with hardware-accelerated Motion layout reorder
 *  - Seamless pointer-down drag right out of the dock into 3D space (no HTML5 drag ghost!)
 *  - Click fallback spawns a wavy floating sticker in 3D space near the cat
 */
export function StickerDock() {
  const catalog = useStickerStore((s) => s.catalog);
  const shuffleCatalog = useStickerStore((s) => s.shuffleCatalog);
  const startDockDrag = useStickerStore((s) => s.startDockDrag);
  const spawnFloatingFromDock = useStickerStore((s) => s.spawnFloatingFromDock);
  const isDragging = useStickerStore((s) => s.dragSession !== null && s.dragSession.hasMoved);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<PendingPress | null>(null);
  const [shuffleTick, setShuffleTick] = useState(0);

  // Convert vertical mouse wheel over dock into smooth horizontal scrolling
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

  // Distinguish horizontal scroll swipe vs drag-out-to-3D vs quick tap
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const pending = pendingRef.current;
      if (!pending || pending.promotedToDrag) return;

      const dx = e.clientX - pending.startX;
      const dy = e.clientY - pending.startY;
      const dist = Math.hypot(dx, dy);

      if (dist < 6) return;

      // On mouse, any drag >= 6px spawns the 3D sticker immediately;
      // on touch, upward drag spawns while horizontal swipe scrolls the tray naturally!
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
        // Quick click on a sticker tile -> gently spawns it floating in 3D space!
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
    setShuffleTick((t) => t + 1);
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ left: 0, behavior: 'smooth' });
    }
  };

  return (
    <Tooltip.Provider delay={450}>
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center px-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div
          id="sticker-dock-surface"
          className={clsx(
            'pointer-events-auto relative flex w-full max-w-[740px] items-center gap-2 rounded-[22px] bg-white/90 p-2 backdrop-blur-xl transition-opacity duration-200',
            isDragging && 'opacity-75',
          )}
          style={{
            boxShadow:
              '0 0 0 1px rgba(15, 23, 42, 0.07), 0 14px 36px -10px rgba(15, 23, 42, 0.14), 0 3px 10px -2px rgba(15, 23, 42, 0.05)',
          }}
        >
          {/* Scrollable horizontal sticker strip with subtle edge fade masks */}
          <div className="relative min-w-0 flex-1 overflow-hidden">
            <div
              ref={scrollRef}
              className="no-scrollbar flex items-center gap-1.5 overflow-x-auto px-2 py-1"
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
                      <motion.button
                        layout="position"
                        transition={{
                          type: 'spring',
                          duration: 0.36,
                          bounce: 0.14,
                        }}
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
                        className="group relative flex h-[62px] w-[62px] shrink-0 cursor-grab items-center justify-center rounded-2xl bg-neutral-100/75 p-1.5 transition-[transform,background-color] duration-150 ease-out hover:bg-neutral-100 active:scale-[0.95] active:cursor-grabbing"
                      />
                    }
                  >
                    <img
                      src={asset.src}
                      alt={asset.name}
                      draggable={false}
                      loading="eager"
                      className="pointer-events-none h-full w-full object-contain drop-shadow-[0_2px_4px_rgba(15,23,42,0.12)] transition-transform duration-150 ease-out group-hover:-translate-y-0.5 group-hover:scale-[1.07]"
                    />
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Positioner side="top" sideOffset={10} className="z-40">
                      <Tooltip.Popup
                        className="rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium tracking-tight text-white shadow-md transition-[opacity,transform] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0"
                        style={{ transformOrigin: 'var(--transform-origin)' }}
                      >
                        {asset.name}
                      </Tooltip.Popup>
                    </Tooltip.Positioner>
                  </Tooltip.Portal>
                </Tooltip.Root>
              ))}
            </div>
          </div>

          {/* Crisp vertical hairline divider */}
          <div className="h-9 w-px shrink-0 bg-neutral-900/[0.07]" />

          {/* Shuffle button */}
          <Tooltip.Root>
            <Tooltip.Trigger
              render={
                <button
                  type="button"
                  onClick={handleShuffle}
                  aria-label="Shuffle stickers"
                  className="group flex h-[62px] w-[54px] shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl bg-neutral-900/[0.03] text-neutral-600 transition-[transform,background-color,color] duration-150 ease-out hover:bg-neutral-900/[0.07] hover:text-neutral-950 active:scale-[0.94]"
                />
              }
            >
              <motion.span
                key={shuffleTick}
                initial={{ rotate: -22 }}
                animate={{ rotate: 0 }}
                transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
              >
                <Shuffle className="h-4 w-4" />
              </motion.span>
              <span className="text-[10px] font-medium tracking-tight">Shuffle</span>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Positioner side="top" sideOffset={10} className="z-40">
                <Tooltip.Popup
                  className="rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-md transition-[opacity,transform] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0"
                  style={{ transformOrigin: 'var(--transform-origin)' }}
                >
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
