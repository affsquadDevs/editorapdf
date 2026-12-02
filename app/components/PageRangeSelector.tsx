'use client';

import { useEffect, useRef, useState } from 'react';
import { Plus, X, ChevronDown } from 'lucide-react';
import { useAppTranslations } from '../i18n/TranslationProvider';
import { parsePageRangeGroups } from '../lib/pdf/pageRange';

interface PageRange {
  id: string;
  fromPage: number;
  toPage: number;
}

interface PageRangeSelectorProps {
  totalPages: number | null;
  value: string;
  onChange: (value: string) => void;
  onWarningChange?: (warning: string | null) => void;
}

/** "1-3, 5, 8-10": one comma part per output file, in list order. */
function serializeRanges(ranges: PageRange[]): string {
  return ranges
    .map(range => (range.fromPage === range.toPage ? `${range.fromPage}` : `${range.fromPage}-${range.toPage}`))
    .join(', ');
}

function sameRanges(a: PageRange[], b: PageRange[]): boolean {
  return a.length === b.length && a.every((r, i) => r.fromPage === b[i].fromPage && r.toPage === b[i].toPage);
}

let nextRangeId = 0;
const newRangeId = () => `range-${Date.now()}-${nextRangeId++}`;

export default function PageRangeSelector({
  totalPages,
  value,
  onChange,
  onWarningChange,
}: PageRangeSelectorProps) {
  const { t } = useAppTranslations();
  const tr = (key: string, fallback: string) => (t(key) === key ? fallback : t(key));
  const [ranges, setRanges] = useState<PageRange[]>([]);
  const [isOpen, setIsOpen] = useState<{ [key: string]: { from: boolean; to: boolean } }>({});
  // The parent passes fresh callbacks on every render; refs keep the effects below keyed on
  // value/totalPages only, so they cannot re-fire with a stale local list.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onWarningChangeRef = useRef(onWarningChange);
  onWarningChangeRef.current = onWarningChange;

  // Mirror the parent's value (reset, new document, "every N pages" quick action) into the local
  // list. Never emits for a string that round-trips, so there is no value <-> list ping-pong.
  useEffect(() => {
    if (!totalPages || !value.trim()) {
      setRanges(prev => (prev.length === 0 ? prev : []));
      return;
    }
    let groups: number[][];
    try {
      groups = parsePageRangeGroups(value, totalPages, { openRanges: false, endPastLast: 'error' });
    } catch {
      // Ranges that do not fit this document (e.g. left over from another file) are dropped.
      setRanges([]);
      onChangeRef.current('');
      return;
    }
    const parsed = groups.map(group => ({
      id: newRangeId(),
      fromPage: group[0] + 1,
      toPage: group[group.length - 1] + 1,
    }));
    setRanges(prev => (sameRanges(prev, parsed) ? prev : parsed));
  }, [value, totalPages]);

  // The only selection that is not a split: ONE range covering the whole document. Several ranges
  // that together cover every page (halves, "every N pages") are perfectly valid.
  useEffect(() => {
    const notify = onWarningChangeRef.current;
    if (!notify) return;
    if (totalPages && ranges.length === 1 && ranges[0].fromPage === 1 && ranges[0].toPage === totalPages) {
      notify(
        tr(
          'tools.settings.split.allPagesWarning',
          '⚠️ A single range covering all {n} pages would just copy the document. Add two or more ranges to split it.'
        ).replace('{n}', String(totalPages))
      );
    } else {
      notify(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ranges, totalPages]);

  const commit = (next: PageRange[]) => {
    setRanges(next);
    onChangeRef.current(serializeRanges(next));
  };

  const addRange = () => {
    if (!totalPages) return;
    commit([...ranges, { id: newRangeId(), fromPage: 1, toPage: 1 }]);
  };

  const removeRange = (id: string) => {
    commit(ranges.filter(r => r.id !== id));
  };

  const updateRange = (id: string, field: 'fromPage' | 'toPage', newValue: number) => {
    commit(ranges.map(range => {
      if (range.id !== id) return range;

      const updated = { ...range };
      if (field === 'fromPage') {
        updated.fromPage = newValue;
        // Ensure toPage is not less than fromPage
        if (updated.toPage < updated.fromPage) {
          updated.toPage = updated.fromPage;
        }
      } else if (field === 'toPage') {
        updated.toPage = newValue;
        // Ensure fromPage is not greater than toPage
        if (updated.fromPage > updated.toPage) {
          updated.fromPage = updated.toPage;
        }
      }

      return updated;
    }));
  };

  const toggleDropdown = (rangeId: string, type: 'from' | 'to') => {
    setIsOpen(prev => ({
      ...prev,
      [rangeId]: {
        ...prev[rangeId],
        [type]: !prev[rangeId]?.[type],
      },
    }));
  };

  if (!totalPages) {
    return (
      <div className="p-4 rounded-lg bg-surface-800/30 border border-surface-700/50">
        <p className="text-sm text-surface-400">{tr('pagerange.uploadToSelect', 'Upload a PDF file to select pages')}</p>
      </div>
    );
  }

  const pageOptions = Array.from({ length: totalPages }, (_, i) => i + 1);

  return (
    <div className="space-y-3">
      {ranges.length === 0 && (
        <div className="p-4 rounded-lg bg-surface-800/30 border border-surface-700/50 text-center">
          <p className="text-sm text-surface-400 mb-3">{tr('pagerange.empty', 'No page ranges selected')}</p>
          <button
            type="button"
            onClick={addRange}
            className="btn btn-sm btn-primary"
          >
            <Plus size={16} strokeWidth={2} />
            {tr('pagerange.addRange', 'Add Page Range')}
          </button>
        </div>
      )}

      <div className="space-y-2">
        {ranges.map((range, index) => {
          const isSinglePage = range.fromPage === range.toPage;
          const pageCount = range.toPage - range.fromPage + 1;

          return (
            <div
              key={range.id}
              className="p-4 rounded-lg bg-surface-800/50 border border-surface-700/50 space-y-3"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-primary-400 bg-primary-500/20 px-2 py-1 rounded">
                    {tr('pagerange.file', 'File')} {index + 1}
                  </span>
                  {isSinglePage ? (
                    <span className="text-xs text-surface-400">{tr('pagerange.singlePage', 'Single page')}</span>
                  ) : (
                    <span className="text-xs text-surface-400">{pageCount} {tr('pagerange.pages', 'pages')}</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => removeRange(range.id)}
                  className="p-1.5 rounded-lg hover:bg-error-500/10 text-surface-500 hover:text-error-400 transition-all"
                  title={tr('pagerange.remove', 'Remove range')}
                >
                  <X size={16} strokeWidth={2} />
                </button>
              </div>

              <div className="flex items-center gap-3">
                {/* From Page Select */}
                <div className="flex-1">
                  <label className="text-xs text-surface-500 mb-1.5 block">{tr('pagerange.from', 'From page')}</label>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => toggleDropdown(range.id, 'from')}
                      className="w-full px-3 py-2 rounded-lg bg-surface-900/70 border border-surface-600/50 text-surface-200 text-sm font-medium hover:border-primary-500/50 transition-all flex items-center justify-between"
                    >
                      <span>{range.fromPage}</span>
                      <ChevronDown size={16} className="text-surface-400" />
                    </button>
                    {isOpen[range.id]?.from && (
                      <>
                        <div
                          className="fixed inset-0 z-10"
                          onClick={() => toggleDropdown(range.id, 'from')}
                        />
                        <div className="absolute top-full left-0 right-0 mt-1 max-h-48 overflow-y-auto rounded-lg bg-surface-800 border border-surface-700 shadow-xl z-20">
                          {pageOptions.map(page => (
                            <button
                              key={page}
                              type="button"
                              onClick={() => {
                                updateRange(range.id, 'fromPage', page);
                                toggleDropdown(range.id, 'from');
                              }}
                              className={`w-full px-3 py-2 text-left text-sm hover:bg-primary-500/20 transition-colors ${
                                page === range.fromPage
                                  ? 'bg-primary-500/30 text-primary-300 font-medium'
                                  : 'text-surface-300'
                              }`}
                            >
                              {tr('pagerange.page', 'Page')} {page}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* To Page Select */}
                <div className="flex-1">
                  <label className="text-xs text-surface-500 mb-1.5 block">{tr('pagerange.to', 'To page')}</label>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => toggleDropdown(range.id, 'to')}
                      className="w-full px-3 py-2 rounded-lg bg-surface-900/70 border border-surface-600/50 text-surface-200 text-sm font-medium hover:border-primary-500/50 transition-all flex items-center justify-between"
                    >
                      <span>{range.toPage}</span>
                      <ChevronDown size={16} className="text-surface-400" />
                    </button>
                    {isOpen[range.id]?.to && (
                      <>
                        <div
                          className="fixed inset-0 z-10"
                          onClick={() => toggleDropdown(range.id, 'to')}
                        />
                        <div className="absolute top-full left-0 right-0 mt-1 max-h-48 overflow-y-auto rounded-lg bg-surface-800 border border-surface-700 shadow-xl z-20">
                          {pageOptions
                            .filter(page => page >= range.fromPage)
                            .map(page => (
                              <button
                                key={page}
                                type="button"
                                onClick={() => {
                                  updateRange(range.id, 'toPage', page);
                                  toggleDropdown(range.id, 'to');
                                }}
                                className={`w-full px-3 py-2 text-left text-sm hover:bg-primary-500/20 transition-colors ${
                                  page === range.toPage
                                    ? 'bg-primary-500/30 text-primary-300 font-medium'
                                    : 'text-surface-300'
                                }`}
                              >
                                {tr('pagerange.page', 'Page')} {page}
                              </button>
                            ))}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Preview text */}
              <div className="text-xs text-surface-500 pt-1 border-t border-surface-700/50">
                {isSinglePage ? (
                  <>{tr('pagerange.preview.single.prefix', 'Will create a file with')} <strong className="text-surface-300">{tr('pagerange.pageLower', 'page')} {range.fromPage}</strong></>
                ) : (
                  <>{tr('pagerange.preview.multi.prefix', 'Will create a file with')} <strong className="text-surface-300">{tr('pagerange.pagesLower', 'pages')} {range.fromPage} {tr('pagerange.toLower', 'to')} {range.toPage}</strong> ({pageCount} {tr('pagerange.pagesLower', 'pages')})</>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Add Range Button */}
      <button
        type="button"
        onClick={addRange}
        className="w-full px-4 py-2.5 rounded-lg border-2 border-dashed border-surface-700/50 hover:border-primary-500/50 text-surface-400 hover:text-primary-400 transition-all flex items-center justify-center gap-2"
      >
        <Plus size={16} strokeWidth={2} />
        <span className="text-sm font-medium">{tr('pagerange.addAnother', 'Add Another Range')}</span>
      </button>

      {/* Summary */}
      {ranges.length > 0 && (
        <div className="p-3 rounded-lg bg-primary-500/10 border border-primary-500/20">
          <p className="text-xs font-semibold text-primary-300 mb-1">
            📄 {tr('pagerange.summary', 'Summary')}: {ranges.length} {ranges.length !== 1 ? tr('pagerange.files', 'files') : tr('pagerange.fileLower', 'file')} {tr('pagerange.willBeCreated', 'will be created')}
          </p>
        </div>
      )}
    </div>
  );
}
