import { Tooltip } from '@base-ui/react/tooltip';
import { RotateCcw, Trash } from 'lucide-react';
import { toast } from 'sonner';
import { useStickerStore } from '../store/useStickerStore';

/**
 * Minimal studio controls — top-left brand/model/sun UI and center hint removed.
 * Only whisper-quiet Undo & Clear buttons appear top-right once stickers exist.
 */
export function TopBar() {
  const placedCount = useStickerStore((s) => s.placedStickers.length);
  const canUndo = useStickerStore((s) => s.past.length > 0);
  const undo = useStickerStore((s) => s.undo);
  const clearAllStickers = useStickerStore((s) => s.clearAllStickers);

  if (!canUndo && placedCount === 0) return null;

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
      <div className="pointer-events-none fixed top-0 right-0 z-20 flex items-center gap-1.5 px-5 py-4">
        {canUndo && (
          <Tooltip.Root>
            <Tooltip.Trigger
              render={
                <button
                  type="button"
                  onClick={() => undo()}
                  aria-label="Undo last action"
                  className="surface-glass-chip pressable pointer-events-auto flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-neutral-700 hover:text-neutral-950"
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
                  className="surface-glass-chip pressable pointer-events-auto flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-neutral-700 hover:bg-red-50/90 hover:text-red-600"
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
    </Tooltip.Provider>
  );
}
