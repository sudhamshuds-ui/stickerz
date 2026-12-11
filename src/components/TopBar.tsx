import { Tooltip } from '@base-ui/react/tooltip';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { RotateCcw, Sparkles, Sun, Trash } from 'lucide-react';
import clsx from 'clsx';
import { toast } from 'sonner';
import { useStickerStore } from '../store/useStickerStore';

/**
 * Minimal Apple-translucent studio top bar:
 *  - Brand mark + 2-segment Material switcher (White Clay | Aura Glass) + Sunlight Gobo toggle
 *  - Quiet first-time onboarding cue that fades away once first sticker is placed
 *  - Subtle stuck counter + Undo & Clear actions with instant-subsequent Base UI tooltips
 */
export function TopBar() {
  const prefersReducedMotion = useReducedMotion();
  const catMaterialMode = useStickerStore((s) => s.catMaterialMode);
  const setCatMaterialMode = useStickerStore((s) => s.setCatMaterialMode);
  const sunlightGobo = useStickerStore((s) => s.sunlightGobo);
  const toggleSunlightGobo = useStickerStore((s) => s.toggleSunlightGobo);
  const placedCount = useStickerStore((s) => s.placedStickers.length);
  const stuckCount = useStickerStore(
    (s) => s.placedStickers.filter((item) => item.mode === 'stuck').length,
  );
  const canUndo = useStickerStore((s) => s.past.length > 0);
  const hasPlacedFirstSticker = useStickerStore((s) => s.hasPlacedFirstSticker);
  const undo = useStickerStore((s) => s.undo);
  const clearAllStickers = useStickerStore((s) => s.clearAllStickers);

  const handleClear = () => {
    clearAllStickers();
    toast('Cleared all stickers', {
      duration: 2800,
      action: {
        label: 'Undo',
        onClick: () => undo(),
      },
    });
  };

  return (
    <Tooltip.Provider delay={450} closeDelay={0}>
      <header className="pointer-events-none fixed inset-x-0 top-0 z-20 flex items-center justify-between px-5 py-4">
        {/* Left: Brand, Material Switcher (White Clay / Aura Glass), and Sunlight Gobo Toggle */}
        <div className="pointer-events-auto flex items-center gap-2.5">
          <span className="text-[15px] font-semibold tracking-[-0.03em] text-neutral-900">
            stickerz
          </span>

          {/* Apple-style translucent segmented control for Cat Material */}
          <div
            role="radiogroup"
            aria-label="Cat material finish"
            className="surface-glass-chip relative flex h-8 items-center rounded-full p-0.5 text-[12px] font-medium"
          >
            <button
              type="button"
              role="radio"
              aria-checked={catMaterialMode === 'clay'}
              onClick={() => setCatMaterialMode('clay')}
              className={clsx(
                'pressable relative z-10 flex h-7 cursor-pointer items-center rounded-full px-2.5 transition-colors duration-150',
                catMaterialMode === 'clay'
                  ? 'bg-neutral-900 text-white shadow-xs'
                  : 'text-neutral-600 hover:text-neutral-900',
              )}
            >
              White Clay
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={catMaterialMode === 'glass'}
              onClick={() => setCatMaterialMode('glass')}
              className={clsx(
                'pressable relative z-10 flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 transition-colors duration-150',
                catMaterialMode === 'glass'
                  ? 'bg-neutral-900 text-white shadow-xs'
                  : 'text-neutral-600 hover:text-neutral-900',
              )}
            >
              <Sparkles className="h-3 w-3" />
              <span>Aura Glass</span>
            </button>
          </div>

          {/* Sunlight Gobo Toggle */}
          <Tooltip.Root>
            <Tooltip.Trigger
              render={
                <button
                  type="button"
                  onClick={toggleSunlightGobo}
                  aria-pressed={sunlightGobo}
                  aria-label="Toggle sunlight gobo lighting"
                  className={clsx(
                    'surface-glass-chip pressable flex h-8 w-8 cursor-pointer items-center justify-center rounded-full',
                    sunlightGobo
                      ? 'text-amber-600'
                      : 'text-neutral-400 hover:text-neutral-700',
                  )}
                />
              }
            >
              <Sun className="h-3.5 w-3.5" />
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Positioner side="bottom" sideOffset={8} className="z-40">
                <Tooltip.Popup className="studio-tooltip rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-md">
                  {sunlightGobo ? 'Sunlight gobo: On' : 'Sunlight gobo: Off'}
                </Tooltip.Popup>
              </Tooltip.Positioner>
            </Tooltip.Portal>
          </Tooltip.Root>
        </div>

        {/* Center: Quiet onboarding cue that fades out cleanly once first sticker is placed */}
        <div className="pointer-events-none hidden lg:block">
          <AnimatePresence>
            {!hasPlacedFirstSticker && (
              <motion.p
                key="hint"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, transform: 'translateY(-4px)' }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, transform: 'translateY(0px)' }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, transform: 'translateY(-4px)' }
                }
                transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
                className="surface-glass-chip rounded-full px-3.5 py-1.5 text-[12px] tracking-[-0.01em] text-neutral-600"
              >
                Drag a sticker close to the cat to feel it catch &amp; stick
              </motion.p>
            )}
          </AnimatePresence>
        </div>

        {/* Right: Contextual Undo & Clear controls */}
        <div className="pointer-events-auto flex items-center gap-1.5">
          {placedCount > 0 && (
            <span className="surface-glass-chip mr-1 rounded-full px-2.5 py-1 font-mono text-[11px] text-neutral-600 tabular-nums">
              {stuckCount}/{placedCount} stuck
            </span>
          )}

          {canUndo && (
            <Tooltip.Root>
              <Tooltip.Trigger
                render={
                  <button
                    type="button"
                    onClick={() => undo()}
                    aria-label="Undo last action"
                    className="surface-glass-chip pressable flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-neutral-700 hover:text-neutral-950"
                  />
                }
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Positioner side="bottom" sideOffset={8} className="z-40">
                  <Tooltip.Popup className="studio-tooltip rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-md">
                    Undo (⌘Z)
                  </Tooltip.Popup>
                </Tooltip.Positioner>
              </Tooltip.Portal>
            </Tooltip.Root>
          )}

          {placedCount > 0 && (
            <Tooltip.Root>
              <Tooltip.Trigger
                render={
                  <button
                    type="button"
                    onClick={handleClear}
                    aria-label="Clear all stickers"
                    className="surface-glass-chip pressable flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-neutral-700 hover:bg-red-50/90 hover:text-red-600"
                  />
                }
              >
                <Trash className="h-3.5 w-3.5" />
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Positioner side="bottom" sideOffset={8} className="z-40">
                  <Tooltip.Popup className="studio-tooltip rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-md">
                    Clear scene
                  </Tooltip.Popup>
                </Tooltip.Positioner>
              </Tooltip.Portal>
            </Tooltip.Root>
          )}
        </div>
      </header>
    </Tooltip.Provider>
  );
}
