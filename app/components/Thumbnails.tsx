'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, GripHorizontal, Layers, PanelLeftClose, RotateCw } from 'lucide-react';
import { usePdfStore } from '../store/pdfStore';
import { loadPdfDocument, renderPageToDataUrl } from '../lib/pdf/pdfRender';
import { useAppTranslations } from '../i18n/TranslationProvider';

interface ThumbnailData {
  pageId: string;
  dataUrl: string;
}

export default function Thumbnails() {
  const { t } = useAppTranslations();
  const tr = (key: string, fallback: string) => (t(key) === key ? fallback : t(key));
  const { pages, selectedPageId, setSelectedPageId, originalFile, reorderPages } = usePdfStore();
  const [thumbnails, setThumbnails] = useState<ThumbnailData[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [draggedPageId, setDraggedPageId] = useState<string | null>(null);
  const [dropTargetPageId, setDropTargetPageId] = useState<string | null>(null);
  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const mobileToggleRef = useRef<HTMLButtonElement>(null);

  // Generate thumbnails when PDF is loaded
  useEffect(() => {
    if (!originalFile || pages.length === 0) {
      setThumbnails([]);
      return;
    }

    const generateThumbnails = async () => {
      setIsLoading(true);
      try {
        const pdfDoc = await loadPdfDocument(originalFile);
        const thumbnailPromises = pages.map(async (page) => {
          const dataUrl = await renderPageToDataUrl(
            pdfDoc,
            page.index + 1,
            150,
            page.rotation
          );
          return { pageId: page.id, dataUrl };
        });
        
        const results = await Promise.all(thumbnailPromises);
        setThumbnails(results);
      } catch (err) {
        console.error('Error generating thumbnails:', err);
      } finally {
        setIsLoading(false);
      }
    };

    generateThumbnails();
  }, [originalFile, pages.length]); // Only regenerate if file or page count changes

  // Update thumbnail when page rotation changes
  useEffect(() => {
    if (!originalFile || thumbnails.length === 0) return;

    const updateRotatedThumbnails = async () => {
      const pdfDoc = await loadPdfDocument(originalFile);
      
      for (const page of pages) {
        const existingThumbnail = thumbnails.find((t) => t.pageId === page.id);
        if (!existingThumbnail) continue;
        
        // Check if rotation changed (simple check - could be optimized)
        const newDataUrl = await renderPageToDataUrl(
          pdfDoc,
          page.index + 1,
          150,
          page.rotation
        );
        
        if (newDataUrl !== existingThumbnail.dataUrl) {
          setThumbnails((prev) =>
            prev.map((t) =>
              t.pageId === page.id ? { ...t, dataUrl: newDataUrl } : t
            )
          );
        }
      }
    };

    updateRotatedThumbnails();
  }, [pages.map(p => `${p.id}-${p.rotation}`).join(',')]); // Update when any rotation changes

  const handleDragEnd = () => {
    setDraggedPageId(null);
    setDropTargetPageId(null);
  };

  const handleDrop = (event: React.DragEvent, pageId: string) => {
    event.preventDefault();
    const from = pages.findIndex((page) => page.id === draggedPageId);
    const to = pages.findIndex((page) => page.id === pageId);
    if (from !== -1 && to !== -1 && from !== to) reorderPages(from, to);
    handleDragEnd();
  };

  const handlePageSelect = (pageId: string) => {
    setSelectedPageId(pageId);
    setMobileExpanded(false);
    const toggle = mobileToggleRef.current;
    if (toggle?.getClientRects().length) toggle.focus({ preventScroll: true });
  };

  const visiblePages = pages.filter((p) => !p.deleted);

  if (pages.length === 0) {
    return null;
  }

  const pagesLabel = tr('editor.thumbnails.pages', 'Pages');
  const desktopToggleLabel = desktopCollapsed
    ? tr('editor.thumbnails.showPages', 'Show pages')
    : tr('editor.thumbnails.closeSidebar', 'Close pages sidebar');

  return (
    <aside
      aria-label={pagesLabel}
      className={`flex w-full min-w-0 shrink-0 flex-col border-b border-surface-700/50 bg-surface-900/80 lg:min-h-0 lg:border-b-0 lg:border-r ${desktopCollapsed ? 'lg:w-12' : 'lg:w-[152px]'}`}
    >
      <button
        ref={mobileToggleRef}
        type="button"
        aria-expanded={mobileExpanded}
        aria-controls="editor-page-thumbnails"
        onClick={() => setMobileExpanded(!mobileExpanded)}
        className="flex min-h-11 items-center gap-2 px-3 text-sm font-medium text-surface-200 hover:bg-surface-800 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-400 lg:hidden"
      >
        <Layers size={16} aria-hidden="true" />
        {pagesLabel}
        <span className="badge-primary" aria-hidden="true">{visiblePages.length}</span>
        <ChevronDown size={16} className={`ml-auto text-surface-400 ${mobileExpanded ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>

      <button
        type="button"
        aria-label={desktopToggleLabel}
        title={desktopToggleLabel}
        aria-expanded={!desktopCollapsed}
        aria-controls="editor-page-thumbnails"
        onClick={() => setDesktopCollapsed(!desktopCollapsed)}
        className={`hidden min-h-11 shrink-0 items-center gap-2 border-b border-surface-700/50 px-2.5 text-sm font-medium text-surface-200 hover:bg-surface-800 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-400 lg:flex ${desktopCollapsed ? 'justify-center' : ''}`}
      >
        <Layers size={16} className="shrink-0" aria-hidden="true" />
        {!desktopCollapsed && (
          <>
            <span className="min-w-0 truncate">{pagesLabel}</span>
            <span className="badge-primary" aria-hidden="true">{visiblePages.length}</span>
            <PanelLeftClose size={14} className="ml-auto shrink-0 text-surface-400" aria-hidden="true" />
          </>
        )}
      </button>

      <div
        id="editor-page-thumbnails"
        aria-busy={isLoading}
        className={`min-h-0 overflow-x-auto px-3 py-2 lg:flex-1 lg:overflow-x-hidden lg:overflow-y-auto ${mobileExpanded ? 'block' : 'hidden'} ${desktopCollapsed ? 'lg:hidden' : 'lg:block'}`}
      >
        <ul className="flex gap-2 lg:flex-col">
          {visiblePages.map((page, index) => {
            const thumbnail = thumbnails.find((item) => item.pageId === page.id);
            const isSelected = page.id === selectedPageId;
            const isDragging = draggedPageId === page.id;
            const isDropTarget = dropTargetPageId === page.id && !isDragging;
            const pageLabel = `${tr('editor.thumbnails.page', 'Page')} ${index + 1}`;

            return (
              <li key={page.id} className="w-24 shrink-0 lg:w-full">
                <button
                  type="button"
                  aria-label={pageLabel}
                  aria-current={isSelected ? 'page' : undefined}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', page.id);
                    setDraggedPageId(page.id);
                  }}
                  onDragOver={(event) => {
                    if (!draggedPageId) return;
                    event.preventDefault();
                    setDropTargetPageId(page.id);
                  }}
                  onDrop={(event) => handleDrop(event, page.id)}
                  onDragEnd={handleDragEnd}
                  onClick={() => handlePageSelect(page.id)}
                  className={`thumbnail-item w-full p-1.5 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-400 ${isSelected ? 'thumbnail-selected' : ''} ${isDragging ? 'scale-95 opacity-50' : ''} ${isDropTarget ? 'border-dashed border-primary-400' : ''}`}
                >
                  <span className="mb-1 flex items-center justify-between gap-1">
                    <span className={`min-w-0 truncate text-xs font-medium ${isSelected ? 'text-primary-300' : 'text-surface-300'}`}>
                      {pageLabel}
                    </span>
                    {page.rotation !== 0 && (
                      <span className="flex shrink-0 items-center gap-0.5 text-xs text-surface-400">
                        <RotateCw size={10} aria-hidden="true" />
                        {page.rotation}°
                      </span>
                    )}
                  </span>
                  <span className="flex h-16 items-center justify-center overflow-hidden rounded bg-surface-700/50 lg:h-24">
                    {thumbnail ? (
                      <img
                        src={thumbnail.dataUrl}
                        alt={pageLabel}
                        className="h-full max-w-full object-contain"
                        draggable={false}
                      />
                    ) : (
                      <span className="spinner text-primary-400" aria-hidden="true" />
                    )}
                  </span>
                  <GripHorizontal size={12} className="mx-auto mt-0.5 hidden text-surface-500 lg:block" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {!desktopCollapsed && (
        <p className="hidden shrink-0 border-t border-surface-700/50 p-2 text-center text-xs text-surface-400 lg:block">
          {tr('editor.thumbnails.reorderHint', 'Drag to reorder pages')}
        </p>
      )}
    </aside>
  );
}
