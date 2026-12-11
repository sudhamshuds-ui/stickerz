import { Tooltip } from '@base-ui/react/tooltip';
import { AnimatePresence, motion } from 'motion/react';
import { RotateCcw, Trash } from 'lucide-react';
import { toast } from 'sonner';
import { useStickerStore } from '../store/useStickerStore';

/**
 * Whisper-quiet floating studio top bar:
 *  - Brand mark + active 3D model pill
 *  - Contextual first-time drag hint that fades out once user places their first sticker
 *  - Subtle Undo & Clear actions when stickers are in the scene
 */
export function TopBar() {
  const activeModel = useStickerStore((s) => s.activeModel);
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
    <Tooltip.Provider delay={400}>
      <header className="pointer-events-none fixed inset-x-0 top-0 z-20 flex items-center justify-between px-5 py-4">
        {/* Left: Brand & Model Pill */}
        <div className="pointer-events-auto flex items-center gap-2.5">
          <span className="text-[15px] font-semibold tracking-[-0.03em] text-neutral-900">
            stickerz
          </span>
          <span
            className="rounded-full bg-white/90 px-2.5 py-0.5 font-mono text-[11px] text-neutral-500 backdrop-blur-md"
            style={{
              boxShadow: '0 0 0 1px rgba(15, 23, 42, 0.07)',
            }}
          >
            {activeModel.name}
          </span>
        </div>

        {/* Center: Quiet onboarding cue that fades away after first placement */}
        <div className="pointer-events-none hidden md:block">
          <AnimatePresence>
            {!hasPlacedFirstSticker && (
              <motion.p
                key="hint"
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                className="rounded-full bg-white/85 px-3.5 py-1.5 text-[12px] text-neutral-500 backdrop-blur-md"
                style={{
                  boxShadow: '0 0 0 1px rgba(15, 23, 42, 0.06)',
                }}
              >
                Drag a sticker onto the cat — or drop in space to float
              </motion.p>
            )}
          </AnimatePresence>
        </div>

        {/* Right: Minimal actions (appear cleanly only when active) */}
        <div className="pointer-events-auto flex items-center gap-1.5">
          {placedCount > 0 && (
            <span
              className="mr-1 rounded-full bg-white/90 px-2.5 py-1 font-mono text-[11px] text-neutral-500 tabular-nums backdrop-blur-md"
              style={{
                boxShadow: '0 0 0 1px rgba(15, 23, 42, 0.07)',
              }}
            >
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
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white/92 text-neutral-600 backdrop-blur-md transition-[transform,background-color,color] duration-150 hover:bg-neutral-100 hover:text-neutral-950 active:scale-[0.94]"
                    style={{
                      boxShadow:
                        '0 0 0 1px rgba(15, 23, 42, 0.08), 0 2px 6px -1px rgba(15, 23, 42, 0.06)',
                    }}
                  />
                }
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Positioner side="bottom" sideOffset={8} className="z-40">
                  <Tooltip.Popup className="rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-md">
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
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-white/92 text-neutral-600 backdrop-blur-md transition-[transform,background-color,color] duration-150 hover:bg-red-50 hover:text-red-600 active:scale-[0.94]"
                    style={{
                      boxShadow:
                        '0 0 0 1px rgba(15, 23, 42, 0.08), 0 2px 6px -1px rgba(15, 23, 42, 0.06)',
                    }}
                  />
                }
              >
                <Trash className="h-3.5 w-3.5" />
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Positioner side="bottom" sideOffset={8} className="z-40">
                  <Tooltip.Popup className="rounded-full bg-neutral-900 px-2.5 py-1 text-[11px] font-medium text-white shadow-md">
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
