'use client';

import { useEffect, useRef, useState } from 'react';
import { Maximize, MoveHorizontal } from 'lucide-react';
import { usePdfStore } from '../store/pdfStore';
import { loadPdfDocument, renderPageToCanvas } from '../lib/pdf/pdfRender';
import AdvancedOverlayLayer from './AdvancedOverlayLayer';
import { useAppTranslations } from '../i18n/TranslationProvider';

export default function PdfViewer() {
  const { t } = useAppTranslations();
  const tr = (key: string, fallback: string) => (t(key) === key ? fallback : t(key));
  const { pages, selectedPageId, originalFile, zoom, zoomMode, setSelectedPageId, setZoom } = usePdfStore();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [inspectorHost, setInspectorHost] = useState<HTMLDivElement | null>(null);
  const [isRendering, setIsRendering] = useState(false);

  const selectedPage = pages.find((p) => p.id === selectedPageId);
  const pageIndex = selectedPage?.index;
  const pageRotation = selectedPage?.rotation ?? 0;
  const activePages = pages.filter((p) => !p.deleted);
  const quarterTurn = Math.abs(pageRotation) % 180 === 90;
  const pageWidth = (quarterTurn ? selectedPage?.height : selectedPage?.width) ?? 0;
  const pageHeight = (quarterTurn ? selectedPage?.width : selectedPage?.height) ?? 0;

  useEffect(() => {
    const viewport = viewportRef.current;
    if (zoomMode !== 'auto' || !viewport || !pageWidth) return;
    const observer = new ResizeObserver(([entry]) => {
      const availableWidth = entry.contentRect.width;
      if (availableWidth > 0) setZoom(Math.min(1, availableWidth / pageWidth), 'auto');
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [pageWidth, setZoom, zoomMode]);

  // Navigate to next non-deleted page if current page is deleted
  useEffect(() => {
    if (selectedPage?.deleted && activePages.length > 0) {
      setSelectedPageId(activePages[0].id);
    }
  }, [selectedPage?.deleted, activePages, setSelectedPageId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!originalFile || pageIndex === undefined || !canvas) return;

    let active = true;

    const renderPage = async () => {
      setIsRendering(true);
      try {
        const pdfDoc = await loadPdfDocument(originalFile);
        try {
          if (!active) return;
          const nextCanvas = document.createElement('canvas');
          await renderPageToCanvas(pdfDoc, pageIndex + 1, nextCanvas, zoom, pageRotation);
          if (!active) return;
          canvas.width = nextCanvas.width;
          canvas.height = nextCanvas.height;
          canvas.getContext('2d')?.drawImage(nextCanvas, 0, 0);
        } finally {
          await pdfDoc.destroy();
        }
      } catch (err) {
        if (active) console.error('Error rendering page:', err);
      } finally {
        if (active) setIsRendering(false);
      }
    };

    void renderPage();
    return () => { active = false; };
  }, [originalFile, pageIndex, pageRotation, zoom]);

  const handlePrevPage = () => {
    if (!selectedPage) return;
    const currentIndex = activePages.findIndex((p) => p.id === selectedPageId);
    if (currentIndex > 0) {
      setSelectedPageId(activePages[currentIndex - 1].id);
    }
  };

  const handleNextPage = () => {
    if (!selectedPage) return;
    const currentIndex = activePages.findIndex((p) => p.id === selectedPageId);
    if (currentIndex < activePages.length - 1) {
      setSelectedPageId(activePages[currentIndex + 1].id);
    }
  };

  const handlePageJump = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const pageId = e.target.value;
    setSelectedPageId(pageId);
  };

  const fitPage = (includeHeight: boolean) => {
    const viewport = viewportRef.current;
    if (!viewport || !pageWidth || !pageHeight) return;
    const padding = window.getComputedStyle(viewport);
    const width = viewport.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight);
    const height = viewport.clientHeight - parseFloat(padding.paddingTop) - parseFloat(padding.paddingBottom);
    setZoom(includeHeight ? Math.min(width / pageWidth, height / pageHeight) : width / pageWidth);
    viewport.scrollTo(0, 0);
  };

  if (!selectedPage || activePages.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center bg-surface-900/50">
        <div className="text-center">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-surface-800 flex items-center justify-center">
            <svg className="w-8 h-8 text-surface-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
            </svg>
          </div>
          <p className="text-surface-400">{tr('editor.viewer.noPages', 'No pages to display')}</p>
        </div>
      </div>
    );
  }

  const currentPageNumber = activePages.findIndex((p) => p.id === selectedPageId) + 1;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-900/30">
      {/* Pagination Controls */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-surface-700/70 bg-surface-900/75 px-2 py-1.5 sm:px-4">
        <div className="flex items-center gap-1 sm:gap-2">
          {/* Previous Button */}
          <button
            onClick={handlePrevPage}
            disabled={currentPageNumber === 1}
            className="btn-icon-sm btn-ghost"
            title={tr('editor.viewer.previousPage', 'Previous page')}
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
            </svg>
          </button>

          {/* Page Selector */}
          <div className="flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1 sm:py-1.5 rounded-xl bg-surface-800/50">
            <span className="text-xs text-surface-400 font-medium hidden sm:inline">{tr('editor.viewer.page', 'Page')}</span>
            <select
              aria-label={tr('editor.viewer.page', 'Page')}
              value={selectedPageId || ''}
              onChange={handlePageJump}
              className="bg-transparent text-xs sm:text-sm font-medium text-surface-100 focus:outline-none cursor-pointer appearance-none text-center min-w-[2rem] sm:min-w-[2.5rem] pr-1"
            >
              {activePages.map((page, index) => (
                <option key={page.id} value={page.id} className="bg-surface-800 text-surface-100">
                  {index + 1}
                </option>
              ))}
            </select>
            <span className="text-xs text-surface-500">/</span>
            <span className="text-xs sm:text-sm font-medium text-surface-300">{activePages.length}</span>
          </div>

          {/* Next Button */}
          <button
            onClick={handleNextPage}
            disabled={currentPageNumber === activePages.length}
            className="btn-icon-sm btn-ghost"
            title={tr('editor.viewer.nextPage', 'Next page')}
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
            </svg>
          </button>

          {/* Keyboard Hint */}
          <div className="ml-2 hidden items-center gap-1 text-xs text-surface-500 xl:flex">
            <kbd className="px-1.5 py-0.5 rounded bg-surface-700 text-surface-400 font-mono">←</kbd>
            <kbd className="px-1.5 py-0.5 rounded bg-surface-700 text-surface-400 font-mono">→</kbd>
            <span className="ml-1">{tr('editor.viewer.navigateHint', 'to navigate')}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" title={tr('editor.viewer.fitPage', 'Fit page')} aria-label={tr('editor.viewer.fitPage', 'Fit page')} onClick={() => fitPage(true)} className="btn-icon-sm btn-ghost">
            <Maximize size={17} aria-hidden="true" />
          </button>
          <button type="button" title={tr('editor.viewer.fitWidth', 'Fit width')} aria-label={tr('editor.viewer.fitWidth', 'Fit width')} onClick={() => fitPage(false)} className="btn-icon-sm btn-ghost">
            <MoveHorizontal size={17} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
        <div ref={viewportRef} className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-3 sm:p-5 lg:p-6">
          <div className={`relative mx-auto w-fit ${zoomMode === 'auto' ? 'max-w-full' : ''}`}>
            {/* Loading Overlay */}
            {isRendering && (
              <div className="absolute inset-0 z-30 flex items-center justify-center rounded-lg bg-surface-900/80 backdrop-blur-sm" role="status">
                <div className="flex flex-col items-center gap-3">
                  <div className="spinner-lg text-primary-400" />
                  <span className="text-sm text-surface-300">{tr('editor.viewer.rendering', 'Rendering page...')}</span>
                </div>
              </div>
            )}
            
            {/* PDF Canvas */}
            <canvas
              ref={canvasRef}
              className={`pdf-canvas-container block h-auto ${zoomMode === 'auto' ? 'max-w-full' : 'max-w-none'}`}
            />
            
            {/* Advanced Overlay Layer */}
            {selectedPage && (
              <AdvancedOverlayLayer
                key={selectedPage.id}
                pageId={selectedPage.id}
                pageWidth={pageWidth}
                pageHeight={pageHeight}
                zoom={zoom}
                inspectorHost={inspectorHost}
              />
            )}
          </div>
        </div>
        <aside aria-label={tr('editor.inspector.title', 'Object properties')} className="max-h-[45%] shrink-0 overflow-auto overscroll-contain bg-surface-900/90 lg:max-h-none lg:w-72 lg:border-l lg:border-surface-700/70">
          <div ref={setInspectorHost} className="peer" />
          <div className="hidden space-y-2 p-4 lg:peer-empty:block">
            <h2 className="text-sm font-semibold text-surface-100">{tr('editor.inspector.title', 'Object properties')}</h2>
            <p className="text-sm leading-relaxed text-surface-400">{tr('editor.editToolbar.instruction.none', 'Click to select and edit items')}</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
