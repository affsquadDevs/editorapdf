'use client';

import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { useAppTranslations } from '../i18n/TranslationProvider';
import { parsePageRanges } from '../lib/pdf/pageRange';

interface PageSelectorProps {
  totalPages: number | null;
  value: string;
  onChange: (value: string) => void;
}

/** "1-3, 5, 8-10": consecutive pages collapse into ranges, ascending. */
function serializePages(pages: Set<number>): string {
  const sorted = Array.from(pages).sort((a, b) => a - b);
  const ranges: string[] = [];
  let start: number | null = null;
  let end: number | null = null;
  const flush = () => {
    if (start === null || end === null) return;
    ranges.push(start === end ? `${start}` : `${start}-${end}`);
  };
  for (const page of sorted) {
    if (start === null || end === null) {
      start = page;
      end = page;
    } else if (page === end + 1) {
      end = page;
    } else {
      flush();
      start = page;
      end = page;
    }
  }
  flush();
  return ranges.join(', ');
}

function sameSet(a: Set<number>, b: Set<number>): boolean {
  if (a.size !== b.size) return false;
  return Array.from(a).every(v => b.has(v));
}

export default function PageSelector({
  totalPages,
  value,
  onChange,
}: PageSelectorProps) {
  const { t } = useAppTranslations();
  const tr = (key: string, fallback: string) => (t(key) === key ? fallback : t(key));
  const [selectedPages, setSelectedPages] = useState<Set<number>>(new Set());
  // The parent passes a fresh onChange on every render; keeping it in a ref lets the sync effect
  // depend on value/totalPages only, so it cannot re-fire with a stale local selection.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Mirror the parent's value (reset, new document) into the local selection. Never emits for a
  // string that round-trips, so there is no value <-> selection ping-pong.
  useEffect(() => {
    if (!totalPages || !value.trim()) {
      setSelectedPages(prev => (prev.size === 0 ? prev : new Set()));
      return;
    }
    let next: Set<number>;
    try {
      next = new Set(parsePageRanges(value, totalPages, { openRanges: false, endPastLast: 'error' }).map(i => i + 1));
    } catch {
      // A selection that does not fit this document (e.g. left over from another file) is dropped.
      setSelectedPages(new Set());
      onChangeRef.current('');
      return;
    }
    setSelectedPages(prev => (sameSet(prev, next) ? prev : next));
  }, [value, totalPages]);

  const commit = (next: Set<number>) => {
    setSelectedPages(next);
    onChangeRef.current(serializePages(next));
  };

  const togglePage = (page: number) => {
    const next = new Set(selectedPages);
    if (next.has(page)) {
      next.delete(page);
    } else {
      next.add(page);
    }
    commit(next);
  };

  const clearAll = () => {
    commit(new Set());
  };

  const selectAll = () => {
    if (!totalPages) return;
    commit(new Set(Array.from({ length: totalPages }, (_, i) => i + 1)));
  };

  if (!totalPages) {
    return (
      <div className="p-4 rounded-lg bg-surface-800/30 border border-surface-700/50">
        <p className="text-sm text-surface-400">{tr('pageselector.uploadToSelect', 'Upload a PDF file to select pages')}</p>
      </div>
    );
  }

  const pageNumbers = Array.from({ length: totalPages }, (_, i) => i + 1);
  const selectedCount = selectedPages.size;

  return (
    <div className="space-y-3">
      {/* Quick actions */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-xs text-surface-400">
            {selectedCount > 0
              ? `${selectedCount} ${selectedCount !== 1 ? tr('pageselector.pages', 'pages') : tr('pageselector.page', 'page')} ${tr('pageselector.selected', 'selected')}`
              : tr('pageselector.none', 'No pages selected')}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={selectAll}
            className="text-xs text-primary-400 hover:text-primary-300 font-medium transition-colors"
          >
            {tr('pageselector.selectAll', 'Select All')}
          </button>
          {selectedCount > 0 && (
            <>
              <span className="text-surface-600">|</span>
              <button
                type="button"
                onClick={clearAll}
                className="text-xs text-surface-400 hover:text-surface-300 font-medium transition-colors"
              >
                {tr('pageselector.clear', 'Clear')}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Page grid */}
      <div className="grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 gap-2 max-h-64 overflow-y-auto p-1">
        {pageNumbers.map(page => {
          const isSelected = selectedPages.has(page);
          return (
            <button
              key={page}
              type="button"
              onClick={() => togglePage(page)}
              aria-pressed={isSelected}
              className={`
                relative px-3 py-2 rounded-lg text-sm font-medium transition-all
                ${isSelected
                  ? 'bg-primary-500/30 border-2 border-primary-500 text-primary-200'
                  : 'bg-surface-800/50 border-2 border-surface-700/50 text-surface-300 hover:border-primary-500/50 hover:bg-surface-800'
                }
              `}
            >
              {page}
              {isSelected && (
                <div className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-primary-500 flex items-center justify-center">
                  <Check size={12} strokeWidth={3} className="text-white" />
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* Selection summary */}
      {selectedCount > 0 && (
        <div className="p-2 rounded-lg bg-primary-500/10 border border-primary-500/20">
          <p className="text-xs text-primary-300">
            <strong>{selectedCount}</strong> {selectedCount !== 1 ? tr('pageselector.pages', 'pages') : tr('pageselector.page', 'page')} {tr('pageselector.selected', 'selected')}
          </p>
        </div>
      )}
    </div>
  );
}
