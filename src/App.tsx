import { useEffect } from 'react';
import { toast } from 'sonner';
import { SceneCanvas } from './three/SceneCanvas';
import { TopBar } from './components/TopBar';
import { StickerDock } from './components/StickerDock';
import { DeletePill } from './components/DeletePill';
import { StickerOutlineOverlay } from './components/StickerOutlineOverlay';
import { useStickerStore } from './store/useStickerStore';

export function App() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const store = useStickerStore.getState();

      if (e.key === 'Escape') {
        if (store.dragSession) {
          store.cancelDrag();
        } else if (store.selectedStickerId) {
          store.selectSticker(null);
        }
        return;
      }

      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        store.selectedStickerId &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        const removed = store.deleteSticker(store.selectedStickerId);
        if (removed) {
          toast('Sticker removed', {
            duration: 2800,
            action: {
              label: 'Undo',
              onClick: () => useStickerStore.getState().undo(),
            },
          });
        }
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          store.redo();
        } else {
          store.undo();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <main className="relative h-full w-full overflow-hidden bg-[#dfdcd4]">
      <SceneCanvas />
      <StickerOutlineOverlay />
      <TopBar />
      <DeletePill />
      <StickerDock />
    </main>
  );
}

export default App;
