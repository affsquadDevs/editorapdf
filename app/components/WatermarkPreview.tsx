'use client';

import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { loadPdfDocument, renderPageToDataUrl } from '../lib/pdf/pdfRender';
import { toUserMessage } from '../lib/pdf/pdfErrors';
import { X, Move, Info, Copy } from 'lucide-react';
import {
  resolveWatermarkCentre,
  DEFAULT_WATERMARK_COLOR,
  DEFAULT_WATERMARK_FONT_SIZE,
  DEFAULT_WATERMARK_IMAGE_SCALE,
  type WatermarkConfig,
} from '../lib/pdf/addWatermark';
import { useAppTranslations } from '../i18n/TranslationProvider';

interface WatermarkPreviewProps {
  isOpen: boolean;
  onClose: () => void;
  pdfFile: File | null;
  watermarks: WatermarkConfig[];
  onWatermarksUpdate: (watermarks: WatermarkConfig[]) => void;
  currentPage?: number;
}

const I18N = 'tools.settings.add-watermark.preview';

const QUICK_COLORS: Array<{ key: string; name: string; r: number; g: number; b: number }> = [
  { key: 'gray', name: 'Gray', r: 0.7, g: 0.7, b: 0.7 },
  { key: 'white', name: 'White', r: 1, g: 1, b: 1 },
  { key: 'black', name: 'Black', r: 0, g: 0, b: 0 },
  { key: 'red', name: 'Red', r: 1, g: 0, b: 0 },
  { key: 'blue', name: 'Blue', r: 0, g: 0, b: 1 },
  { key: 'green', name: 'Green', r: 0, g: 1, b: 0 },
  { key: 'yellow', name: 'Yellow', r: 1, g: 1, b: 0 },
  { key: 'magenta', name: 'Magenta', r: 1, g: 0, b: 1 },
  { key: 'cyan', name: 'Cyan', r: 0, g: 1, b: 1 },
  { key: 'orange', name: 'Orange', r: 1, g: 0.5, b: 0 },
];

const RANGE_INPUT_CLASS =
  'flex-1 h-2 bg-surface-700 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary-500 [&::-webkit-slider-thumb]:shadow-lg [&::-webkit-slider-thumb]:shadow-primary-500/30 [&::-webkit-slider-thumb]:cursor-pointer';
const NUMBER_INPUT_CLASS =
  'w-20 px-3 py-2 bg-surface-700/50 border border-surface-600 rounded-xl text-sm text-surface-100 font-mono focus:outline-none focus:ring-2 focus:ring-primary-500/50 focus:border-primary-500 transition-all';
// Full literal class strings: Tailwind only emits classes it can see in the source.
const CHANNEL_SLIDER_CLASS = {
  r: 'flex-1 h-2 bg-gradient-to-r from-black to-red-500 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-red-500 [&::-webkit-slider-thumb]:shadow-lg [&::-webkit-slider-thumb]:shadow-red-500/50 [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white',
  g: 'flex-1 h-2 bg-gradient-to-r from-black to-green-500 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-green-500 [&::-webkit-slider-thumb]:shadow-lg [&::-webkit-slider-thumb]:shadow-green-500/50 [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white',
  b: 'flex-1 h-2 bg-gradient-to-r from-black to-blue-500 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-blue-500 [&::-webkit-slider-thumb]:shadow-lg [&::-webkit-slider-thumb]:shadow-blue-500/50 [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white',
} as const;
const SMALL_NUMBER_INPUT_CLASS =
  'w-16 px-2 py-1.5 bg-surface-700/50 border border-surface-600 rounded-lg text-xs text-surface-100 font-mono focus:outline-none focus:ring-2 focus:ring-primary-500/50 focus:border-primary-500 transition-all';

function channel(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function colorOf(watermark: WatermarkConfig): { r: number; g: number; b: number } {
  return {
    r: channel(watermark.color?.r, DEFAULT_WATERMARK_COLOR.r),
    g: channel(watermark.color?.g, DEFAULT_WATERMARK_COLOR.g),
    b: channel(watermark.color?.b, DEFAULT_WATERMARK_COLOR.b),
  };
}

const cssRgb = (c: { r: number; g: number; b: number }) =>
  `rgb(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)})`;
const hexOf = (c: { r: number; g: number; b: number }) =>
  [c.r, c.g, c.b].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');

/**
 * A controlled number box that lets the user type freely: every keystroke is kept as a draft,
 * values inside min..max are applied at once, and the field is clamped on blur / Enter (a
 * controlled input that rejects "2" can never receive "20").
 */
function NumberField({
  value,
  min,
  max,
  onCommit,
  className,
}: {
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
  className: string;
}) {
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(String(value));
  }, [value, focused]);

  const commit = (raw: string) => {
    const parsed = parseInt(raw, 10);
    if (Number.isNaN(parsed)) {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    setDraft(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };

  return (
    <input
      type="number"
      min={min}
      max={max}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        const parsed = parseInt(e.target.value, 10);
        if (!Number.isNaN(parsed) && parsed >= min && parsed <= max && parsed !== value) onCommit(parsed);
      }}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        setFocused(false);
        commit(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit((e.target as HTMLInputElement).value);
      }}
      className={className}
    />
  );
}

export default function WatermarkPreview({
  isOpen,
  onClose,
  pdfFile,
  watermarks,
  onWatermarksUpdate,
  currentPage: initialPage,
}: WatermarkPreviewProps) {
  const { t } = useAppTranslations();
  const tr = (key: string, fallback: string) => {
    const full = `${I18N}.${key}`;
    const value = t(full);
    return value === full ? fallback : value;
  };

  const imageRef = useRef<HTMLImageElement>(null);
  const overlayRefs = useRef(new Map<string, HTMLElement>());
  const [currentPage, setCurrentPage] = useState<number>(initialPage || 1);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [isLoading, setIsLoading] = useState(false);
  const [pageImage, setPageImage] = useState<string | null>(null);
  // Size of the displayed page in points (pdf.js viewport at scale 1: CropBox + /Rotate applied).
  const [pdfPageSize, setPdfPageSize] = useState<{ width: number; height: number } | null>(null);
  // Width of the <img> as laid out, in CSS px; 0 until the image has loaded. Positions never
  // depend on it (they are percentages), only font/image sizes do.
  const [displayWidth, setDisplayWidth] = useState(0);
  const [overlaySizes, setOverlaySizes] = useState<Map<string, { width: number; height: number }>>(new Map());
  const overlaySizesRef = useRef(overlaySizes);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draggingWatermark, setDraggingWatermark] = useState<string | null>(null);
  const [previewPositions, setPreviewPositions] = useState<Map<string, { x: number; y: number }>>(new Map());
  const [selectedWatermarkId, setSelectedWatermarkId] = useState<string | null>(null);
  const throttleRef = useRef<number>(0);
  const [imageDimensions, setImageDimensions] = useState<Map<string, { width: number; height: number }>>(new Map());

  // Load and render PDF page
  useEffect(() => {
    if (!isOpen || !pdfFile) return;
    let cancelled = false;

    const loadAndRender = async () => {
      setIsLoading(true);
      setLoadError(null);
      setDisplayWidth(0);
      try {
        const pdfDoc = await loadPdfDocument(pdfFile);
        const pageCount = pdfDoc.numPages;
        if (cancelled) return;
        setTotalPages(pageCount);

        const pageNum = initialPage || currentPage;
        const pageToRender = pageNum > pageCount || pageNum < 1 ? 1 : pageNum;
        setCurrentPage(pageToRender);

        const page = await pdfDoc.getPage(pageToRender);
        const viewport = page.getViewport({ scale: 1 });
        const maxWidth = 1200;
        const dataUrl = await renderPageToDataUrl(pdfDoc, pageToRender, maxWidth, 0);
        if (cancelled) return;
        setPdfPageSize({ width: viewport.width, height: viewport.height });
        setPageImage(dataUrl);
      } catch (error) {
        if (cancelled) return;
        console.error('Error loading/rendering PDF:', error);
        setLoadError(toUserMessage(error, error instanceof Error ? error.message : 'Failed to load PDF'));
        setPageImage(null);
        setPdfPageSize(null);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    loadAndRender();
    return () => {
      cancelled = true;
    };
  }, [isOpen, pdfFile, currentPage, initialPage]);

  // Load image dimensions for image watermarks
  useEffect(() => {
    const loadImageDimensions = async () => {
      const newDimensions = new Map<string, { width: number; height: number }>();

      for (const watermark of watermarks) {
        if (watermark.type === 'image' && watermark.imageDataUrl) {
          try {
            const img = new Image();
            await new Promise((resolve, reject) => {
              img.onload = resolve;
              img.onerror = reject;
              img.src = watermark.imageDataUrl!;
            });
            newDimensions.set(watermark.id, { width: img.width, height: img.height });
          } catch (error) {
            console.error(`Failed to load image for watermark ${watermark.id}:`, error);
          }
        }
      }

      setImageDimensions(newDimensions);
    };

    if (isOpen && watermarks.length > 0) {
      loadImageDimensions();
    }
  }, [isOpen, watermarks]);

  // Keep displayWidth in sync with the laid-out <img>: load, window resize, panel resize.
  const syncDisplayWidth = useCallback(() => {
    const img = imageRef.current;
    if (!img || !img.complete || img.naturalWidth === 0) return;
    const width = img.getBoundingClientRect().width;
    if (width > 0) setDisplayWidth((prev) => (Math.abs(prev - width) < 0.5 ? prev : width));
  }, []);

  useLayoutEffect(() => {
    syncDisplayWidth();
    const img = imageRef.current;
    if (!img || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => syncDisplayWidth());
    observer.observe(img);
    return () => observer.disconnect();
  }, [pageImage, syncDisplayWidth]);

  // CSS px per PDF point of the displayed page (0 while the image is not laid out yet).
  const scale = pdfPageSize && displayWidth > 0 ? displayWidth / pdfPageSize.width : 0;

  // Measure the overlays (offsetWidth/Height ignore the CSS rotation) so corner presets can be
  // clamped onto the page exactly like the lib does with the font metrics.
  useLayoutEffect(() => {
    let changed = false;
    const next = new Map(overlaySizesRef.current);
    const seen = new Set<string>();
    overlayRefs.current.forEach((el, id) => {
      seen.add(id);
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      const prev = next.get(id);
      if (!prev || Math.abs(prev.width - width) > 0.5 || Math.abs(prev.height - height) > 0.5) {
        next.set(id, { width, height });
        changed = true;
      }
    });
    next.forEach((_, id) => {
      if (!seen.has(id)) {
        next.delete(id);
        changed = true;
      }
    });
    if (changed) {
      overlaySizesRef.current = next;
      setOverlaySizes(next);
    }
  }, [watermarks, scale, pageImage]);

  // Convert pixel coordinates (relative to the page image) to normalised PDF coordinates
  // (x from the left, y from the BOTTOM - what the lib's customX/customY expect).
  const pixelToPdf = (pixelX: number, pixelY: number): { x: number; y: number } => {
    const img = imageRef.current;
    if (!img) return { x: 0.5, y: 0.5 };
    const rect = img.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return { x: 0.5, y: 0.5 };
    return {
      x: Math.max(0, Math.min(1, pixelX / rect.width)),
      y: Math.max(0, Math.min(1, 1 - pixelY / rect.height)),
    };
  };

  /** Unrotated size of a watermark in page points, from the measured overlay or the known image size. */
  const boxSizeInPoints = (watermark: WatermarkConfig): { width: number; height: number } => {
    if (watermark.type === 'image') {
      const dims = imageDimensions.get(watermark.id);
      const s = watermark.scale || DEFAULT_WATERMARK_IMAGE_SCALE;
      if (dims) return { width: dims.width * s, height: dims.height * s };
      return { width: 0, height: 0 };
    }
    const fontSize = watermark.fontSize || DEFAULT_WATERMARK_FONT_SIZE;
    const measured = overlaySizes.get(watermark.id);
    if (measured && scale > 0) return { width: measured.width / scale, height: measured.height / scale };
    // Before the first measurement: a rough Helvetica-like estimate keeps the clamp sensible.
    return { width: 0.6 * fontSize * (watermark.text || '').length, height: fontSize };
  };

  /** Centre of a watermark as fractions of the displayed page (x from the left, y from the TOP). */
  const overlayCentre = (watermark: WatermarkConfig): { x: number; y: number } => {
    if (!pdfPageSize) return { x: 0.5, y: 0.5 };
    const dragPos = draggingWatermark === watermark.id ? previewPositions.get(watermark.id) : undefined;
    const placement = dragPos
      ? { position: 'custom' as const, customX: dragPos.x, customY: dragPos.y, rotation: watermark.rotation }
      : watermark;
    const box = boxSizeInPoints(watermark);
    const centre = resolveWatermarkCentre(pdfPageSize.width, pdfPageSize.height, placement, box.width, box.height);
    return { x: centre.x / pdfPageSize.width, y: centre.y / pdfPageSize.height };
  };

  const handleMouseDown = (e: React.MouseEvent, watermarkId: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (!imageRef.current) return;
    // A plain click must not turn a preset into a custom position: nothing is committed until the mouse moves.
    setPreviewPositions(new Map());
    setDraggingWatermark(watermarkId);
  };

  // Document-level drag handlers: the overlay re-renders under a fast-moving cursor, so element
  // mouseleave/mouseup events are not reliable while the button is held.
  useEffect(() => {
    if (!draggingWatermark) return;

    const handleGlobalMouseMove = (e: MouseEvent) => {
      if (!imageRef.current) return;

      const rect = imageRef.current.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      if (x < 0 || y < 0 || x > rect.width || y > rect.height) {
        return;
      }

      const pdfPos = pixelToPdf(x, y);

      setPreviewPositions((prev) => {
        const newMap = new Map(prev);
        newMap.set(draggingWatermark, pdfPos);
        return newMap;
      });

      // Throttle actual state update to reduce re-renders
      const now = Date.now();
      if (now - throttleRef.current >= 50) {
        onWatermarksUpdate(
          watermarks.map((w) =>
            w.id === draggingWatermark ? { ...w, position: 'custom' as const, customX: pdfPos.x, customY: pdfPos.y } : w,
          ),
        );
        throttleRef.current = now;
      }
    };

    const handleGlobalMouseUp = () => {
      const finalPos = previewPositions.get(draggingWatermark);
      if (finalPos) {
        onWatermarksUpdate(
          watermarks.map((w) =>
            w.id === draggingWatermark ? { ...w, position: 'custom' as const, customX: finalPos.x, customY: finalPos.y } : w,
          ),
        );
      }
      setDraggingWatermark(null);
      setPreviewPositions(new Map());
    };

    document.addEventListener('mousemove', handleGlobalMouseMove);
    document.addEventListener('mouseup', handleGlobalMouseUp);
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';

    return () => {
      document.removeEventListener('mousemove', handleGlobalMouseMove);
      document.removeEventListener('mouseup', handleGlobalMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draggingWatermark, previewPositions, watermarks, onWatermarksUpdate]);

  // Auto-select first watermark if none selected
  useEffect(() => {
    if (isOpen && watermarks.length > 0 && !selectedWatermarkId) {
      setSelectedWatermarkId(watermarks[0].id);
    }
  }, [isOpen, watermarks, selectedWatermarkId]);

  const selectedWatermark = watermarks.find((w) => w.id === selectedWatermarkId);

  const updateWatermark = useCallback(
    (updates: Partial<WatermarkConfig>) => {
      if (!selectedWatermarkId) return;
      onWatermarksUpdate(watermarks.map((w) => (w.id === selectedWatermarkId ? { ...w, ...updates } : w)));
    },
    [selectedWatermarkId, watermarks, onWatermarksUpdate],
  );

  if (!isOpen) return null;

  const selectedColor = selectedWatermark ? colorOf(selectedWatermark) : DEFAULT_WATERMARK_COLOR;
  const selectedIndex = watermarks.findIndex((w) => w.id === selectedWatermarkId) + 1;
  const pagesCaption = (() => {
    if (!selectedWatermark) return '';
    const pages = selectedWatermark.pages;
    if (pages && pages.length > 0 && pages.length < totalPages) {
      return tr('appliedToPages', 'Applied to pages: {pages}').replace('{pages}', pages.join(', '));
    }
    return tr('appliedToAll', 'Applied to all pages');
  })();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm">
      <div className="w-full h-full max-w-7xl max-h-[95vh] m-4 bg-surface-900 rounded-xl border border-surface-700 flex flex-col min-h-0 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-surface-700">
          <div className="flex items-center gap-3">
            <h2 className="text-lg font-semibold text-surface-200">{tr('title', 'Watermark Preview')}</h2>
            <div className="flex items-center gap-2 px-3 py-1 rounded-lg bg-primary-500/10 border border-primary-500/20">
              <Move size={14} className="text-primary-400" />
              <span className="text-xs text-primary-300">{tr('dragHint', 'Drag watermarks to reposition')}</span>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-surface-800 text-surface-400 hover:text-surface-200 transition-colors"
            aria-label={tr('close', 'Close')}
          >
            <X size={20} />
          </button>
        </div>

        {/* Page Navigation */}
        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-4 p-3 border-b border-surface-700 bg-surface-800/50">
            <button
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              className="px-4 py-2 rounded-lg bg-surface-700 hover:bg-surface-600 text-surface-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {tr('previous', 'Previous')}
            </button>
            <span className="text-sm text-surface-300">
              {tr('pageOf', 'Page {current} of {total}').replace('{current}', String(currentPage)).replace('{total}', String(totalPages))}
            </span>
            <button
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
              className="px-4 py-2 rounded-lg bg-surface-700 hover:bg-surface-600 text-surface-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {tr('next', 'Next')}
            </button>
          </div>
        )}

        {/* Image Container: `m-auto` on the child (not items-center) keeps an overflowing page
            scrollable from its top edge instead of hiding it in negative scroll space. */}
        <div className="flex-1 min-h-[300px] overflow-auto p-6 bg-surface-900 flex">
          {isLoading ? (
            <div className="m-auto flex flex-col items-center justify-center py-20">
              <div className="w-8 h-8 border-3 border-primary-500/30 border-t-primary-500 rounded-full animate-spin mb-4" />
              <p className="text-sm text-surface-400">{tr('loading', 'Loading page...')}</p>
            </div>
          ) : loadError ? (
            <div className="m-auto flex flex-col items-center justify-center py-20">
              <p className="text-sm text-surface-400 mb-2">{tr('loadFailed', 'Failed to load PDF')}</p>
              <p className="text-xs text-surface-500">{loadError}</p>
            </div>
          ) : pageImage ? (
            <div className="relative inline-block m-auto">
              <img
                ref={imageRef}
                src={pageImage}
                alt={`Page ${currentPage}`}
                className="max-w-full max-h-[calc(95vh-200px)] object-contain rounded-lg shadow-lg select-none"
                draggable={false}
                style={{ display: 'block', userSelect: 'none' }}
                onLoad={syncDisplayWidth}
              />

              {/* Render watermarks */}
              {pdfPageSize &&
                scale > 0 &&
                watermarks
                  .filter((watermark) => {
                    if (watermark.pages && watermark.pages.length > 0) {
                      return watermark.pages.includes(currentPage);
                    }
                    return true;
                  })
                  .map((watermark) => {
                    const centre = overlayCentre(watermark);
                    const pagesTitle =
                      watermark.pages && watermark.pages.length > 0 && watermark.pages.length < totalPages
                        ? ` (${tr('titlePages', 'Pages: {pages}').replace('{pages}', watermark.pages.join(', '))})`
                        : ` (${tr('titleAllPages', 'All pages')})`;
                    const color = colorOf(watermark);

                    return (
                      <div
                        key={watermark.id}
                        style={{
                          position: 'absolute',
                          left: `${centre.x * 100}%`,
                          top: `${centre.y * 100}%`,
                          transform: `translate(-50%, -50%) rotate(${watermark.rotation}deg)`,
                          opacity: watermark.opacity / 100,
                          cursor: draggingWatermark === watermark.id ? 'grabbing' : 'grab',
                          pointerEvents: 'all',
                          transition: draggingWatermark === watermark.id ? 'none' : 'transform 0.1s ease-out',
                          zIndex: draggingWatermark === watermark.id ? 100 : selectedWatermarkId === watermark.id ? 20 : 10,
                          outline: selectedWatermarkId === watermark.id ? '2px solid rgb(139 92 246 / 0.6)' : 'none',
                          outlineOffset: '4px',
                          borderRadius: selectedWatermarkId === watermark.id ? '4px' : '0',
                        }}
                        onMouseDown={(e) => {
                          setSelectedWatermarkId(watermark.id);
                          handleMouseDown(e, watermark.id);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedWatermarkId(watermark.id);
                        }}
                        className="group"
                        title={`${tr('overlayTitle', 'Click to select, drag to move')}${pagesTitle}`}
                      >
                        {watermark.type === 'text' && watermark.text ? (
                          <div
                            ref={(el) => {
                              if (el) overlayRefs.current.set(watermark.id, el);
                              else overlayRefs.current.delete(watermark.id);
                            }}
                            style={{
                              fontSize: `${(watermark.fontSize || DEFAULT_WATERMARK_FONT_SIZE) * scale}px`,
                              color: cssRgb(color),
                              whiteSpace: 'nowrap',
                              userSelect: 'none',
                              lineHeight: '1',
                            }}
                          >
                            {watermark.text}
                          </div>
                        ) : watermark.type === 'image' && watermark.imageDataUrl ? (
                          (() => {
                            const box = boxSizeInPoints(watermark);
                            if (box.width === 0) {
                              return (
                                <img
                                  src={watermark.imageDataUrl}
                                  alt="Watermark"
                                  style={{ width: 'auto', height: 'auto', maxWidth: '200px', userSelect: 'none' }}
                                />
                              );
                            }
                            // pdf-lib treats image pixels as points, so the preview scales the same box.
                            return (
                              <img
                                src={watermark.imageDataUrl}
                                alt="Watermark"
                                style={{
                                  width: `${box.width * scale}px`,
                                  height: `${box.height * scale}px`,
                                  userSelect: 'none',
                                  objectFit: 'fill',
                                  display: 'block',
                                }}
                              />
                            );
                          })()
                        ) : null}
                      </div>
                    );
                  })}
            </div>
          ) : null}
        </div>

        {/* Control Panel */}
        {selectedWatermark && (
          <div className="border-t border-surface-700 bg-surface-800/50 p-4 max-h-[40vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-surface-200">
                {tr('editWatermark', 'Edit Watermark {n}').replace('{n}', String(selectedIndex))}
              </h3>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    const newWatermark: WatermarkConfig = {
                      ...selectedWatermark,
                      id: `watermark-${Date.now()}`,
                      pages: selectedWatermark.pages && selectedWatermark.pages.length > 0 ? [...selectedWatermark.pages] : undefined,
                    };
                    onWatermarksUpdate([...watermarks, newWatermark]);
                    setSelectedWatermarkId(newWatermark.id);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-primary-500/20 hover:bg-primary-500/30 border border-primary-500/40 text-primary-300 text-xs font-medium transition-colors flex items-center gap-1.5"
                  title={tr('duplicateTitle', 'Duplicate watermark')}
                >
                  <Copy size={12} />
                  {tr('duplicate', 'Duplicate')}
                </button>
                {watermarks.length > 1 && (
                  <>
                    <button
                      onClick={() => {
                        const currentIndex = watermarks.findIndex((w) => w.id === selectedWatermarkId);
                        const prevIndex = currentIndex > 0 ? currentIndex - 1 : watermarks.length - 1;
                        setSelectedWatermarkId(watermarks[prevIndex].id);
                      }}
                      className="px-2 py-1 rounded-lg bg-surface-700 hover:bg-surface-600 text-surface-300 text-xs"
                    >
                      ← {tr('prevShort', 'Prev')}
                    </button>
                    <button
                      onClick={() => {
                        const currentIndex = watermarks.findIndex((w) => w.id === selectedWatermarkId);
                        const nextIndex = currentIndex < watermarks.length - 1 ? currentIndex + 1 : 0;
                        setSelectedWatermarkId(watermarks[nextIndex].id);
                      }}
                      className="px-2 py-1 rounded-lg bg-surface-700 hover:bg-surface-600 text-surface-300 text-xs"
                    >
                      {tr('next', 'Next')} →
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Pages Selection */}
            {totalPages > 1 && (
              <div className="mb-4 p-3 rounded-lg bg-surface-700/30 border border-surface-600/50">
                <label className="text-xs font-medium text-surface-300 mb-2 block">{tr('applyToPages', 'Apply to Pages')}</label>
                <div className="flex flex-wrap gap-2 items-center">
                  <div className="flex flex-wrap gap-1.5">
                    {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => {
                      const isAllPages = !selectedWatermark.pages || selectedWatermark.pages.length === 0;
                      const isSelected = isAllPages || (selectedWatermark.pages && selectedWatermark.pages.includes(pageNum));
                      return (
                        <button
                          key={pageNum}
                          onClick={() => {
                            const currentPages = isAllPages
                              ? Array.from({ length: totalPages }, (_, i) => i + 1)
                              : selectedWatermark.pages!;
                            let newPages: number[] | undefined;

                            if (isSelected) {
                              newPages = currentPages.filter((p) => p !== pageNum);
                              // The lib reads an empty list as "all pages", so the last page cannot be deselected.
                              if (newPages.length === 0) return;
                            } else {
                              newPages = [...currentPages, pageNum].sort((a, b) => a - b);
                              if (newPages.length === totalPages) {
                                newPages = undefined;
                              }
                            }

                            updateWatermark({ pages: newPages });
                          }}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${
                            isSelected
                              ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                              : 'bg-surface-700/50 border border-surface-600/30 text-surface-400 hover:bg-surface-700/70'
                          } ${pageNum === currentPage ? 'ring-2 ring-info-500/50' : ''}`}
                          title={`Page ${pageNum}${pageNum === currentPage ? ` (${tr('currentMarker', 'current')})` : ''}`}
                        >
                          {pageNum}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex gap-1 ml-auto">
                    <button
                      onClick={() => updateWatermark({ pages: undefined })}
                      className={`px-2 py-1 rounded-lg text-xs transition-colors ${
                        !selectedWatermark.pages || selectedWatermark.pages.length === 0
                          ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                          : 'bg-surface-700 hover:bg-surface-600 text-surface-300'
                      }`}
                      title={tr('allPagesTitle', 'Select all pages')}
                    >
                      {tr('all', 'All')}
                    </button>
                    <button
                      onClick={() => updateWatermark({ pages: [currentPage] })}
                      className={`px-2 py-1 rounded-lg text-xs transition-colors ${
                        selectedWatermark.pages && selectedWatermark.pages.length === 1 && selectedWatermark.pages[0] === currentPage
                          ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                          : 'bg-surface-700 hover:bg-surface-600 text-surface-300'
                      }`}
                      title={tr('currentPageTitle', 'Select current page only')}
                    >
                      {tr('current', 'Current')}
                    </button>
                  </div>
                </div>
                <p className="text-xs text-surface-500 mt-2">{pagesCaption}</p>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {/* Rotation */}
              <div>
                <label className="flex items-center justify-between text-xs font-medium text-surface-300 mb-2">
                  <span>{tr('rotation', 'Rotation')}</span>
                  <span className="text-primary-400 font-mono">{selectedWatermark.rotation}°</span>
                </label>
                <div className="flex gap-3 items-center">
                  <input
                    type="range"
                    min="-90"
                    max="90"
                    value={selectedWatermark.rotation}
                    onChange={(e) => updateWatermark({ rotation: parseInt(e.target.value) })}
                    className={RANGE_INPUT_CLASS}
                  />
                  <NumberField
                    value={selectedWatermark.rotation}
                    min={-90}
                    max={90}
                    onCommit={(rotation) => updateWatermark({ rotation })}
                    className={NUMBER_INPUT_CLASS}
                  />
                </div>
              </div>

              {/* Size */}
              {selectedWatermark.type === 'text' ? (
                <div>
                  <label className="flex items-center justify-between text-xs font-medium text-surface-300 mb-2">
                    <span>{tr('fontSize', 'Font Size')}</span>
                    <span className="text-primary-400 font-mono">{selectedWatermark.fontSize || DEFAULT_WATERMARK_FONT_SIZE}px</span>
                  </label>
                  <div className="flex gap-3 items-center">
                    <input
                      type="range"
                      min="12"
                      max="120"
                      value={selectedWatermark.fontSize || DEFAULT_WATERMARK_FONT_SIZE}
                      onChange={(e) => updateWatermark({ fontSize: parseInt(e.target.value) })}
                      className={RANGE_INPUT_CLASS}
                    />
                    <NumberField
                      value={selectedWatermark.fontSize || DEFAULT_WATERMARK_FONT_SIZE}
                      min={12}
                      max={120}
                      onCommit={(fontSize) => updateWatermark({ fontSize })}
                      className={NUMBER_INPUT_CLASS}
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="flex items-center justify-between text-xs font-medium text-surface-300 mb-2">
                    <span>{tr('scale', 'Scale')}</span>
                    <span className="text-primary-400 font-mono">{Math.round((selectedWatermark.scale || DEFAULT_WATERMARK_IMAGE_SCALE) * 100)}%</span>
                  </label>
                  <div className="flex gap-3 items-center">
                    <input
                      type="range"
                      min="10"
                      max="100"
                      value={(selectedWatermark.scale || DEFAULT_WATERMARK_IMAGE_SCALE) * 100}
                      onChange={(e) => updateWatermark({ scale: parseInt(e.target.value) / 100 })}
                      className={RANGE_INPUT_CLASS}
                    />
                    <NumberField
                      value={Math.round((selectedWatermark.scale || DEFAULT_WATERMARK_IMAGE_SCALE) * 100)}
                      min={10}
                      max={100}
                      onCommit={(pct) => updateWatermark({ scale: pct / 100 })}
                      className={NUMBER_INPUT_CLASS}
                    />
                  </div>
                </div>
              )}

              {/* Opacity */}
              <div>
                <label className="flex items-center justify-between text-xs font-medium text-surface-300 mb-2">
                  <span>{tr('opacity', 'Opacity')}</span>
                  <span className="text-primary-400 font-mono">{selectedWatermark.opacity}%</span>
                </label>
                <div className="flex gap-3 items-center">
                  <input
                    type="range"
                    min="10"
                    max="100"
                    value={selectedWatermark.opacity}
                    onChange={(e) => updateWatermark({ opacity: parseInt(e.target.value) })}
                    className={RANGE_INPUT_CLASS}
                  />
                  <NumberField
                    value={selectedWatermark.opacity}
                    min={10}
                    max={100}
                    onCommit={(opacity) => updateWatermark({ opacity })}
                    className={NUMBER_INPUT_CLASS}
                  />
                </div>
              </div>

              {/* Text content (only for text watermarks) */}
              {selectedWatermark.type === 'text' && (
                <div>
                  <label className="text-xs font-medium text-surface-300 mb-2 block">{tr('text', 'Text')}</label>
                  <input
                    type="text"
                    value={selectedWatermark.text || ''}
                    onChange={(e) => updateWatermark({ text: e.target.value })}
                    className="w-full px-3 py-2 bg-surface-700/50 border border-surface-600 rounded-xl text-sm text-surface-100 focus:outline-none focus:ring-2 focus:ring-primary-500/50 focus:border-primary-500 transition-all"
                    placeholder={tr('textPlaceholder', 'Watermark text')}
                  />
                </div>
              )}

              {/* Color (only for text watermarks) */}
              {selectedWatermark.type === 'text' && (
                <div className="md:col-span-2 lg:col-span-3">
                  <label className="text-xs font-medium text-surface-300 mb-3 block">{tr('color', 'Color')}</label>

                  <div className="space-y-4">
                    <div className="flex gap-3 items-start">
                      <div className="flex-shrink-0">
                        <label className="text-xs text-surface-400 mb-2 block">{tr('picker', 'Picker')}</label>
                        <div className="relative">
                          <input
                            type="color"
                            value={`#${hexOf(selectedColor)}`}
                            onChange={(e) => {
                              const hex = e.target.value;
                              const r = parseInt(hex.slice(1, 3), 16) / 255;
                              const g = parseInt(hex.slice(3, 5), 16) / 255;
                              const b = parseInt(hex.slice(5, 7), 16) / 255;
                              updateWatermark({ color: { r, g, b } });
                            }}
                            className="w-20 h-20 rounded-xl border-2 border-surface-600 cursor-pointer hover:border-primary-500 transition-colors shadow-lg"
                            style={{ backgroundColor: cssRgb(selectedColor) }}
                          />
                          <div
                            className="absolute inset-0 rounded-xl pointer-events-none"
                            style={{
                              background: `linear-gradient(135deg, rgba(${Math.round(selectedColor.r * 255)}, ${Math.round(selectedColor.g * 255)}, ${Math.round(selectedColor.b * 255)}, 0.3), rgba(${Math.round(selectedColor.r * 255)}, ${Math.round(selectedColor.g * 255)}, ${Math.round(selectedColor.b * 255)}, 0.1))`,
                              border: '2px solid rgba(139, 92, 246, 0.3)',
                            }}
                          />
                        </div>
                      </div>

                      {/* RGB Sliders */}
                      <div className="flex-1 space-y-3">
                        {(
                          [
                            ['r', tr('red', 'Red')],
                            ['g', tr('green', 'Green')],
                            ['b', tr('blue', 'Blue')],
                          ] as const
                        ).map(([key, label]) => {
                          const value255 = Math.round(selectedColor[key] * 255);
                          const setChannel = (v255: number) => updateWatermark({ color: { ...selectedColor, [key]: v255 / 255 } });
                          return (
                            <div key={key}>
                              <div className="flex items-center justify-between mb-2">
                                <label className="text-xs font-medium text-surface-300">{label}</label>
                                <span className="text-primary-400 font-mono text-xs">{value255}</span>
                              </div>
                              <div className="flex gap-2 items-center">
                                <input
                                  type="range"
                                  min="0"
                                  max="255"
                                  value={value255}
                                  onChange={(e) => setChannel(parseInt(e.target.value))}
                                  className={CHANNEL_SLIDER_CLASS[key]}
                                />
                                <NumberField value={value255} min={0} max={255} onCommit={setChannel} className={SMALL_NUMBER_INPUT_CLASS} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Hex Input */}
                    <div>
                      <label className="text-xs font-medium text-surface-300 mb-2 block">{tr('hexColor', 'Hex Color')}</label>
                      <div className="flex gap-2 items-center">
                        <span className="text-surface-400 font-mono text-sm">#</span>
                        <input
                          type="text"
                          value={hexOf(selectedColor)}
                          onChange={(e) => {
                            const hex = e.target.value.replace('#', '').trim();
                            if (/^[0-9A-Fa-f]{6}$/.test(hex)) {
                              const r = parseInt(hex.slice(0, 2), 16) / 255;
                              const g = parseInt(hex.slice(2, 4), 16) / 255;
                              const b = parseInt(hex.slice(4, 6), 16) / 255;
                              updateWatermark({ color: { r, g, b } });
                            }
                          }}
                          placeholder="b3b3b3"
                          className="flex-1 px-3 py-2 bg-surface-700/50 border border-surface-600 rounded-lg text-sm text-surface-100 font-mono focus:outline-none focus:ring-2 focus:ring-primary-500/50 focus:border-primary-500 transition-all uppercase"
                          maxLength={6}
                        />
                        <div className="w-12 h-10 rounded-lg border-2 border-surface-600 shadow-lg" style={{ backgroundColor: cssRgb(selectedColor) }} />
                      </div>
                    </div>

                    {/* Quick Color Presets */}
                    <div>
                      <label className="text-xs font-medium text-surface-300 mb-2 block">{tr('quickColors', 'Quick Colors')}</label>
                      <div className="grid grid-cols-5 gap-2">
                        {QUICK_COLORS.map((color) => {
                          const isSelected =
                            Math.abs(selectedColor.r * 255 - color.r * 255) < 2 &&
                            Math.abs(selectedColor.g * 255 - color.g * 255) < 2 &&
                            Math.abs(selectedColor.b * 255 - color.b * 255) < 2;
                          return (
                            <button
                              key={color.key}
                              onClick={() => updateWatermark({ color: { r: color.r, g: color.g, b: color.b } })}
                              className={`h-10 rounded-lg border-2 transition-all hover:scale-105 ${
                                isSelected
                                  ? 'border-primary-500 ring-2 ring-primary-500/50 shadow-lg shadow-primary-500/30'
                                  : 'border-surface-600 hover:border-primary-500/50'
                              }`}
                              style={{ backgroundColor: `rgb(${color.r * 255}, ${color.g * 255}, ${color.b * 255})` }}
                              title={tr(`colors.${color.key}`, color.name)}
                            />
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="p-4 border-t border-surface-700 bg-surface-800/50">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <p className="text-xs text-surface-400">
                {(watermarks.length === 1 ? tr('countOne', '{n} watermark') : tr('countMany', '{n} watermarks')).replace('{n}', String(watermarks.length))}
                {selectedWatermarkId && ` • ${tr('selected', 'Selected: {n}').replace('{n}', String(selectedIndex))}`}
              </p>
              {draggingWatermark && (
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-info-500/10 border border-info-500/20">
                  <Info size={12} className="text-info-400" />
                  <span className="text-xs text-info-300">{tr('dragging', 'Dragging watermark...')}</span>
                </div>
              )}
            </div>
            <button
              onClick={onClose}
              className="px-6 py-2 rounded-lg bg-primary-500 hover:bg-primary-600 text-white font-medium transition-colors"
            >
              {tr('done', 'Done')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
