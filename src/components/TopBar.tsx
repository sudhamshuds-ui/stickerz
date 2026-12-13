import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Tooltip } from '@base-ui/react/tooltip';
import { RotateCcw, Trash } from 'lucide-react';
import { toast } from 'sonner';
import { useStickerStore } from '../store/useStickerStore';

const CHIP_EASE: [number, number, number, number] = [0.23, 1, 0.32, 1];

/**
 * Minimal studio top-right action rail:
 *  - Uniform 20px optical corner inset (`p-5`) matching Sonner Toaster top rail
 *  - Balanced 36px (`h-9 w-9`) frosted glass chips with smooth asymmetric enter/exit
 */
export function TopBar() {
  const placedCount = useStickerStore((s) => s.placedStickers.length);
  const canUndo = useStickerStore((s) => s.past.length > 0);
  const undo = useStickerStore((s) => s.undo);
  const clearAllStickers = useStickerStore((s) => s.clearAllStickers);
  const prefersReducedMotion = useReducedMotion();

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

  const chipInitial = prefersReducedMotion
    ? { opacity: 0 }
    : { opacity: 0, transform: 'scale(0.94)' };
  const chipAnimate = prefersReducedMotion
    ? { opacity: 1 }
    : { opacity: 1, transform: 'scale(1)' };
  const chipExit = prefersReducedMotion
    ? { opacity: 0, transition: { duration: 0.11, ease: CHIP_EASE } }
    : {
        opacity: 0,
        transform: 'scale(0.94)',
        transition: { duration: 0.11, ease: CHIP_EASE },
      };

  return (
    <Tooltip.Provider delay={450} closeDelay={0}>
      <div className="pointer-events-none fixed top-0 right-0 z-20 flex items-center gap-2 p-5">
        <AnimatePresence>
          {canUndo && (
            <motion.div
              key="undo-chip"
              initial={chipInitial}
              animate={chipAnimate}
              exit={chipExit}
              transition={{ duration: 0.16, ease: CHIP_EASE }}
            >
              <Tooltip.Root>
                <Tooltip.Trigger
                  render={
                    <button
                      type="button"
                      onClick={() => undo()}
                      aria-label="Undo last action"
                      className="surface-glass-chip pressable pointer-events-auto flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-neutral-700 hover:text-neutral-950"
                    />
                  }
                >
                  <RotateCcw className="h-4 w-4" />
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Positioner side="bottom" sideOffset={8} className="z-40">
                    <Tooltip.Popup className="studio-tooltip rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium tracking-[0.005em] text-white shadow-md">
                      Undo (⌘Z)
                    </Tooltip.Popup>
                  </Tooltip.Positioner>
                </Tooltip.Portal>
              </Tooltip.Root>
            </motion.div>
          )}

          {placedCount > 0 && (
            <motion.div
              key="clear-chip"
              initial={chipInitial}
              animate={chipAnimate}
              exit={chipExit}
              transition={{ duration: 0.16, ease: CHIP_EASE }}
            >
              <Tooltip.Root>
                <Tooltip.Trigger
                  render={
                    <button
                      type="button"
                      onClick={handleClear}
                      aria-label="Clear all stickers"
                      className="surface-glass-chip pressable pointer-events-auto flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-neutral-700 hover:bg-red-50/90 hover:text-red-600"
                    />
                  }
                >
                  <Trash className="h-4 w-4" />
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Positioner side="bottom" sideOffset={8} className="z-40">
                    <Tooltip.Popup className="studio-tooltip rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium tracking-[0.005em] text-white shadow-md">
                      Clear scene
                    </Tooltip.Popup>
                  </Tooltip.Positioner>
                </Tooltip.Portal>
              </Tooltip.Root>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Tooltip.Provider>
  );
}
