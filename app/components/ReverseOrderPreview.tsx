'use client';

import { useEffect, useState } from 'react';
import { useAppTranslations } from '../i18n/TranslationProvider';
import { loadPdfDocument, renderPageToDataUrl } from '../lib/pdf/pdfRender';

interface ReverseOrderPreviewProps {
  totalPages: number;
  pdfFile: File | null;
}

/** Thumbnails are only rendered for the first few pages of the new order; the rest is listed by number. */
const MAX_THUMBNAILS = 12;
const MAX_LISTED_NUMBERS = 40;

/**
 * Compact preview of what "Reverse Order" will produce: a thumbnail strip of the pages in their
 * new (reversed) order plus the page-number sequence, so step 2 of the tool ("Preview the new
 * page order") is a real step.
 */
export default function ReverseOrderPreview({ totalPages, pdfFile }: ReverseOrderPreviewProps) {
  const { t } = useAppTranslations();
  const tr = (key: string, fallback: string) => (t(key) === key ? fallback : t(key));
  const [thumbnails, setThumbnails] = useState<{ [pageNumber: number]: string }>({});
  const [isLoading, setIsLoading] = useState(false);

  const reversed = Array.from({ length: totalPages }, (_, i) => totalPages - i);
  const shownThumbs = reversed.slice(0, MAX_THUMBNAILS);
  const hiddenThumbs = totalPages - shownThumbs.length;

  useEffect(() => {
    setThumbnails({});
    if (!pdfFile || totalPages === 0) return;

    // A render for the previous file may still be in flight when the file is replaced.
    let cancelled = false;
    const render = async () => {
      setIsLoading(true);
      try {
        const pdfDoc = await loadPdfDocument(pdfFile);
        const pagesToRender = Array.from({ length: totalPages }, (_, i) => totalPages - i).slice(0, MAX_THUMBNAILS);
        const results = await Promise.all(
          pagesToRender.map(async (pageNumber) => {
            try {
              return { pageNumber, dataUrl: await renderPageToDataUrl(pdfDoc, pageNumber, 96, 0) };
            } catch (err) {
              console.error(`Error generating preview for page ${pageNumber}:`, err);
              return { pageNumber, dataUrl: '' };
            }
          }),
        );
        if (cancelled) return;
        const map: { [pageNumber: number]: string } = {};
        results.forEach(({ pageNumber, dataUrl }) => {
          map[pageNumber] = dataUrl;
        });
        setThumbnails(map);
      } catch (err) {
        // The preview is a convenience; the real error surfaces when the tool runs.
        console.error('Error generating reverse-order preview:', err);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    render();
    return () => {
      cancelled = true;
    };
  }, [pdfFile, totalPages]);

  const listed = reversed.slice(0, MAX_LISTED_NUMBERS);
  const hiddenNumbers = totalPages - listed.length;

  return (
    <div className="space-y-3">
      <p className="text-xs text-surface-400">
        {tr('tools.settings.reverse-order.previewTitle', 'Preview of the new page order')}
      </p>

      <div className="flex gap-2 overflow-x-auto pb-1">
        {shownThumbs.map((pageNumber) => (
          <div key={pageNumber} className="flex-shrink-0 w-16 text-center">
            <div className="w-16 h-[88px] rounded-lg border border-surface-700/50 bg-surface-900/70 overflow-hidden flex items-center justify-center">
              {thumbnails[pageNumber] ? (
                <img
                  src={thumbnails[pageNumber]}
                  alt={`${tr('tools.settings.reverse-order.page', 'Page')} ${pageNumber}`}
                  className="w-full h-full object-contain"
                  draggable={false}
                />
              ) : isLoading ? (
                <div className="w-4 h-4 border-2 border-primary-500/30 border-t-primary-500 rounded-full animate-spin" />
              ) : (
                <span className="text-[10px] text-surface-500">{pageNumber}</span>
              )}
            </div>
            <span className="block mt-1 text-[11px] font-medium text-surface-300">{pageNumber}</span>
          </div>
        ))}
        {hiddenThumbs > 0 && (
          <div className="flex-shrink-0 w-16 h-[88px] rounded-lg border border-dashed border-surface-700/50 flex items-center justify-center px-1">
            <span className="text-[10px] text-surface-500 text-center">
              {tr('tools.settings.reverse-order.more', '+{n} more pages').replace('{n}', String(hiddenThumbs))}
            </span>
          </div>
        )}
      </div>

      <div className="p-3 rounded-lg bg-primary-500/10 border border-primary-500/20">
        <p className="text-xs font-semibold text-primary-300 mb-2">
          {tr('tools.settings.reverse-order.newOrder', 'New page order:')}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {listed.map((pageNumber, idx) => (
            <span key={pageNumber} className="px-2 py-1 rounded bg-surface-800/50 text-xs font-medium text-surface-300">
              {pageNumber}
              {(idx < listed.length - 1 || hiddenNumbers > 0) && <span className="text-surface-500 ml-1">→</span>}
            </span>
          ))}
          {hiddenNumbers > 0 && (
            <span className="px-2 py-1 rounded bg-surface-800/50 text-xs font-medium text-surface-400">
              … → 1
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
