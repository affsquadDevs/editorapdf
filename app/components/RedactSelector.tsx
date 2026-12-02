'use client';

import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { loadPdfDocument, renderPageToDataUrl } from '../lib/pdf/pdfRender';
import { toUserMessage } from '../lib/pdf/pdfErrors';
import { X } from 'lucide-react';
import type { RedactionArea } from '../lib/pdf/redactPdf';
import { useAppTranslations } from '../i18n/TranslationProvider';

interface RedactSelectorProps {
  isOpen: boolean;
  onClose: () => void;
  pdfFile: File | null;
  onRedactionsSelected: (redactions: RedactionArea[]) => void;
  /** Areas selected in an earlier session of the modal; shown and kept when the user adds more. */
  initialRedactions?: RedactionArea[];
}

/** Smallest box (CSS px on the displayed page) that counts as a drawn area rather than a stray tap. */
const MIN_BOX_PX = 3;

export default function RedactSelector({
  isOpen,
  onClose,
  pdfFile,
  onRedactionsSelected,
  initialRedactions,
}: RedactSelectorProps) {
  const { t } = useAppTranslations();
  const tr = (key: string, fallback: string) => (t(key) === key ? fallback : t(key));
  const imageRef = useRef<HTMLImageElement>(null);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const docFileRef = useRef<File | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(initialRedactions?.[0]?.pageNumber ?? 1);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [isLoading, setIsLoading] = useState(false);
  const [pageImage, setPageImage] = useState<string | null>(null);
  const [pdfPageSize, setPdfPageSize] = useState<{ width: number; height: number } | null>(null);
  const [renderScale, setRenderScale] = useState<number | null>(null);
  const [redactions, setRedactions] = useState<RedactionArea[]>(initialRedactions ?? []);
  const [isDrawing, setIsDrawing] = useState(false);
  const [drawStart, setDrawStart] = useState<{ x: number; y: number } | null>(null);
  const [drawCurrent, setDrawCurrent] = useState<{ x: number; y: number } | null>(null);
  const [selectedRedactionId, setSelectedRedactionId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const hadInitial = (initialRedactions?.length ?? 0) > 0;

  // Load the document once per file and render the current page. Every run is cancellable so a
  // slow page that finishes after a later page change cannot overwrite the newer image (the
  // header would say "Page 3" while showing page 2, and boxes would be stored for the wrong page).
  useEffect(() => {
    if (!isOpen || !pdfFile) return;
    let cancelled = false;

    const loadAndRender = async () => {
      setIsLoading(true);
      setLoadError(null);
      try {
        let doc = docRef.current;
        if (!doc || docFileRef.current !== pdfFile) {
          doc = await loadPdfDocument(pdfFile);
          if (cancelled) {
            doc.destroy();
            return;
          }
          docRef.current?.destroy();
          docRef.current = doc;
          docFileRef.current = pdfFile;
        }
        const pageCount = doc.numPages;
        setTotalPages(pageCount);
        const pageNo = Math.min(Math.max(1, currentPage), pageCount);
        if (pageNo !== currentPage) {
          setCurrentPage(pageNo); // re-runs this effect with a valid page
          return;
        }

        const page = await doc.getPage(pageNo);
        const viewport = page.getViewport({ scale: 1 });
        const maxWidth = 1200;
        const dataUrl = await renderPageToDataUrl(doc, pageNo, maxWidth, 0);
        if (cancelled) return;
        setPdfPageSize({ width: viewport.width, height: viewport.height });
        setRenderScale(maxWidth / viewport.width);
        setPageImage(dataUrl);
      } catch (error) {
        if (cancelled) return;
        setLoadError(toUserMessage(error, tr('tools.view.redactSelector.failedLoadPdf', 'Failed to load PDF')));
        setPageImage(null);
        setPdfPageSize(null);
        setRenderScale(null);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    loadAndRender();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, pdfFile, currentPage]);

  useEffect(
    () => () => {
      docRef.current?.destroy();
      docRef.current = null;
      docFileRef.current = null;
    },
    [],
  );

  // Filter redactions for current page
  const currentPageRedactions = redactions.filter(r => r.pageNumber === currentPage);

  // Calculate displayed image area (accounting for object-fit: contain)
  const getDisplayArea = (img: HTMLImageElement, rect: DOMRect) => {
    if (!img.naturalWidth || !img.naturalHeight) {
      return { width: rect.width, height: rect.height, offsetX: 0, offsetY: 0 };
    }

    const imgAspect = img.naturalWidth / img.naturalHeight;
    const rectAspect = rect.width / rect.height;

    if (imgAspect > rectAspect) {
      const width = rect.width;
      const height = rect.width / imgAspect;
      return {
        width,
        height,
        offsetX: 0,
        offsetY: (rect.height - height) / 2,
      };
    } else {
      const width = rect.height * imgAspect;
      const height = rect.height;
      return {
        width,
        height,
        offsetX: (rect.width - width) / 2,
        offsetY: 0,
      };
    }
  };

  /** Displayed size of the page image in CSS px (null until the image is ready). */
  const getDisplaySize = (): { width: number; height: number } | null => {
    const img = imageRef.current;
    if (!img || !img.complete || img.naturalWidth === 0) return null;
    const display = getDisplayArea(img, img.getBoundingClientRect());
    return { width: display.width, height: display.height };
  };

  // Convert a pointer position to normalized coordinates (0-1). Outside the page: null, or the
  // nearest page edge when `clamp` is set (needed while dragging with pointer capture so boxes
  // can reach the page border).
  const clickToNormalized = (clientX: number, clientY: number, clamp = false): { x: number; y: number } | null => {
    const img = imageRef.current;
    if (!img || !img.complete || !pdfPageSize || !renderScale || img.naturalWidth === 0) return null;

    const rect = img.getBoundingClientRect();
    const display = getDisplayArea(img, rect);

    let clickX = clientX - rect.left - display.offsetX;
    let clickY = clientY - rect.top - display.offsetY;

    if (clickX < 0 || clickX > display.width || clickY < 0 || clickY > display.height) {
      if (!clamp) return null;
      clickX = Math.max(0, Math.min(display.width, clickX));
      clickY = Math.max(0, Math.min(display.height, clickY));
    }

    const displayToRenderedX = img.naturalWidth / display.width;
    const displayToRenderedY = img.naturalHeight / display.height;
    const renderedX = clickX * displayToRenderedX;
    const renderedY = clickY * displayToRenderedY;

    const pdfScale = img.naturalWidth / pdfPageSize.width;
    const pdfX = renderedX / pdfScale;
    const pdfY = renderedY / pdfScale;

    const x = Math.max(0, Math.min(1, pdfX / pdfPageSize.width));
    const y = Math.max(0, Math.min(1, pdfY / pdfPageSize.height));

    return { x, y };
  };

  // Convert normalized coordinates to pixel position for display
  const normalizedToPixel = (normalized: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } | null => {
    const img = imageRef.current;
    if (!img || !img.complete || !pdfPageSize || !renderScale || img.naturalWidth === 0) {
      return null;
    }

    const rect = img.getBoundingClientRect();
    const display = getDisplayArea(img, rect);

    const pdfX = normalized.x * pdfPageSize.width;
    const pdfY = normalized.y * pdfPageSize.height;
    const pdfWidth = normalized.width * pdfPageSize.width;
    const pdfHeight = normalized.height * pdfPageSize.height;

    const pdfScale = img.naturalWidth / pdfPageSize.width;
    const renderedX = pdfX * pdfScale;
    const renderedY = pdfY * pdfScale;
    const renderedWidth = pdfWidth * pdfScale;
    const renderedHeight = pdfHeight * pdfScale;

    const renderedToDisplayX = display.width / img.naturalWidth;
    const renderedToDisplayY = display.height / img.naturalHeight;
    const pixelX = display.offsetX + renderedX * renderedToDisplayX;
    const pixelY = display.offsetY + renderedY * renderedToDisplayY;
    const pixelWidth = renderedWidth * renderedToDisplayX;
    const pixelHeight = renderedHeight * renderedToDisplayY;

    return { x: pixelX, y: pixelY, width: pixelWidth, height: pixelHeight };
  };

  // Pointer events cover mouse, pen and touch; capture keeps the drag on the image even when the
  // pointer crosses an existing box overlay or leaves the page.
  const handlePointerDown = (e: React.PointerEvent<HTMLImageElement>) => {
    if (e.button !== 0) return;

    const normalized = clickToNormalized(e.clientX, e.clientY);
    if (normalized) {
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* capture is best effort */
      }
      setIsDrawing(true);
      setDrawStart(normalized);
      setDrawCurrent(normalized);
      setSelectedRedactionId(null);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLImageElement>) => {
    if (isDrawing && drawStart) {
      const normalized = clickToNormalized(e.clientX, e.clientY, true);
      if (normalized) {
        setDrawCurrent(normalized);
      }
    }
  };

  const finishDrawing = () => {
    if (isDrawing && drawStart && drawCurrent) {
      const x = Math.min(drawStart.x, drawCurrent.x);
      const y = Math.min(drawStart.y, drawCurrent.y);
      const width = Math.abs(drawCurrent.x - drawStart.x);
      const height = Math.abs(drawCurrent.y - drawStart.y);

      // Ignore stray taps, but keep tight boxes around small print: the threshold is a few
      // screen pixels, not a share of the page.
      const display = getDisplaySize();
      const pxWidth = display ? width * display.width : 0;
      const pxHeight = display ? height * display.height : 0;
      if (pxWidth >= MIN_BOX_PX && pxHeight >= MIN_BOX_PX) {
        const newRedaction: RedactionArea = {
          pageNumber: currentPage,
          x,
          y,
          width,
          height,
        };
        setRedactions([...redactions, newRedaction]);
      }
    }
    setIsDrawing(false);
    setDrawStart(null);
    setDrawCurrent(null);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLImageElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    finishDrawing();
  };

  // Delete redaction
  const handleDeleteRedaction = (index: number) => {
    const pageRedactions = redactions.filter(r => r.pageNumber === currentPage);
    const globalIndex = redactions.findIndex(r =>
      r.pageNumber === currentPage &&
      r.x === pageRedactions[index].x &&
      r.y === pageRedactions[index].y
    );
    if (globalIndex !== -1) {
      setRedactions(redactions.filter((_, i) => i !== globalIndex));
    }
  };

  // Delete all redactions on current page
  const handleClearPage = () => {
    setRedactions(redactions.filter(r => r.pageNumber !== currentPage));
  };

  // Delete all redactions
  const handleClearAll = () => {
    setRedactions([]);
  };

  // An empty selection may be applied when the modal was opened with existing areas: that is how
  // the user removes them all.
  const canConfirm = redactions.length > 0 || hadInitial;

  const handleConfirm = () => {
    if (canConfirm) {
      onRedactionsSelected(redactions);
      onClose();
    }
  };

  const goToPage = (pageNo: number) => {
    if (isLoading || pageNo < 1 || pageNo > totalPages || pageNo === currentPage) return;
    setCurrentPage(pageNo);
    setIsDrawing(false);
    setDrawStart(null);
    setDrawCurrent(null);
  };

  const handlePrevPage = () => goToPage(currentPage - 1);
  const handleNextPage = () => goToPage(currentPage + 1);

  // Calculate drawing rectangle for preview
  const getDrawingRect = () => {
    if (!drawStart || !drawCurrent) return null;

    const x = Math.min(drawStart.x, drawCurrent.x);
    const y = Math.min(drawStart.y, drawCurrent.y);
    const width = Math.abs(drawCurrent.x - drawStart.x);
    const height = Math.abs(drawCurrent.y - drawStart.y);

    return normalizedToPixel({ x, y, width, height });
  };

  if (!isOpen || !pdfFile) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
      <div className="relative max-w-5xl max-h-[95vh] w-full bg-surface-900 rounded-xl border border-surface-700 shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-surface-700/50 bg-surface-800/50">
          <div>
            <h3 className="text-lg font-semibold text-surface-200">
              {tr('tools.view.redactSelector.title', 'Redact PDF')}
            </h3>
            <p className="text-xs text-surface-400 mt-0.5">
              {tr('tools.view.redactSelector.subtitle', 'Click and drag to select areas to redact (black out)')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-surface-700/50 text-surface-400 hover:text-surface-200 transition-colors"
            aria-label={tr('tools.view.redactSelector.close', 'Close')}
          >
            <X size={20} strokeWidth={2} />
          </button>
        </div>

        {/* Page Navigation */}
        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-4 p-3 border-b border-surface-700/50 bg-surface-800/30">
            <button
              type="button"
              onClick={handlePrevPage}
              disabled={currentPage === 1 || isLoading}
              className="px-4 py-2 rounded-lg bg-surface-700/30 hover:bg-surface-700/50 text-surface-300 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm font-medium"
            >
              {tr('tools.view.redactSelector.previous', 'Previous')}
            </button>
            <span className="text-sm text-surface-300 font-medium">
              {tr('tools.view.redactSelector.page', 'Page')} {currentPage} {tr('tools.view.redactSelector.of', 'of')} {totalPages} ({currentPageRedactions.length} {tr('tools.view.redactSelector.redactions', 'redactions')})
            </span>
            <button
              type="button"
              onClick={handleNextPage}
              disabled={currentPage === totalPages || isLoading}
              className="px-4 py-2 rounded-lg bg-surface-700/30 hover:bg-surface-700/50 text-surface-300 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm font-medium"
            >
              {tr('tools.view.redactSelector.next', 'Next')}
            </button>
          </div>
        )}

        {/* Image Container */}
        <div className="flex-1 overflow-auto p-6 bg-surface-900 flex items-center justify-center min-h-[400px]">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center py-20">
              <div className="w-8 h-8 border-3 border-error-500/30 border-t-error-500 rounded-full animate-spin mb-4" />
              <p className="text-sm text-surface-400">{tr('tools.view.redactSelector.loadingPage', 'Loading page...')}</p>
            </div>
          ) : loadError ? (
            <div className="flex flex-col items-center justify-center py-20">
              <p className="text-sm text-surface-400 mb-2">{tr('tools.view.redactSelector.failedLoadPdf', 'Failed to load PDF')}</p>
              <p className="text-xs text-surface-500">{loadError}</p>
            </div>
          ) : pageImage ? (
            <div className="relative inline-block">
              <img
                ref={imageRef}
                src={pageImage}
                alt={`${tr('tools.view.redactSelector.page', 'Page')} ${currentPage}`}
                className="max-w-full max-h-[calc(95vh-200px)] object-contain rounded-lg shadow-lg cursor-crosshair"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                draggable={false}
                style={{ touchAction: 'none', display: 'block', userSelect: 'none', WebkitUserSelect: 'none' }}
              />

              {/* Drawing preview */}
              {getDrawingRect() && (
                <div
                  style={{
                    position: 'absolute',
                    left: `${getDrawingRect()!.x}px`,
                    top: `${getDrawingRect()!.y}px`,
                    width: `${getDrawingRect()!.width}px`,
                    height: `${getDrawingRect()!.height}px`,
                    backgroundColor: 'rgba(0, 0, 0, 0.5)',
                    border: '2px dashed #ef4444',
                    pointerEvents: 'none',
                    zIndex: 20,
                  }}
                />
              )}

              {/* Redaction previews */}
              {currentPageRedactions.map((redaction, index) => {
                const rect = normalizedToPixel(redaction);
                if (!rect) return null;

                return (
                  <div
                    key={`${redaction.pageNumber}-${redaction.x}-${redaction.y}-${index}`}
                    style={{
                      position: 'absolute',
                      left: `${rect.x}px`,
                      top: `${rect.y}px`,
                      width: `${rect.width}px`,
                      height: `${rect.height}px`,
                      backgroundColor: 'rgba(0, 0, 0, 0.7)',
                      border: selectedRedactionId === `${index}` ? '2px solid #ef4444' : '1px solid #666',
                      cursor: 'pointer',
                      zIndex: 10,
                      pointerEvents: isDrawing ? 'none' : 'auto',
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedRedactionId(`${index}`);
                    }}
                  >
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteRedaction(index);
                      }}
                      className="absolute -top-2 -right-2 w-6 h-6 bg-error-500 rounded-full flex items-center justify-center text-white hover:bg-error-600 transition-colors z-30"
                      title={tr('tools.view.redactSelector.deleteRedaction', 'Delete redaction')}
                    >
                      <X size={12} strokeWidth={2} />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-20">
              <p className="text-sm text-surface-400">{tr('tools.view.redactSelector.noPdf', 'No PDF loaded')}</p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between p-4 border-t border-surface-700/50 bg-surface-800/50">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleClearPage}
              disabled={currentPageRedactions.length === 0}
              className="px-3 py-1.5 rounded-lg bg-surface-700/30 hover:bg-surface-700/50 text-surface-300 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-xs font-medium"
            >
              {tr('tools.view.redactSelector.clearPage', 'Clear Page')}
            </button>
            <button
              type="button"
              onClick={handleClearAll}
              disabled={redactions.length === 0}
              className="px-3 py-1.5 rounded-lg bg-surface-700/30 hover:bg-surface-700/50 text-surface-300 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-xs font-medium"
            >
              {tr('tools.view.redactSelector.clearAll', 'Clear All')}
            </button>
            <span className="text-xs text-surface-400">
              {tr('tools.view.redactSelector.total', 'Total')}: {redactions.length} {redactions.length !== 1 ? tr('tools.view.redactSelector.redactions', 'redactions') : tr('tools.view.redactSelector.redaction', 'redaction')}
            </span>
          </div>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg bg-surface-700/30 hover:bg-surface-700/50 text-surface-300 transition-colors text-sm font-medium"
            >
              {tr('tools.view.redactSelector.cancel', 'Cancel')}
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={!canConfirm}
              className="px-4 py-2 rounded-lg bg-error-500 hover:bg-error-600 text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm font-medium"
            >
              {tr('tools.view.redactSelector.apply', 'Apply Redaction')} ({redactions.length})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
