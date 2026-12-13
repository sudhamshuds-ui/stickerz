import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useStickerStore } from '../store/useStickerStore';
import { sceneRegistry, type SelectedAnchor } from '../three/sceneRegistry';

/**
 * Floating frosted-glass Delete pill anchored to the selected sticker's live 3D-to-2D screen position.
 * Styled with Apple translucent material depth + Forage warm hairline shadow & bright inset edge,
 * hardware-accelerated full transform string, and reduced-motion fade fallback.
 */
export function DeletePill() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [visibleId, setVisibleId] = useState<string | null>(null);
  const prefersReducedMotion = useReducedMotion();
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
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, transform: 'translateY(5px) scale(0.92)' }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : { opacity: 1, transform: 'translateY(0px) scale(1)' }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0, transition: { duration: 0.11, ease: [0.23, 1, 0.32, 1] } }
                : {
                    opacity: 0,
                    transform: 'translateY(3px) scale(0.95)',
                    transition: { duration: 0.11, ease: [0.23, 1, 0.32, 1] },
                  }
            }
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
              className="surface-glass-chip pressable group flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium tracking-[-0.01em] text-neutral-800 hover:bg-red-50/90 hover:text-red-600"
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
