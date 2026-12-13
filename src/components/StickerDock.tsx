import { useCallback, useEffect, useRef, useState } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import { Shuffle } from 'lucide-react';
import clsx from 'clsx';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry } from '../three/sceneRegistry';
import type { StickerAsset } from '../types/stickers';

interface PendingPress {
  pointerId: number;
  asset: StickerAsset;
  startX: number;
  startY: number;
  promotedToDrag: boolean;
}

/**
 * Apple-translucent bottom sticker dock:
 *  - Exact concentric geometry: 24px outer radius - 8px padding = 16px inner tile radius
 *  - Symmetric 8px optical outer margins; transparent resting wells let die-cut silhouettes breathe
 *  - Dynamic scroll-edge fade masks (only shown where content actually overflows!)
 *  - Emil blur-masked shuffle crossfade + instant subsequent tooltips (`data-instant`)
 *  - Multi-touch-guarded pointer-down drag right out of the dock into 3D space
 */
export function StickerDock() {
  const catalog = useStickerStore((s) => s.catalog);
  const shuffleCatalog = useStickerStore((s) => s.shuffleCatalog);
  const startDockDrag = useStickerStore((s) => s.startDockDrag);
  const spawnFloatingFromDock = useStickerStore((s) => s.spawnFloatingFromDock);
  const isDragging = useStickerStore((s) => s.dragSession !== null && s.dragSession.hasMoved);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<PendingPress | null>(null);
  const shuffleTimerRef = useRef<number | null>(null);
  const [shuffling, setShuffling] = useState(false);
  const [shuffleTurns, setShuffleTurns] = useState(0);
  const [fadeEdges, setFadeEdges] = useState({ left: false, right: true });

  const updateScrollFades = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setFadeEdges((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateScrollFades();

    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
        updateScrollFades();
      }
    };
    const ro = new ResizeObserver(updateScrollFades);
    ro.observe(el);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener('wheel', onWheel);
    };
  }, [updateScrollFades]);

  useEffect(() => {
    return () => {
      if (shuffleTimerRef.current !== null) {
        window.clearTimeout(shuffleTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const pending = pendingRef.current;
      if (!pending || pending.promotedToDrag || e.pointerId !== pending.pointerId) return;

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

    const onUp = (e: PointerEvent) => {
      const pending = pendingRef.current;
      if (!pending || e.pointerId !== pending.pointerId) return;
      pendingRef.current = null;
      if (!pending.promotedToDrag) {
        spawnFloatingFromDock(pending.asset.id);
      }
    };

    const onCancel = (e: PointerEvent) => {
      const pending = pendingRef.current;
      if (pending && e.pointerId === pending.pointerId) {
        pendingRef.current = null;
      }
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
    sceneRegistry.markInteraction();
    shuffleCatalog();
    setShuffling(true);
    setShuffleTurns((n) => n + 1);
    if (shuffleTimerRef.current !== null) {
      window.clearTimeout(shuffleTimerRef.current);
    }
    shuffleTimerRef.current = window.setTimeout(() => {
      setShuffling(false);
      shuffleTimerRef.current = null;
    }, 170);
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ left: 0, behavior: 'smooth' });
    }
  };

  const maskGradient =
    fadeEdges.left && fadeEdges.right
      ? 'linear-gradient(to right, transparent 0%, black 24px, black calc(100% - 28px), transparent 100%)'
      : fadeEdges.left
        ? 'linear-gradient(to right, transparent 0%, black 24px, black 100%)'
        : fadeEdges.right
          ? 'linear-gradient(to right, black 0%, black calc(100% - 28px), transparent 100%)'
          : 'none';

  return (
    <Tooltip.Provider delay={450} closeDelay={0}>
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center px-4 pb-[max(2.25rem,calc(env(safe-area-inset-bottom)+1.5rem))]">
        <div
          id="sticker-dock-surface"
          onPointerEnter={() => sceneRegistry.markInteraction()}
          onPointerMove={() => sceneRegistry.markInteraction()}
          onWheel={() => sceneRegistry.markInteraction()}
          className={clsx(
            'surface-glass pointer-events-auto relative flex w-full max-w-[736px] items-center gap-2 rounded-[24px] p-2 transition-opacity duration-200',
            isDragging && 'opacity-72',
          )}
        >
          {/* Scrollable horizontal sticker strip with dynamic overflow-only edge fades */}
          <div className="relative min-w-0 flex-1 overflow-hidden">
            <div
              ref={scrollRef}
              onScroll={updateScrollFades}
              data-shuffling={shuffling ? 'true' : 'false'}
              className="no-scrollbar shuffle-strip flex items-center gap-1.5 overflow-x-auto py-0.5 pr-4"
              style={
                maskGradient !== 'none'
                  ? {
                      maskImage: maskGradient,
                      WebkitMaskImage: maskGradient,
                    }
                  : undefined
              }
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
                          // Multi-touch guard: ignore secondary touches while a press or drag is active
                          if (pendingRef.current || useStickerStore.getState().dragSession) return;
                          sceneRegistry.markInteraction();
                          sceneRegistry.pointerClientX = e.clientX;
                          sceneRegistry.pointerClientY = e.clientY;
                          pendingRef.current = {
                            pointerId: e.pointerId,
                            asset,
                            startX: e.clientX,
                            startY: e.clientY,
                            promotedToDrag: false,
                          };
                        }}
                        className="sticker-tile relative flex h-[62px] w-[62px] shrink-0 cursor-grab items-center justify-center rounded-[16px] bg-transparent p-1.5 active:cursor-grabbing"
                      />
                    }
                  >
                    <img
                      src={asset.src}
                      alt={asset.name}
                      draggable={false}
                      loading="eager"
                      className="sticker-tile-img pointer-events-none h-full w-full object-contain drop-shadow-[0_1.5px_3px_rgba(40,32,20,0.12)]"
                    />
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Positioner side="top" sideOffset={10} className="z-40">
                      <Tooltip.Popup className="studio-tooltip rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium tracking-[0.005em] text-white shadow-md">
                        {asset.name}
                      </Tooltip.Popup>
                    </Tooltip.Positioner>
                  </Tooltip.Portal>
                </Tooltip.Root>
              ))}
            </div>
          </div>

          <div className="h-8 w-px shrink-0 bg-neutral-900/[0.065]" />

          {/* Shuffle control: concentric 16px radius, positive small-label tracking */}
          <Tooltip.Root>
            <Tooltip.Trigger
              render={
                <button
                  type="button"
                  onClick={handleShuffle}
                  aria-label="Shuffle stickers"
                  className="pressable flex h-[62px] w-[58px] shrink-0 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[16px] bg-black/[0.032] text-neutral-700 hover:bg-black/[0.065] hover:text-neutral-950"
                />
              }
            >
              <Shuffle
                className="h-4 w-4 transition-transform duration-[180ms]"
                style={{
                  transitionTimingFunction: 'var(--ease-out)',
                  transform: `rotate(${shuffleTurns * 180}deg)`,
                }}
              />
              <span className="text-[10.5px] leading-none font-medium tracking-[0.01em]">
                Shuffle
              </span>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Positioner side="top" sideOffset={10} className="z-40">
                <Tooltip.Popup className="studio-tooltip rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium tracking-[0.005em] text-white shadow-md">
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
