'use client';

import { useEffect, useRef } from 'react';
import { Download, LoaderCircle } from 'lucide-react';
import { usePdfStore } from '../store/pdfStore';
import { exportPdf, downloadPdf } from '../lib/pdf/exportPdf';
import { useAppTranslations } from '../i18n/TranslationProvider';

export interface ExportFeedback {
  kind: 'progress' | 'success' | 'error';
  message: string;
}

export default function ExportButton({ onFeedback }: { onFeedback: (feedback: ExportFeedback | null) => void }) {
  const { t } = useAppTranslations();
  const isExporting = usePdfStore((state) => state.isExporting);
  const canExport = usePdfStore((state) => state.originalFile !== null && state.pages.some((page) => !page.deleted));
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
  }, []);

  const handleExport = async () => {
    const { originalFile, pages, fileName, isExporting: exportInProgress, setIsExporting } = usePdfStore.getState();
    if (!originalFile || exportInProgress || !pages.some((page) => !page.deleted)) return;

    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    setIsExporting(true);
    onFeedback({ kind: 'progress', message: t('editor.export.generating') });

    try {
      const pdfBytes = await exportPdf(originalFile, pages);
      if (usePdfStore.getState().originalFile !== originalFile) return;

      downloadPdf(pdfBytes, `${fileName.replace(/\.pdf$/i, '')}_edited.pdf`);
      onFeedback({ kind: 'success', message: t('editor.export.complete') });
      feedbackTimer.current = setTimeout(() => onFeedback(null), 3000);
    } catch (error) {
      console.error('Error exporting PDF:', error);
      if (usePdfStore.getState().originalFile === originalFile) {
        onFeedback({ kind: 'error', message: t('editor.export.failed') });
      }
    } finally {
      if (usePdfStore.getState().originalFile === originalFile) setIsExporting(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleExport}
      disabled={!canExport || isExporting}
      aria-busy={isExporting}
      aria-label={isExporting ? t('editor.export.exporting') : t('editor.export.downloadPdf')}
      data-export-button
      className="btn-primary inline-flex min-h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold sm:px-3.5 sm:text-sm"
      title={t('editor.export.buttonTitle')}
    >
      {isExporting ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
      <span className="sm:hidden">{t('editor.export.download')}</span>
      <span className="hidden sm:inline">{t('editor.export.downloadPdf')}</span>
    </button>
  );
}
