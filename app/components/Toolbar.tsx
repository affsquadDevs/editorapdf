'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { FileText, Redo2, RotateCw, Trash2, Undo2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { MIN_EDITOR_ZOOM, usePdfStore } from '../store/pdfStore';
import { useAppTranslations } from '../i18n/TranslationProvider';
import ConfirmDialog from './ConfirmDialog';
import type { ExportFeedback } from './ExportButton';

const ExportButton = dynamic(() => import('./ExportButton'), { ssr: false });

const controlClass = 'grid h-10 w-10 shrink-0 place-items-center rounded-lg text-surface-300 transition-colors hover:bg-surface-800 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-surface-300';

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function Toolbar({ onClose }: { onClose: () => void }) {
  const { t } = useAppTranslations();
  const selectedPageId = usePdfStore((state) => state.selectedPageId);
  const pageCount = usePdfStore((state) => state.pages.filter((page) => !page.deleted).length);
  const fileName = usePdfStore((state) => state.fileName);
  const fileSize = usePdfStore((state) => state.fileSize);
  const zoom = usePdfStore((state) => state.zoom);
  const setZoom = usePdfStore((state) => state.setZoom);
  const canUndo = usePdfStore((state) => state.historyIndex > 0);
  const canRedo = usePdfStore((state) => state.historyIndex < state.history.length - 1);
  const undo = usePdfStore((state) => state.undo);
  const redo = usePdfStore((state) => state.redo);
  const rotatePage = usePdfStore((state) => state.rotatePage);
  const deletePage = usePdfStore((state) => state.deletePage);
  const [pageToDelete, setPageToDelete] = useState<string | null>(null);
  const [exportFeedback, setExportFeedback] = useState<ExportFeedback | null>(null);

  const pageLabel = t(pageCount === 1 ? 'editor.toolbar.pageSingular' : 'editor.toolbar.pagePlural');
  const fileDetails = `${formatFileSize(fileSize)} · ${pageCount} ${pageLabel}`;
  const feedbackColor = exportFeedback?.kind === 'error'
    ? 'text-error-400'
    : exportFeedback?.kind === 'success'
      ? 'text-success-400'
      : 'text-surface-400';

  return (
    <>
      <header className="relative z-20 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-surface-700/70 bg-surface-900 px-3 py-2.5 lg:flex-nowrap lg:px-5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-primary-500/25 bg-primary-500/10 text-primary-300">
            <FileText size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-surface-100" title={fileName}>{fileName}</h1>
            <p aria-live="polite" className="truncate text-xs" title={exportFeedback?.message ?? fileDetails}>
              <span className={feedbackColor}>{exportFeedback?.message ?? fileDetails}</span>
            </p>
          </div>
        </div>

        <div className="order-last flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 lg:order-none lg:w-auto lg:flex-nowrap lg:justify-start lg:gap-3">
          <div className="flex items-center">
            <button type="button" onClick={undo} disabled={!canUndo} className={controlClass} title={t('editor.toolbar.undo')} aria-label={t('editor.toolbar.undo')}>
              <Undo2 size={17} aria-hidden="true" />
            </button>
            <button type="button" onClick={redo} disabled={!canRedo} className={controlClass} title={t('editor.toolbar.redo')} aria-label={t('editor.toolbar.redo')}>
              <Redo2 size={17} aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center rounded-lg border border-surface-700/70 bg-surface-950/45">
            <button type="button" onClick={() => setZoom(zoom - 0.25)} disabled={zoom <= MIN_EDITOR_ZOOM} className={controlClass} title={t('editor.toolbar.zoomOut')} aria-label={t('editor.toolbar.zoomOut')}>
              <ZoomOut size={17} aria-hidden="true" />
            </button>
            <span className="min-w-[3ch] text-center text-xs font-medium tabular-nums text-surface-200">{Math.round(zoom * 100)}%</span>
            <button type="button" onClick={() => setZoom(zoom + 0.25)} disabled={zoom >= 3} className={controlClass} title={t('editor.toolbar.zoomIn')} aria-label={t('editor.toolbar.zoomIn')}>
              <ZoomIn size={17} aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center">
            <button type="button" onClick={() => selectedPageId && rotatePage(selectedPageId, 90)} disabled={!selectedPageId} className={controlClass} title={t('editor.toolbar.rotateTitle')} aria-label={t('editor.toolbar.rotateTitle')}>
              <RotateCw size={17} aria-hidden="true" />
            </button>
            <button type="button" onClick={() => setPageToDelete(selectedPageId)} disabled={!selectedPageId || pageCount <= 1} className={`${controlClass} enabled:hover:text-error-300`} title={t('editor.toolbar.deleteTitle')} aria-label={t('editor.toolbar.deleteTitle')}>
              <Trash2 size={17} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 lg:border-l lg:border-surface-700/70 lg:pl-3">
          <ExportButton onFeedback={setExportFeedback} />
          <button type="button" onClick={onClose} className="flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-surface-300 hover:bg-surface-800 hover:text-white" title={t('edit.closePdf')} aria-label={t('edit.closePdf')}>
            <X size={19} aria-hidden="true" />
            <span className="sr-only xl:not-sr-only">{t('edit.closePdf')}</span>
          </button>
        </div>
      </header>

      <ConfirmDialog
        isOpen={pageToDelete !== null}
        title={t('editor.toolbar.confirmDelete.title')}
        message={t('editor.toolbar.confirmDelete.message')}
        confirmText={t('editor.toolbar.confirmDelete.confirm')}
        cancelText={t('editor.toolbar.confirmDelete.cancel')}
        type="danger"
        onCancel={() => setPageToDelete(null)}
        onConfirm={() => {
          if (pageToDelete) deletePage(pageToDelete);
          setPageToDelete(null);
        }}
      />
    </>
  );
}
