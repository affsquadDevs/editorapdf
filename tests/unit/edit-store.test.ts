/**
 * Unit tests for the editor state (app/store/pdfStore.ts): page ops, undo/redo, selection,
 * clipboard. The zustand store works in plain Node through getState()/setState().
 *
 * Tests whose name starts with "BUG:" encode the expected behaviour and FAIL on the current code.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { MIN_EDITOR_ZOOM, usePdfStore } from '@/app/store/pdfStore';
import type { PdfPage } from '@/app/store/pdfStore';

const S = () => usePdfStore.getState();

function seed(count = 3) {
  S().reset();
  const pages: PdfPage[] = Array.from({ length: count }, (_, i) => ({
    id: `page-${i}`,
    index: i,
    rotation: 0,
    deleted: false,
    overlays: [],
    images: [],
    shapes: [],
    width: 595,
    height: 842,
  }));
  S().setPages(pages);
  S().setSelectedPageId('page-0');
  S().saveHistory(); // what UploadArea does after loading
}

const addText = (text = 'Hello', pageId = 'page-0') => {
  S().addTextOverlay(pageId, { x: 0.1, y: 0.1, text, fontSize: 16, color: '#000000' });
  S().saveHistory(); // what AdvancedOverlayLayer does after adding
};

beforeEach(() => seed());

describe('pdfStore - pages', () => {
  it('reorders, rotates (mod 360) and soft-deletes pages', () => {
    S().reorderPages(0, 2);
    expect(S().pages.map((p) => p.id)).toEqual(['page-1', 'page-2', 'page-0']);
    for (let i = 0; i < 5; i++) S().rotatePage('page-1', 90);
    expect(S().pages.find((p) => p.id === 'page-1')!.rotation).toBe(90);
    S().deletePage('page-2');
    expect(S().pages.find((p) => p.id === 'page-2')!.deleted).toBe(true);
  });

  it('clamps zoom to 10%..300%', () => {
    S().setZoom(10);
    expect(S().zoom).toBe(3);
    S().setZoom(0.05);
    expect(S().zoom).toBe(MIN_EDITOR_ZOOM);
  });

  it('reset() clears the document', () => {
    addText();
    S().reset();
    expect(S().pages).toEqual([]);
    expect(S().history).toEqual([]);
    expect(S().originalFile).toBeNull();
  });
});

describe('pdfStore - undo / redo', () => {
  it('undoes and redoes an added text', () => {
    addText('one');
    expect(S().pages[0].overlays).toHaveLength(1);
    S().undo();
    expect(S().pages[0].overlays).toHaveLength(0);
    S().redo();
    expect(S().pages[0].overlays.map((o) => o.text)).toEqual(['one']);
  });

  it('a new action after undo drops the redo branch', () => {
    addText('one');
    S().undo();
    addText('two');
    S().redo();
    expect(S().pages[0].overlays.map((o) => o.text)).toEqual(['two']);
  });

  it('BUG: deleting a page can be undone, as the confirmation dialog promises ("This action can be undone")', () => {
    // Toolbar.tsx onConfirm -> deletePage(selectedPageId) ; nothing else.
    S().deletePage('page-1');
    expect(S().pages[1].deleted).toBe(true);
    // The Undo button is `disabled={historyIndex <= 0}` - it must be enabled now...
    expect(S().historyIndex).toBeGreaterThan(0);
    S().undo();
    // ...and bring the page back.
    expect(S().pages[1].deleted).toBe(false);
  });

  it('BUG: undo after rotating a page reverts only the rotation (rotation is not recorded in history)', () => {
    addText('keep me');
    S().rotatePage('page-0', 90); // Toolbar.tsx handleRotate -> rotatePage only
    S().undo();
    const page = S().pages[0];
    expect(page.rotation).toBe(0);
    expect(page.overlays.map((o) => o.text)).toEqual(['keep me']); // currently the text is lost instead
  });
});

describe('pdfStore - selection & clipboard', () => {
  it('selects, multi-selects and clears', () => {
    addText('a');
    addText('b');
    const [a, b] = S().pages[0].overlays.map((o) => o.id);
    S().selectItem(a);
    S().selectItem(b, true);
    expect(S().selectedItems).toEqual([a, b]);
    S().deselectItem(a);
    expect(S().selectedItems).toEqual([b]);
    S().selectAll();
    expect(S().selectedItems).toEqual([a, b]);
    S().clearSelection();
    expect(S().selectedItems).toEqual([]);
  });

  it('BUG: Ctrl+C / Ctrl+V pastes a copy of the selected item (pasteClipboard is a no-op)', () => {
    addText('copy me');
    S().selectItem(S().pages[0].overlays[0].id);
    S().copySelected();
    expect(S().clipboard).not.toBeNull();
    S().pasteClipboard();
    const texts = S().pages[0].overlays.map((o) => o.text);
    expect(texts).toEqual(['copy me', 'copy me']);
    // and the copy gets its own id
    const ids = S().pages[0].overlays.map((o) => o.id);
    expect(new Set(ids).size).toBe(2);
  });

  it('BUG: Ctrl+D duplicates the selected item (duplicateSelected is a no-op)', () => {
    addText('dup me');
    S().selectItem(S().pages[0].overlays[0].id);
    S().duplicateSelected();
    expect(S().pages[0].overlays).toHaveLength(2);
  });

  it('BUG: paste onto another page puts the copy on THAT page', () => {
    addText('stamp');
    S().selectItem(S().pages[0].overlays[0].id);
    S().copySelected();
    S().setSelectedPageId('page-2');
    S().pasteClipboard();
    expect(S().pages[2].overlays.map((o) => o.text)).toEqual(['stamp']);
    expect(S().pages[2].overlays[0].pageId).toBe('page-2');
  });
});
