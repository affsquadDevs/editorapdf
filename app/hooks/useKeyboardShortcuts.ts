import { useEffect } from 'react';
import { usePdfStore } from '../store/pdfStore';

export function useKeyboardShortcuts() {
  const hasDocument = usePdfStore((state) => state.originalFile !== null);

  useEffect(() => {
    if (!hasDocument) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof HTMLElement && event.target.closest('[role="dialog"]')) return;

      const key = event.key.toLowerCase();
      const command = event.ctrlKey || event.metaKey;
      if (command && key === 's') {
        const button = document.querySelector<HTMLButtonElement>('[data-export-button]');
        if (button) {
          event.preventDefault();
          button.click();
        }
        return;
      }

      if (event.target instanceof HTMLElement && (
        event.target.isContentEditable || event.target.closest('input, textarea, select')
      )) return;

      const state = usePdfStore.getState();

      if (command) {
        switch (key) {
          case 'z':
            event.preventDefault();
            if (event.shiftKey) state.redo();
            else state.undo();
            return;
          case 'y':
            event.preventDefault();
            state.redo();
            return;
          case 'c':
            if (state.selectedItems.length) {
              event.preventDefault();
              state.copySelected();
            }
            return;
          case 'v':
            if (state.clipboard) {
              event.preventDefault();
              state.pasteClipboard();
            }
            return;
          case 'd':
            event.preventDefault();
            state.duplicateSelected();
            return;
          case 'a':
            event.preventDefault();
            state.selectAll();
            return;
          case '+':
          case '=':
            event.preventDefault();
            state.setZoom(state.zoom + 0.1);
            return;
          case '-':
            event.preventDefault();
            state.setZoom(state.zoom - 0.1);
            return;
          case '0':
            event.preventDefault();
            state.setZoom(1);
            return;
          default:
            return;
        }
      }

      if (key === 'escape') {
        state.clearSelection();
      } else if ((key === 'delete' || key === 'backspace') && state.selectedItems.length) {
        event.preventDefault();
        state.deleteSelected();
      } else if ((key === 'arrowleft' || key === 'arrowright') && !event.altKey && !event.shiftKey && !state.selectedItems.length) {
        const pages = state.pages.filter((page) => !page.deleted);
        const selectedIndex = pages.findIndex((page) => page.id === state.selectedPageId);
        const nextPage = pages[selectedIndex + (key === 'arrowleft' ? -1 : 1)];
        if (selectedIndex >= 0 && nextPage) {
          event.preventDefault();
          state.setSelectedPageId(nextPage.id);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasDocument]);
}
