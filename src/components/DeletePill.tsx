import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry, type SelectedAnchor } from '../three/sceneRegistry';

/**
 * Floating Delete pill anchored to the selected sticker's live 3D-to-2D screen coordinates.
 * Uses direct GPU transform updates via sceneRegistry subscription (zero 60fps React re-renders)
 * and snappy 150ms scale+opacity Motion transitions (never scale(0)).
 */
export function DeletePill() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [visibleId, setVisibleId] = useState<string | null>(null);
  const deleteSticker = useStickerStore((s) => s.deleteSticker);
  const undo = useStickerStore((s) => s.undo);

  useEffect(() => {
    const applyPosition = (anchor: SelectedAnchor) => {
      if (containerRef.current) {
        containerRef.current.style.transform = `translate3d(${anchor.x.toFixed(1)}px, ${anchor.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
      }
      setVisibleId((prev) => {
        const next = anchor.visible ? anchor.stickerId : null;
        return prev === next ? prev : next;
      });
    };

    return sceneRegistry.subscribeAnchor(applyPosition);
  }, []);

  const handleDelete = () => {
    if (!visibleId) return;
    const removed = deleteSticker(visibleId);
    if (removed) {
      toast('Sticker removed', {
        duration: 2800,
        action: {
          label: 'Undo',
          onClick: () => undo(),
        },
      });
    }
  };

  return (
    <div
      ref={containerRef}
      className="pointer-events-none fixed top-0 left-0 z-30 will-change-transform"
      style={{ transform: 'translate3d(-9999px, -9999px, 0)' }}
    >
      <AnimatePresence>
        {visibleId && (
          <motion.div
            key="delete-pill"
            initial={{ opacity: 0, scale: 0.92, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 4 }}
            transition={{
              duration: 0.16,
              ease: [0.23, 1, 0.32, 1],
            }}
            className="pointer-events-auto pb-2"
            style={{ transformOrigin: 'bottom center' }}
          >
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                handleDelete();
              }}
              aria-label="Delete selected sticker"
              className="group flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-white/95 px-3 text-[13px] font-medium text-neutral-800 backdrop-blur-md transition-[transform,background-color,color] duration-150 ease-out hover:bg-red-50 hover:text-red-600 active:scale-[0.96]"
              style={{
                boxShadow:
                  '0 0 0 1px rgba(15, 23, 42, 0.08), 0 8px 20px -4px rgba(15, 23, 42, 0.14), 0 2px 6px -1px rgba(15, 23, 42, 0.06)',
              }}
            >
              <Trash2 className="h-3.5 w-3.5 text-neutral-500 transition-colors duration-150 group-hover:text-red-500" />
              <span>Delete</span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
