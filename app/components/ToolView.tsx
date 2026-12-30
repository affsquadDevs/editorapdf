'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import type { PdfTool } from './ToolsPanel';
import {
  ArrowLeft, CheckCircle, Upload, X, FileText, Plus,
  CircleCheck, GripVertical, Zap, PenSquare, Trash2, ChevronUp, ChevronDown, ChevronLeft, ChevronRight, Paperclip
} from 'lucide-react';
import { mergePdf, downloadMergedPdf, MergeInputError } from '../lib/pdf/mergePdf';
import { splitPdf, parsePageRange, everyNPagesRangeString, downloadSplitPdfs } from '../lib/pdf/splitPdf';
import { parsePageRangeGroups } from '../lib/pdf/pageRange';
import { deletePages, downloadPdf as downloadDeletePdf } from '../lib/pdf/deletePages';
import { extractPages, downloadPdf as downloadExtractPdf } from '../lib/pdf/extractPages';
import { rotatePages, downloadPdf as downloadRotatePdf } from '../lib/pdf/rotatePages';
import { insertBlankPages, downloadPdf as downloadInsertBlankPdf } from '../lib/pdf/insertBlankPages';
import { duplicatePages, downloadPdf as downloadDuplicatePdf } from '../lib/pdf/duplicatePages';
import { reversePageOrder, downloadPdf as downloadReversePdf } from '../lib/pdf/reversePageOrder';
import { reorderPages } from '../lib/pdf/reorderPages';
import { splitBySizeDetailed, downloadSplitPdfs as downloadSplitBySizePdfs, formatBytes, parseSizeToBytes } from '../lib/pdf/splitBySize';
import { splitByBookmarks, downloadSplitPdfs as downloadSplitByBookmarksPdfs, getBookmarkInfo, buildPartFileNames, type BookmarkInfo } from '../lib/pdf/splitByBookmarks';
import { signPdf, downloadSignedPdf, signatureImageToDataUrl } from '../lib/pdf/signPdf';
import { loadPdfDocument, getPdfPagesInfo } from '../lib/pdf/pdfRender';
import { sanitizePdf, downloadSanitizedPdf, inspectPdf, type HiddenDataReport } from '../lib/pdf/sanitizePdf';
import { certificateSignPdf, downloadCertificateSignedPdf, isCertificateSignError } from '../lib/pdf/certificateSignPdf';
import { exportPdf } from '../lib/pdf/exportPdf';
import {
  loadPdfLib, classifyPdfError, isPdfToolError, hasPdfHeader, toUserMessage,
  PDF_ERROR_MESSAGES, type PdfToolErrorCode,
} from '../lib/pdf/pdfErrors';
import { usePdfStore } from '../store/pdfStore';
import PageRangeSelector from './PageRangeSelector';
import PageSelector from './PageSelector';
import PageReorder from './PageReorder';
import PageRotate from './PageRotate';
import ReverseOrderPreview from './ReverseOrderPreview';
import SignaturePad from './SignaturePad';
import SignaturePositionSelector, { typedSignaturePreviewDataUrl } from './SignaturePositionSelector';
import RedactSelector from './RedactSelector';
import ToolInfo from './ToolInfo';
import { redactPdf, downloadRedactedPdf, isRedactError, type RedactionArea } from '../lib/pdf/redactPdf';
import { pdfToImages, downloadImagesAsZip, imageBaseName, type ImageFormat, type ImageResult } from '../lib/pdf/pdfToImages';
import { imagesToPdf, downloadPdf as downloadImagesPdf } from '../lib/pdf/imagesToPdf';
import { pdfToWord, downloadWord } from '../lib/pdf/pdfToWord';
import { pdfToExcel, downloadExcel } from '../lib/pdf/pdfToExcel';
import { pdfToText, downloadText, selectPages, isPdfNoTextError, NO_TEXT_MESSAGE } from '../lib/pdf/pdfToText';
import { pdfToCsv, downloadCsv, downloadCsvFiles, type CsvDelimiter, type CsvQuoteChar } from '../lib/pdf/pdfToCsv';
import { isNoTextFoundError, selectPages as selectTablePages } from '../lib/pdf/tableExtract';
import { pdfToHtml, downloadHtml } from '../lib/pdf/pdfToHtml';
import { pdfToMarkdown, downloadMarkdown } from '../lib/pdf/pdfToMarkdown';
import { pdfToPptx, downloadPptx, isPageRenderError, type PptxSlideSize } from '../lib/pdf/pdfToPptx';
import { htmlToPdf, downloadPdf as downloadHtmlPdf } from '../lib/pdf/htmlToPdf';
import { wordToPdf, downloadPdf as downloadWordPdf } from '../lib/pdf/wordToPdf';
import { excelToPdf, downloadPdf as downloadExcelPdf } from '../lib/pdf/excelToPdf';
import { compressPdfDetailed, downloadCompressedPdf } from '../lib/pdf/compressPdf';
import { addWatermark, downloadWatermarkedPdf, isWatermarkError, type WatermarkConfig } from '../lib/pdf/addWatermark';
import WatermarkPreview from './WatermarkPreview';
import {
  addPageNumbers,
  downloadNumberedPdf,
  PAGE_NUMBER_FORMATS,
  PAGE_NUMBER_FONT_SIZE,
  PAGE_NUMBER_MARGIN,
  type PageNumberFormatKey,
} from '../lib/pdf/addPageNumbers';
import { cropPages, downloadCroppedPdf, CropMarginsError } from '../lib/pdf/cropPages';
import { useAppTranslations } from '../i18n/TranslationProvider';
import { resizePages, downloadResizedPdf, ResizeSizeError, type ResizePreset, type ResizeOrientation } from '../lib/pdf/resizePages';
import { flattenPdf, downloadFlattenedPdf } from '../lib/pdf/flattenPdf';
import { editMetadata, downloadMetadataPdf } from '../lib/pdf/editMetadata';
import { extractImages, downloadExtractedImages, type ExtractedImageFile } from '../lib/pdf/extractImages';
import { removeImagesDetailed, downloadNoImagesPdf } from '../lib/pdf/removeImages';
import { optimizeImagesDetailed, downloadOptimizedPdf, OPTIMIZE_PROFILE_MAX_RES } from '../lib/pdf/optimizeImages';
import { addQrCode, downloadQrCodePdf, isBlankQrContent, isQrCodeError, qrErrorMessage } from '../lib/pdf/addQrCode';
import { MM_TO_PT, toPoints, fromPoints, parseLengthInput, type LengthUnit } from '../lib/pdf/pdfUnits';
import QrCodePreview from './QrCodePreview';
import BarcodePreview from './BarcodePreview';
import type { BarcodeFormat } from '../lib/pdf/addBarcode';
import { addBarcode, downloadBarcodePdf, barcodeErrorMessage, isBarcodeError } from '../lib/pdf/addBarcode';
import { addBookmarks, downloadBookmarkedPdf, readBookmarks, flattenBookmarks, buildBookmarkTree } from '../lib/pdf/addBookmarks';
import { addHyperlinks, downloadHyperlinkedPdf, normalizeUrl, isValidLinkUrl } from '../lib/pdf/addHyperlinks';
import HyperlinkPreview from './HyperlinkPreview';
import { addAttachments, downloadAttachedPdf } from '../lib/pdf/addAttachments';
import { addStamp, downloadStampedPdf } from '../lib/pdf/addStamp';
import { batesNumbering, downloadBatesPdf } from '../lib/pdf/batesNumbering';
import { fillSign, downloadFillSignPdf } from '../lib/pdf/fillSign';
import { createForm, downloadFormPdf } from '../lib/pdf/createForm';
import { ocrPdf, downloadOcrPdf } from '../lib/pdf/ocrPdf';
import { makeSearchable, downloadSearchablePdf } from '../lib/pdf/makeSearchable';
import { getPdfStatistics } from '../lib/pdf/pdfStatistics';
import { linearizePdf, downloadLinearizedPdf } from '../lib/pdf/linearizePdf';
import { comparePdfs } from '../lib/pdf/comparePdfs';
import { repairPdf, downloadRepairedPdf } from '../lib/pdf/repairPdf';
import { grayscalePdf, downloadGrayscalePdf, grayscaleTransform, GRAYSCALE_METHODS, type GrayscaleMethod } from '../lib/pdf/grayscalePdf';
import { invertColors, downloadInvertedPdf, invertTransform, INVERT_MODES, type InvertMode } from '../lib/pdf/invertColors';
import { renderPagePreview } from '../lib/pdf/pageRaster';
import { removeAnnotations, downloadNoAnnotationsPdf, type AnnotationGroup } from '../lib/pdf/removeAnnotations';
import { convertColorSpace, downloadColorSpacePdf } from '../lib/pdf/convertColorSpace';
import { checkAccessibility } from '../lib/pdf/accessibilityCheck';
import { convertToPdfa, downloadPdfa } from '../lib/pdf/pdfaConversion';
import { convertToPdfx, downloadPdfx } from '../lib/pdf/pdfxConversion';
import { validatePdf } from '../lib/pdf/validatePdf';

interface ToolViewProps {
  tool: PdfTool;
  onBack: () => void;
  /** Heading level for the tool title. Use 'h1' when ToolView is the page's main
   *  content (the /tools/[toolId] route); defaults to 'h2' when embedded elsewhere. */
  titleAs?: 'h1' | 'h2';
}
// Tool-specific configurations
const toolConfigs: Record<string, {
  acceptMultiple: boolean;
  acceptTypes?: string;
  uploadLabel: string;
  uploadDescription: string;
  actionLabel: string;
  resultLabel: string;
  steps: string[];
}> = {
  // ── Organize & Pages ──
  merge:             { acceptMultiple: true,  uploadLabel: 'Drop PDF files here to merge',           uploadDescription: 'You can upload multiple PDF files at once',              actionLabel: 'Merge PDFs',            resultLabel: 'Merged PDF',        steps: ['Upload 2 or more PDF files', 'Drag to reorder if needed', 'Click "Merge PDFs" to combine'] },
  split:             { acceptMultiple: false, uploadLabel: 'Drop a PDF file to split',               uploadDescription: 'Upload the PDF you want to split into parts',           actionLabel: 'Split PDF',             resultLabel: 'Split Files',       steps: ['Upload a PDF file', 'Select pages or page ranges', 'Click "Split PDF" to create separate files'] },
  'delete-pages':    { acceptMultiple: false, uploadLabel: 'Drop a PDF file to remove pages',        uploadDescription: 'Upload the PDF from which you want to delete pages',    actionLabel: 'Delete Selected Pages', resultLabel: 'Updated PDF',       steps: ['Upload a PDF file', 'Select pages to delete', 'Click "Delete Selected Pages" to apply'] },
  'extract-pages':   { acceptMultiple: false, uploadLabel: 'Drop a PDF file to extract pages',       uploadDescription: 'Upload the PDF from which you want to extract pages',   actionLabel: 'Extract Pages',         resultLabel: 'Extracted PDF',     steps: ['Upload a PDF file', 'Select pages to extract', 'Click "Extract Pages" to create a new PDF'] },
  reorder:           { acceptMultiple: false, uploadLabel: 'Drop a PDF file to reorder pages',       uploadDescription: 'Upload the PDF you want to rearrange',                  actionLabel: 'Save New Order',        resultLabel: 'Reordered PDF',     steps: ['Upload a PDF file', 'Drag & drop pages to reorder', 'Click "Save New Order" to apply'] },
  rotate:            { acceptMultiple: false, uploadLabel: 'Drop a PDF file to rotate pages',        uploadDescription: 'Upload the PDF with pages you want to rotate',          actionLabel: 'Rotate & Save',         resultLabel: 'Rotated PDF',       steps: ['Upload a PDF file', 'Select rotation angle per page', 'Click "Rotate & Save" to apply'] },
  'insert-blank':    { acceptMultiple: false, uploadLabel: 'Drop a PDF to insert blank pages',       uploadDescription: 'Upload the PDF where you want to add empty pages',      actionLabel: 'Insert Blank Pages',    resultLabel: 'Updated PDF',       steps: ['Upload a PDF file', 'Choose positions for blank pages', 'Click "Insert Blank Pages" to apply'] },
  'duplicate-pages': { acceptMultiple: false, uploadLabel: 'Drop a PDF to duplicate pages',          uploadDescription: 'Upload the PDF with pages you want to duplicate',       actionLabel: 'Duplicate Pages',       resultLabel: 'Updated PDF',       steps: ['Upload a PDF file', 'Select pages to duplicate', 'Click "Duplicate Pages" to apply'] },
  'reverse-order':   { acceptMultiple: false, uploadLabel: 'Drop a PDF to reverse page order',       uploadDescription: 'Upload the PDF to flip the page order',                 actionLabel: 'Reverse Order',         resultLabel: 'Reversed PDF',      steps: ['Upload a PDF file', 'Preview the reversed order', 'Click "Reverse Order" to apply'] },
  'split-by-size':   { acceptMultiple: false, uploadLabel: 'Drop a PDF to split by size',            uploadDescription: 'Upload the PDF to split into size-limited parts',       actionLabel: 'Split by Size',         resultLabel: 'Split Files',       steps: ['Upload a PDF file', 'Set max file size per part', 'Click "Split by Size" to split'] },
  'split-by-bookmarks': { acceptMultiple: false, uploadLabel: 'Drop a PDF to split by bookmarks',   uploadDescription: 'Upload a PDF with bookmarks/chapters to split',         actionLabel: 'Split by Bookmarks',    resultLabel: 'Split Files',       steps: ['Upload a PDF with bookmarks', 'Choose bookmark level to split at', 'Click "Split by Bookmarks"'] },

  // ── Security & Protection ──
  sign:              { acceptMultiple: false, uploadLabel: 'Drop a PDF file to sign',                uploadDescription: 'Upload the PDF you want to add a digital signature to', actionLabel: 'Apply Signature',       resultLabel: 'Signed PDF',        steps: ['Upload a PDF file', 'Draw, type, or upload your signature', 'Place the signature and click "Apply Signature"'] },
  redact:            { acceptMultiple: false, uploadLabel: 'Drop a PDF file to redact',              uploadDescription: 'Upload the PDF with sensitive content to black out',     actionLabel: 'Apply Redaction',       resultLabel: 'Redacted PDF',      steps: ['Upload a PDF file', 'Select areas or text to redact', 'Click "Apply Redaction" — this is permanent'] },
  'remove-hidden-data': { acceptMultiple: false, uploadLabel: 'Drop a PDF to sanitize',             uploadDescription: 'Upload the PDF to remove all hidden data',              actionLabel: 'Sanitize PDF',          resultLabel: 'Sanitized PDF',     steps: ['Upload a PDF file', 'Review hidden data found', 'Click "Sanitize PDF" to remove all hidden content'] },
  certificate:       { acceptMultiple: false, uploadLabel: 'Drop a PDF to certificate-sign',         uploadDescription: 'Upload the PDF and your .pfx/.p12 certificate',         actionLabel: 'Sign with Certificate', resultLabel: 'Certificate-Signed PDF', steps: ['Upload a PDF file', 'Upload your digital certificate (.pfx/.p12)', 'Click "Sign with Certificate"'] },

  // ── Convert ──
  'pdf-to-images':   { acceptMultiple: false, uploadLabel: 'Drop a PDF file to convert',             uploadDescription: 'Upload the PDF you want to convert to images',          actionLabel: 'Convert to Images',     resultLabel: 'Image Files',       steps: ['Upload a PDF file', 'Choose image format & quality', 'Click "Convert to Images" to download'] },
  'images-to-pdf':   { acceptMultiple: true,  acceptTypes: '.png,.jpg,.jpeg,.webp,.gif,.bmp,image/*', uploadLabel: 'Drop image files here', uploadDescription: 'Upload PNG, JPEG, WebP images to combine into PDF', actionLabel: 'Create PDF', resultLabel: 'Combined PDF', steps: ['Upload image files', 'Drag to reorder if needed', 'Click "Create PDF" to combine'] },
  'pdf-to-word':     { acceptMultiple: false, uploadLabel: 'Drop a PDF to convert to Word',          uploadDescription: 'Upload the PDF you want to convert to DOCX',            actionLabel: 'Convert to Word',       resultLabel: 'Word Document',     steps: ['Upload a PDF file', 'Choose pages to convert (optional)', 'Click "Convert to Word" to download .docx'] },
  'pdf-to-excel':    { acceptMultiple: false, uploadLabel: 'Drop a PDF with tables',                 uploadDescription: 'Upload the PDF with tables to extract to Excel',        actionLabel: 'Convert to Excel',      resultLabel: 'Excel Spreadsheet', steps: ['Upload a PDF with tables', 'Select pages with tables', 'Click "Convert to Excel" to download .xlsx'] },
  'pdf-to-text':     { acceptMultiple: false, uploadLabel: 'Drop a PDF to extract text',             uploadDescription: 'Upload the PDF to extract all text content',            actionLabel: 'Extract Text',          resultLabel: 'Text File',         steps: ['Upload a PDF file', 'Choose pages to extract from', 'Click "Extract Text" to download .txt'] },
  'pdf-to-csv':      { acceptMultiple: false, uploadLabel: 'Drop a PDF with tables',                 uploadDescription: 'Upload the PDF to extract tables as CSV',               actionLabel: 'Extract to CSV',        resultLabel: 'CSV Files',         steps: ['Upload a PDF with tables', 'Choose pages and CSV options (optional)', 'Click "Extract to CSV", then download your files'] },
  'pdf-to-html':     { acceptMultiple: false, uploadLabel: 'Drop a PDF to convert to HTML',          uploadDescription: 'Upload the PDF to convert into a web page',             actionLabel: 'Convert to HTML',       resultLabel: 'HTML File',         steps: ['Upload a PDF file', 'Choose pages to convert (optional)', 'Click "Convert to HTML" to download'] },
  'pdf-to-markdown': { acceptMultiple: false, uploadLabel: 'Drop a PDF to convert to Markdown',      uploadDescription: 'Upload the PDF to extract content as Markdown',         actionLabel: 'Convert to Markdown',   resultLabel: 'Markdown File',     steps: ['Upload a PDF file', 'Choose pages to convert (optional)', 'Click "Convert to Markdown" to download .md'] },
  'pdf-to-pptx':     { acceptMultiple: false, uploadLabel: 'Drop a PDF to convert to PowerPoint',    uploadDescription: 'Upload the PDF to convert to presentation slides',      actionLabel: 'Convert to PowerPoint', resultLabel: 'PowerPoint File',   steps: ['Upload a PDF file', 'Choose slide options', 'Click "Convert to PowerPoint" to download .pptx'] },
  'html-to-pdf':     { acceptMultiple: false, acceptTypes: '.html,.htm,text/html', uploadLabel: 'Drop an HTML file', uploadDescription: 'Upload an HTML file to convert to PDF', actionLabel: 'Convert to PDF', resultLabel: 'PDF Document', steps: ['Choose a saved .html or .htm file', 'Click "Convert to PDF"', 'Download the PDF'] },
  'word-to-pdf':     { acceptMultiple: false, acceptTypes: '.docx', uploadLabel: 'Drop a Word document', uploadDescription: 'Upload a .docx file to convert to PDF', actionLabel: 'Convert to PDF', resultLabel: 'PDF Document', steps: ['Choose a .docx document', 'Click "Convert to PDF"', 'Download the PDF'] },
  'excel-to-pdf':    { acceptMultiple: false, acceptTypes: '.xls,.xlsx', uploadLabel: 'Drop an Excel file', uploadDescription: 'Upload an .xls or .xlsx file to convert its visible sheets', actionLabel: 'Convert to PDF', resultLabel: 'PDF Document', steps: ['Choose an .xls or .xlsx workbook', 'Click "Convert to PDF"', 'Download the PDF'] },

  // ── Edit & Enhance ──
  compress:          { acceptMultiple: false, uploadLabel: 'Drop a PDF file to compress',            uploadDescription: 'Upload the PDF you want to reduce in size',             actionLabel: 'Compress PDF',          resultLabel: 'Compressed PDF',    steps: ['Upload a PDF file', 'Choose compression level', 'Click "Compress PDF" to reduce size'] },
  'add-watermark':   { acceptMultiple: false, uploadLabel: 'Drop a PDF file to watermark',           uploadDescription: 'Upload the PDF you want to add a watermark to',         actionLabel: 'Add Watermark',         resultLabel: 'Watermarked PDF',   steps: ['Upload a PDF file', 'Configure watermark text or image', 'Click "Add Watermark" to apply'] },
  'page-numbers':    { acceptMultiple: false, uploadLabel: 'Drop a PDF to add page numbers',         uploadDescription: 'Upload the PDF you want to number',                     actionLabel: 'Add Page Numbers',      resultLabel: 'Numbered PDF',      steps: ['Upload a PDF file', 'Choose position, style, and starting number', 'Click "Add Page Numbers" to apply'] },
  crop:              { acceptMultiple: false, uploadLabel: 'Drop a PDF file to crop',                uploadDescription: 'Upload the PDF with pages to crop or trim',             actionLabel: 'Crop Pages',            resultLabel: 'Cropped PDF',       steps: ['Upload a PDF file', 'Set the crop margins and choose the pages', 'Click "Crop Pages" to apply'] },
  resize:            { acceptMultiple: false, uploadLabel: 'Drop a PDF file to resize',              uploadDescription: 'Upload the PDF to change page dimensions',              actionLabel: 'Resize Pages',          resultLabel: 'Resized PDF',       steps: ['Upload a PDF file', 'Choose target page size (A4, Letter, custom)', 'Click "Resize Pages" to apply'] },
  grayscale:         { acceptMultiple: false, uploadLabel: 'Drop a PDF to convert to grayscale',     uploadDescription: 'Upload the PDF to convert to black & white',            actionLabel: 'Convert to Grayscale',  resultLabel: 'Grayscale PDF',     steps: ['Upload a PDF file', 'Preview grayscale conversion', 'Click "Convert to Grayscale" to apply'] },
  'invert-colors':   { acceptMultiple: false, uploadLabel: 'Drop a PDF to invert colors',            uploadDescription: 'Upload the PDF to invert colors (dark mode)',           actionLabel: 'Invert Colors',         resultLabel: 'Inverted PDF',      steps: ['Upload a PDF file', 'Preview inverted output', 'Click "Invert Colors" to apply'] },
  flatten:           { acceptMultiple: false, uploadLabel: 'Drop a PDF file to flatten',             uploadDescription: 'Upload a PDF with forms or annotations to flatten',     actionLabel: 'Flatten PDF',           resultLabel: 'Flattened PDF',     steps: ['Upload a PDF file', 'Choose what to flatten (forms, annotations, or both)', 'Click "Flatten PDF" to apply'] },
  'remove-annotations': { acceptMultiple: false, uploadLabel: 'Drop a PDF to remove annotations',   uploadDescription: 'Upload the PDF to strip all comments and highlights',   actionLabel: 'Remove Annotations',    resultLabel: 'Clean PDF',         steps: ['Upload a PDF file', 'Choose which annotation types to remove', 'Click "Remove Annotations" to apply'] },

  // ── Content & Media ──
  'extract-images':  { acceptMultiple: false, uploadLabel: 'Drop a PDF to extract images',           uploadDescription: 'Upload the PDF to pull out all embedded images',        actionLabel: 'Extract Images',        resultLabel: 'Image Files',       steps: ['Upload a PDF file', 'Choose image format (PNG/JPEG)', 'Click "Extract Images" to download all'] },
  'remove-images':   { acceptMultiple: false, uploadLabel: 'Drop a PDF to remove images',            uploadDescription: 'Upload the PDF to strip all images (keep text)',        actionLabel: 'Remove Images',         resultLabel: 'Text-Only PDF',     steps: ['Upload a PDF file', 'Nothing to configure: every image on every page is removed', 'Click "Remove Images" to apply'] },
  'optimize-images': { acceptMultiple: false, uploadLabel: 'Drop a PDF to optimize images',          uploadDescription: 'Upload the PDF to downscale/optimize embedded images',  actionLabel: 'Optimize Images',       resultLabel: 'Optimized PDF',     steps: ['Upload a PDF file', 'Choose quality/resolution target', 'Click "Optimize Images" to apply'] },
  'add-qr-code':     { acceptMultiple: false, uploadLabel: 'Drop a PDF to add a QR code',            uploadDescription: 'Upload the PDF to insert QR codes on pages',            actionLabel: 'Add QR Code',           resultLabel: 'Updated PDF',       steps: ['Upload a PDF file', 'Enter QR content (URL, text) & position', 'Click "Add QR Code" to apply'] },
  'add-barcode':     { acceptMultiple: false, uploadLabel: 'Drop a PDF to add a barcode',            uploadDescription: 'Upload the PDF to insert barcodes on pages',            actionLabel: 'Add Barcode',           resultLabel: 'Updated PDF',       steps: ['Upload a PDF file', 'Enter barcode data & choose type', 'Click "Add Barcode" to apply'] },
  'add-bookmarks':   { acceptMultiple: false, uploadLabel: 'Drop a PDF to add bookmarks',            uploadDescription: 'Upload the PDF to create or edit bookmarks',            actionLabel: 'Save Bookmarks',        resultLabel: 'Bookmarked PDF',    steps: ['Upload a PDF file', 'Add/edit bookmark entries', 'Click "Save Bookmarks" to apply'] },
  'add-hyperlinks':  { acceptMultiple: false, uploadLabel: 'Drop a PDF to add hyperlinks',           uploadDescription: 'Upload the PDF to add clickable links',                 actionLabel: 'Apply Links',           resultLabel: 'Updated PDF',       steps: ['Upload a PDF file', 'Add link areas with URLs', 'Click "Apply Links" to save'] },
  'add-attachments': { acceptMultiple: false, uploadLabel: 'Drop a PDF to embed attachments',        uploadDescription: 'Upload the PDF to embed files inside it',               actionLabel: 'Embed Files',           resultLabel: 'Updated PDF',       steps: ['Upload a PDF file', 'Add files to embed', 'Click "Embed Files" to save'] },

  // ── Forms & Signing ──
  'fill-sign':       { acceptMultiple: false, uploadLabel: 'Drop a PDF form to fill & sign',         uploadDescription: 'Upload the PDF form you want to fill out',              actionLabel: 'Save Filled PDF',       resultLabel: 'Filled PDF',        steps: ['Upload a PDF form', 'Fill in fields and add your signature', 'Click "Save Filled PDF" to download'] },
  stamp:             { acceptMultiple: false, uploadLabel: 'Drop a PDF file to stamp',               uploadDescription: 'Upload the PDF to add a stamp',                        actionLabel: 'Apply Stamp',           resultLabel: 'Stamped PDF',       steps: ['Upload a PDF file', 'Choose stamp type, text, and placement', 'Click "Apply Stamp" to save'] },
  'bates-numbering': { acceptMultiple: false, uploadLabel: 'Drop a PDF for Bates numbering',         uploadDescription: 'Upload the PDF to add sequential Bates numbers',        actionLabel: 'Apply Bates Numbers',   resultLabel: 'Numbered PDF',      steps: ['Upload a PDF file', 'Set prefix, starting number, and position', 'Click "Apply Bates Numbers"'] },
  'create-form':     { acceptMultiple: false, uploadLabel: 'Drop a PDF to add form fields',          uploadDescription: 'Upload the PDF to add interactive form fields',          actionLabel: 'Save Form PDF',         resultLabel: 'Form PDF',          steps: ['Upload a PDF file', 'Add text fields, checkboxes, dropdowns', 'Click "Save Form PDF" to download'] },

  // ── OCR & Text ──
  ocr:               { acceptMultiple: false, uploadLabel: 'Drop a scanned PDF or image',            uploadDescription: 'Upload a scanned document to extract text via OCR',     actionLabel: 'Run OCR',               resultLabel: 'Recognized PDF',    steps: ['Upload a scanned PDF or image', 'Select language for recognition', 'Click "Run OCR" to extract text'] },
  'searchable-pdf':  { acceptMultiple: false, uploadLabel: 'Drop a scanned PDF',                     uploadDescription: 'Upload a scanned PDF to add searchable text layer',     actionLabel: 'Make Searchable',       resultLabel: 'Searchable PDF',    steps: ['Upload a scanned PDF', 'Select recognition language', 'Click "Make Searchable" to add text layer'] },

  // ── Analyze & Optimize ──
  compare:           { acceptMultiple: true,  uploadLabel: 'Drop two PDF files to compare',          uploadDescription: 'Upload two PDF files to highlight differences',         actionLabel: 'Compare PDFs',          resultLabel: 'Comparison Report', steps: ['Upload exactly 2 PDF files', 'Review comparison settings', 'Click "Compare PDFs" to see differences'] },
  repair:            { acceptMultiple: false, uploadLabel: 'Drop a corrupted PDF file',              uploadDescription: 'Upload the PDF that is damaged or won\'t open',         actionLabel: 'Repair PDF',            resultLabel: 'Repaired PDF',      steps: ['Upload the corrupted PDF file', 'Wait for automatic analysis', 'Click "Repair PDF" to attempt recovery'] },
  metadata:          { acceptMultiple: false, uploadLabel: 'Drop a PDF to edit metadata',            uploadDescription: 'Upload the PDF to view or modify document properties',  actionLabel: 'Save Metadata',         resultLabel: 'Updated PDF',       steps: ['Upload a PDF file', 'Edit title, author, subject, keywords', 'Click "Save Metadata" to apply changes'] },
  'pdf-statistics':  { acceptMultiple: false, uploadLabel: 'Drop a PDF to analyze',                  uploadDescription: 'Upload the PDF to see detailed stats',                  actionLabel: 'Analyze PDF',           resultLabel: 'Analysis Report',   steps: ['Upload a PDF file', 'Wait for automatic analysis', 'View page count, word count, fonts, images, file size breakdown'] },
  linearize:         { acceptMultiple: false, uploadLabel: 'Drop a PDF to linearize',                uploadDescription: 'Upload the PDF to optimize for fast web viewing',       actionLabel: 'Linearize PDF',         resultLabel: 'Linearized PDF',    steps: ['Upload a PDF file', 'Preview optimization', 'Click "Linearize PDF" to apply'] },
  'color-space':     { acceptMultiple: false, uploadLabel: 'Drop a PDF to convert colors',           uploadDescription: 'Upload the PDF to convert between RGB and CMYK',        actionLabel: 'Convert Colors',        resultLabel: 'Converted PDF',     steps: ['Upload a PDF file', 'Choose target color space (RGB or CMYK)', 'Click "Convert Colors" to apply'] },
  accessibility:     { acceptMultiple: false, uploadLabel: 'Drop a PDF for accessibility check',     uploadDescription: 'Upload the PDF to check WCAG/508 compliance',           actionLabel: 'Check Accessibility',   resultLabel: 'Accessibility Report', steps: ['Upload a PDF file', 'Run automated checks', 'Review accessibility issues and recommendations'] },
  pdfa:              { acceptMultiple: false, uploadLabel: 'Drop a PDF to convert to PDF/A',         uploadDescription: 'Upload the PDF to convert to archival format',          actionLabel: 'Convert to PDF/A',      resultLabel: 'PDF/A Document',    steps: ['Upload a PDF file', 'Choose PDF/A conformance level', 'Click "Convert to PDF/A" to save'] },
  pdfx:              { acceptMultiple: false, uploadLabel: 'Drop a PDF to convert to PDF/X',         uploadDescription: 'Upload the PDF for print-ready output',                 actionLabel: 'Convert to PDF/X',      resultLabel: 'PDF/X Document',    steps: ['Upload a PDF file', 'Choose PDF/X profile', 'Click "Convert to PDF/X" to save'] },
  validate:          { acceptMultiple: false, uploadLabel: 'Drop a PDF to validate',                 uploadDescription: 'Upload the PDF to check structure and compliance',       actionLabel: 'Validate PDF',          resultLabel: 'Validation Report', steps: ['Upload a PDF file', 'Choose validation profile', 'Click "Validate PDF" to check compliance'] },
};

/** Done-card summary for compress / optimize-images / remove-images (sizes in bytes). */
interface EnhanceStats {
  originalSize: number;
  resultSize: number;
  /** The tool could not make the file smaller and returned the original. */
  unchanged: boolean;
  imagesFound?: number;
  imagesChanged?: number;
}

// Tools whose settings need the page count right after upload (page grids, selectors, position
// defaults). Add an id here to get the shared loader + friendly "cannot open" errors for free.
const PAGE_COUNT_TOOLS = new Set([
  'split', 'extract-pages', 'delete-pages', 'reorder', 'rotate', 'insert-blank', 'duplicate-pages', 'reverse-order',
  'pdf-to-images', 'add-bookmarks', 'add-hyperlinks', 'crop', 'add-watermark',
]);

// Text converters share one "Pages to convert" field; their page count comes from pdf.js (see
// handleFiles) because pdf.js, unlike pdf-lib, opens owner-restricted PDFs that they convert fine.
const TEXT_CONVERT_TOOLS = new Set(['pdf-to-word', 'pdf-to-text', 'pdf-to-html', 'pdf-to-markdown']);
const isTextConvertRangeValid = (range: string, totalPages: number): boolean => {
  try {
    selectPages(range, totalPages);
    return true;
  } catch {
    return false;
  }
};

// Table / slide converters: same pdf.js page count (owner-restricted PDFs convert fine), own
// "Pages to convert" field plus CSV / slide options.
const TABLE_CONVERT_TOOLS = new Set(['pdf-to-excel', 'pdf-to-csv', 'pdf-to-pptx']);
const isTableConvertRangeValid = (range: string, totalPages: number): boolean => {
  try {
    selectTablePages(range, totalPages);
    return true;
  } catch {
    return false;
  }
};

// Magic-byte checks per extension. File.type is not trusted: pickers report '' or
// application/octet-stream for real PDFs, and a .docx renamed to .pdf keeps its ZIP header.
const FILE_SIGNATURES: Array<{ ext: RegExp; matches: (head: Uint8Array) => boolean }> = [
  { ext: /\.pdf$/i, matches: hasPdfHeader },
  { ext: /\.(docx|xlsx|pptx)$/i, matches: (h) => h[0] === 0x50 && h[1] === 0x4b },
  { ext: /\.(doc|xls)$/i, matches: (h) => h[0] === 0xd0 && h[1] === 0xcf && h[2] === 0x11 && h[3] === 0xe0 },
  { ext: /\.png$/i, matches: (h) => h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4e && h[3] === 0x47 },
  { ext: /\.jpe?g$/i, matches: (h) => h[0] === 0xff && h[1] === 0xd8 },
  { ext: /\.gif$/i, matches: (h) => h[0] === 0x47 && h[1] === 0x49 && h[2] === 0x46 },
  { ext: /\.bmp$/i, matches: (h) => h[0] === 0x42 && h[1] === 0x4d },
  { ext: /\.webp$/i, matches: (h) => h[8] === 0x57 && h[9] === 0x45 && h[10] === 0x42 && h[11] === 0x50 },
];

/** Extensions listed in an <input accept> value (".pdf,application/pdf" -> [".pdf"]). */
function acceptedExtensions(accept: string): string[] {
  return accept.split(',').map((p) => p.trim().toLowerCase()).filter((p) => p.startsWith('.'));
}

/** Human label for the accepted types: ".pdf" -> "PDF", ".html,.htm" -> "HTML / HTM". */
function acceptedTypesLabel(accept: string): string {
  const exts = acceptedExtensions(accept).map((e) => e.slice(1).toUpperCase());
  return Array.from(new Set(exts)).join(' / ') || 'PDF';
}

/**
 * Whether a dropped/picked file belongs to this tool: the extension must be in the accept list and,
 * for extensions with a known signature, the first bytes must match it. Zero-byte files pass here
 * (there is nothing to sniff) and are reported as empty by the loader / the run instead.
 */
async function isAcceptedFile(file: File, accept: string): Promise<boolean> {
  const exts = acceptedExtensions(accept);
  const name = file.name.toLowerCase();
  if (exts.length > 0 && !exts.some((e) => name.endsWith(e))) return false;
  const rule = FILE_SIGNATURES.find((r) => r.ext.test(name));
  if (!rule || file.size === 0) return true;
  try {
    const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
    return rule.matches(head);
  } catch {
    return false;
  }
}

// grayscale / invert-colors: English fallbacks of the option labels (locale keys tools.settings.<toolId>.*)
const GRAYSCALE_METHOD_LABELS: Record<GrayscaleMethod, string> = { luminosity: 'Luminosity', average: 'Average', desaturation: 'Desaturation' };
const INVERT_MODE_LABELS: Record<InvertMode, string> = { full: 'Full Invert', smart: 'Dark Mode (Smart)', sepia: 'Sepia' };
const RASTER_DPI_CHOICES = [100, 150, 200] as const;
type RasterDpi = (typeof RASTER_DPI_CHOICES)[number];
const RASTER_DPI_LABELS: Record<RasterDpi, string> = { 100: 'Draft (100 DPI)', 150: 'Standard (150 DPI)', 200: 'High (200 DPI)' };

export default function ToolView({ tool, onBack, titleAs = 'h2' }: ToolViewProps) {
  const TitleTag = titleAs;
  const { locale, t } = useAppTranslations();
  const tr = useCallback((key: string, fallback: string) => (t(key) === key ? fallback : t(key)), [t]);
  const [files, setFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const [mergedPdfBytes, setMergedPdfBytes] = useState<Uint8Array | null>(null);
  const [splitPdfResults, setSplitPdfResults] = useState<Array<{ bytes: Uint8Array; filename: string }> | null>(null);
  const [processedPdfBytes, setProcessedPdfBytes] = useState<Uint8Array | null>(null);
  const [processedText, setProcessedText] = useState<string | null>(null);
  const [processedCsvFiles, setProcessedCsvFiles] = useState<Array<{ bytes: Uint8Array; filename: string }> | null>(null);
  const [csvDelimiter, setCsvDelimiter] = useState<CsvDelimiter>(','); // pdf-to-csv: field separator
  const [csvQuoteChar, setCsvQuoteChar] = useState<CsvQuoteChar>('"'); // pdf-to-csv: quote character
  const [csvSeparateFiles, setCsvSeparateFiles] = useState<boolean>(false); // pdf-to-csv: one CSV per page (ZIP)
  const [pptxSlideSize, setPptxSlideSize] = useState<PptxSlideSize>('page'); // pdf-to-pptx: slide size
  const [pageRange, setPageRange] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [totalPages, setTotalPages] = useState<number | null>(null);
  const [pageRangeWarning, setPageRangeWarning] = useState<string | null>(null);
  const [splitEveryN, setSplitEveryN] = useState<string>('1'); // For split: "every N pages" quick action
  const [pageOrder, setPageOrder] = useState<number[]>([]); // For reorder: array of original indices in new order
  const [pageRotations, setPageRotations] = useState<{ [pageNumber: number]: number }>({}); // For rotate: map of page number to rotation
  const [insertPosition, setInsertPosition] = useState<'beginning' | 'end' | 'after'>('end'); // For insert-blank: position to insert
  const [numberOfBlankPages, setNumberOfBlankPages] = useState<number>(1); // For insert-blank: number of blank pages
  const [afterPageNumber, setAfterPageNumber] = useState<number>(1); // For insert-blank: page number when position is 'after'
  const [duplicatePageRange, setDuplicatePageRange] = useState<string>(''); // For duplicate-pages: page range to duplicate
  const [numberOfCopies, setNumberOfCopies] = useState<number>(1); // For duplicate-pages: number of copies
  // Raw text of the three number fields while the user types. The numeric state above is only
  // updated with valid values, so clearing a field no longer snaps it back to "1" mid-typing
  // (typing 5 produced 15 blank pages). Any change of the numeric value (reset, upload, +/- buttons)
  // is mirrored back into the text.
  const [numberOfBlankPagesText, setNumberOfBlankPagesText] = useState<string>('1');
  const [afterPageNumberText, setAfterPageNumberText] = useState<string>('1');
  const [numberOfCopiesText, setNumberOfCopiesText] = useState<string>('1');
  useEffect(() => { setNumberOfBlankPagesText(String(numberOfBlankPages)); }, [numberOfBlankPages]);
  useEffect(() => { setAfterPageNumberText(String(afterPageNumber)); }, [afterPageNumber]);
  useEffect(() => { setNumberOfCopiesText(String(numberOfCopies)); }, [numberOfCopies]);
  const [maxFileSize, setMaxFileSize] = useState<string>('10 MB'); // For split-by-size: maximum file size (preset)
  const [customSizeValue, setCustomSizeValue] = useState<string>('10'); // For split-by-size: custom size number
  const [customSizeUnit, setCustomSizeUnit] = useState<string>('MB'); // For split-by-size: custom size unit (KB, MB, GB)
  const [useCustomSize, setUseCustomSize] = useState<boolean>(false); // For split-by-size: whether to use custom size
  const [oversizedParts, setOversizedParts] = useState<Array<{ filename: string; bytes: number; page: number }>>([]); // For split-by-size: parts whose single page alone exceeds the limit
  const [bookmarkLevel, setBookmarkLevel] = useState<number>(1); // For split-by-bookmarks: bookmark level to split at
  const [bookmarkInfo, setBookmarkInfo] = useState<BookmarkInfo | null>(null); // For split-by-bookmarks: bookmark info
  const [signatureType, setSignatureType] = useState<'draw' | 'type' | 'image'>('draw'); // For sign: signature type
  const [signatureData, setSignatureData] = useState<string>(''); // For sign: signature data (data URL or text)
  const [signaturePage, setSignaturePage] = useState<number>(1); // For sign: page number (1-based)
  const [signatureX, setSignatureX] = useState<number>(0.5); // For sign: X position (0-1)
  const [signatureY, setSignatureY] = useState<number>(0.5); // For sign: Y position (0-1)
  const [typedSignature, setTypedSignature] = useState<string>(''); // For sign: typed signature text
  const [signatureFontSize, setSignatureFontSize] = useState<number>(24); // For sign: font size for typed signature
  const [signatureWidthPts, setSignatureWidthPts] = useState<number>(200); // For sign: width in PDF points
  const [signatureHeightPts, setSignatureHeightPts] = useState<number>(80); // For sign: height in PDF points
  const [signatureFontSizeDraft, setSignatureFontSizeDraft] = useState<string | null>(null); // For sign: Font Size field text while typing (clamped on blur)
  // For sign: the signature itself is not document-specific, so it survives replacing the PDF
  // (resetToolState clears everything, handleFiles restores these four from the ref).
  const signatureKeepRef = useRef({ type: signatureType, data: signatureData, typed: typedSignature, fontSize: signatureFontSize });
  signatureKeepRef.current = { type: signatureType, data: signatureData, typed: typedSignature, fontSize: signatureFontSize };
  const [isSignaturePadOpen, setIsSignaturePadOpen] = useState<boolean>(false);
  const [isPositionSelectorOpen, setIsPositionSelectorOpen] = useState<boolean>(false);
  const [isRedactSelectorOpen, setIsRedactSelectorOpen] = useState<boolean>(false);
  const [redactions, setRedactions] = useState<RedactionArea[]>([]);
  const [hiddenDataReport, setHiddenDataReport] = useState<HiddenDataReport | null>(null); // For remove-hidden-data: detection pass result
  const [hiddenDataScan, setHiddenDataScan] = useState<'idle' | 'scanning' | 'done' | 'failed'>('idle');
  const [certificateFile, setCertificateFile] = useState<File | null>(null);
  const [certificatePassword, setCertificatePassword] = useState<string>('');
  const [certificateReason, setCertificateReason] = useState<string>('');
  const [certificateLocation, setCertificateLocation] = useState<string>('');
  const [imageFormat, setImageFormat] = useState<ImageFormat>('PNG'); // For pdf-to-images: image format
  const [imageQuality, setImageQuality] = useState<number>(0.92); // For pdf-to-images: image quality (0-1)
  const [imageScale, setImageScale] = useState<number>(2); // For pdf-to-images: scale factor
  const [imageResults, setImageResults] = useState<ImageResult[] | null>(null); // For pdf-to-images: converted images
  const [extractedImages, setExtractedImages] = useState<ExtractedImageFile[] | null>(null); // For extract-images: extracted images
  const dragFileIndexRef = useRef<number | null>(null); // File-list row being dragged (multi-file tools: reorder)
  const [extractImageFormat, setExtractImageFormat] = useState<'PNG' | 'JPEG'>('PNG'); // For extract-images: output format
  const [compressionLevel, setCompressionLevel] = useState<'low' | 'medium' | 'high'>('medium'); // For compress: compression level
  const [optimizeImageQuality, setOptimizeImageQuality] = useState(75); // 10–100 for optimize-images JPEG quality
  const [optimizeTargetProfile, setOptimizeTargetProfile] = useState<'screen' | 'ebook' | 'print'>('ebook');
  const [enhanceStats, setEnhanceStats] = useState<EnhanceStats | null>(null); // compress / optimize-images / remove-images: Done-card summary
  const [qrContent, setQrContent] = useState('https://');
  const [qrSizeMm, setQrSizeMm] = useState(30);
  const [qrPosition, setQrPosition] = useState({ x: 0.88, y: 0.9 });
  const [qrPageRange, setQrPageRange] = useState('');
  const [qrPreviewPage, setQrPreviewPage] = useState(1);
  const [barcodeData, setBarcodeData] = useState('1234567890128');
  const [barcodeFormat, setBarcodeFormat] = useState<BarcodeFormat>('CODE128');
  const [barcodePosition, setBarcodePosition] = useState({ x: 0.5, y: 0.92 });
  const [barcodeWidthMm, setBarcodeWidthMm] = useState(55);
  const [barcodeHeightMm, setBarcodeHeightMm] = useState(18);
  const [barcodePageRange, setBarcodePageRange] = useState('');
  const [barcodePreviewPage, setBarcodePreviewPage] = useState(1);
  const [bookmarkRows, setBookmarkRows] = useState<Array<{ id: string; title: string; pageNumber: number; level: number }>>([
    { id: 'bm-1', title: 'Chapter 1', pageNumber: 1, level: 0 },
  ]);
  const [bookmarksFromFile, setBookmarksFromFile] = useState(0); // add-bookmarks: entries pre-filled from the PDF's outline
  const [hyperlinkWarning, setHyperlinkWarning] = useState<string | null>(null); // add-hyperlinks: non-fatal label problems
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]); // add-attachments: files to embed
  const [hyperlinkRows, setHyperlinkRows] = useState<
    Array<{ id: string; url: string; label: string; pageNumber: number; rect: { x: number; y: number; w: number; h: number } }>
  >([
    {
      id: 'hl-1',
      url: 'https://example.com',
      label: 'Example',
      pageNumber: 1,
      rect: { x: 0.08, y: 0.88, w: 0.42, h: 0.07 },
    },
  ]);
  const [hyperlinkPreviewPage, setHyperlinkPreviewPage] = useState(1);
  const [selectedHyperlinkId, setSelectedHyperlinkId] = useState('hl-1');
  const [grayscaleMethod, setGrayscaleMethod] = useState<GrayscaleMethod>('luminosity'); // For grayscale: pixel formula
  const [invertMode, setInvertMode] = useState<InvertMode>('full'); // For invert-colors: inversion mode
  const [rasterDpi, setRasterDpi] = useState<RasterDpi>(150); // For grayscale / invert-colors: resolution of the page images
  const [rasterProgress, setRasterProgress] = useState<{ done: number; total: number } | null>(null); // For grayscale / invert-colors: pages done
  const [rasterPreview, setRasterPreview] = useState<{ before: string; after: string } | 'loading' | 'failed' | null>(null); // For grayscale / invert-colors: page 1 before/after
  // For grayscale / invert-colors: the before/after preview of page 1 follows the file and the chosen method/mode.
  useEffect(() => {
    if (tool.id !== 'grayscale' && tool.id !== 'invert-colors') return;
    const file = files[0];
    if (!file) {
      setRasterPreview(null);
      return;
    }
    let cancelled = false;
    setRasterPreview('loading');
    const transform = tool.id === 'grayscale' ? grayscaleTransform(grayscaleMethod) : invertTransform(invertMode);
    renderPagePreview(file, { maxWidth: 280, transform })
      .then((p) => { if (!cancelled) setRasterPreview({ before: p.before, after: p.after }); })
      .catch(() => { if (!cancelled) setRasterPreview('failed'); });
    return () => { cancelled = true; };
  }, [tool.id, files, grayscaleMethod, invertMode]);
  const [pageNumberPosition, setPageNumberPosition] = useState<'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right'>('bottom-center'); // For page-numbers: position
  const [pageNumberStart, setPageNumberStart] = useState<number>(1); // For page-numbers: starting number
  // Number boxes keep what the user typed (so a field can be cleared and retyped) and are parsed/clamped on use.
  const [pageNumberStartDraft, setPageNumberStartDraft] = useState<string>('1');
  const [pageNumberFormat, setPageNumberFormat] = useState<PageNumberFormatKey>('number');
  const [pageNumberFontSize, setPageNumberFontSize] = useState<string>(String(PAGE_NUMBER_FONT_SIZE.default));
  const [pageNumberSkipFirst, setPageNumberSkipFirst] = useState<string>('0');
  const [pageNumberMargin, setPageNumberMargin] = useState<string>(String(PAGE_NUMBER_MARGIN.default));
  // Load watermarks from localStorage on mount or when tool changes
  const [watermarks, setWatermarks] = useState<WatermarkConfig[]>([]);

  // Load watermarks from localStorage when tool becomes 'add-watermark'
  useEffect(() => {
    if (tool.id === 'add-watermark' && typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('pdfeditor_watermarks');
        if (saved) {
          const parsed: unknown = JSON.parse(saved);
          // Anything but an array of watermark-shaped entries (schema drift, another script using
          // the key, a hand-edited value) would crash the render; drop it instead.
          const valid = Array.isArray(parsed)
            ? (parsed.filter(
                (w) => w && typeof w === 'object' && typeof (w as { id?: unknown }).id === 'string' && ((w as { type?: unknown }).type === 'text' || (w as { type?: unknown }).type === 'image'),
              ) as WatermarkConfig[])
            : [];
          // imageDataUrl is already saved, imageFile will be null (we'll use imageDataUrl)
          setWatermarks(valid);
          if (!Array.isArray(parsed)) localStorage.removeItem('pdfeditor_watermarks');
        }
      } catch (e) {
        console.error('Error loading watermarks from localStorage:', e);
        setWatermarks([]);
      }
    } else {
      // Clear watermarks when switching to a different tool
      setWatermarks([]);
    }
  }, [tool.id]);

  // Watermarks persist across files: a page filter saved for document A is clamped to document B
  // (and dropped when nothing is left) so the user sees what will really be stamped.
  useEffect(() => {
    if (tool.id !== 'add-watermark' || !totalPages) return;
    setWatermarks((current) => {
      let changed = false;
      const next = current.map((w) => {
        if (!w.pages || w.pages.length === 0) return w;
        const pages = w.pages.filter((p) => Number.isInteger(p) && p >= 1 && p <= totalPages);
        if (pages.length === w.pages.length) return w;
        changed = true;
        return { ...w, pages: pages.length > 0 ? pages : undefined };
      });
      return changed ? next : current;
    });
  }, [tool.id, totalPages]);
  
  // Save watermarks to localStorage whenever they change (only for add-watermark tool)
  useEffect(() => {
    if (tool.id === 'add-watermark' && typeof window !== 'undefined') {
      try {
        // Remove imageFile before saving (we keep imageDataUrl instead)
        const watermarksToSave = watermarks.map(w => {
          const { imageFile, ...rest } = w;
          return rest;
        });
        localStorage.setItem('pdfeditor_watermarks', JSON.stringify(watermarksToSave));
      } catch (e) {
        console.error('Error saving watermarks to localStorage:', e);
      }
    }
  }, [watermarks, tool.id]);

  useEffect(() => {
    if (tool.id !== 'add-bookmarks' || !totalPages) return;
    setBookmarkRows((rows) =>
      rows.map((r) => ({
        ...r,
        pageNumber: Math.min(Math.max(1, r.pageNumber), totalPages),
      })),
    );
  }, [tool.id, totalPages]);

  useEffect(() => {
    if (tool.id !== 'add-hyperlinks' || !totalPages) return;
    setHyperlinkRows((rows) =>
      rows.map((r) => ({
        ...r,
        pageNumber: Math.min(Math.max(1, r.pageNumber), totalPages),
        rect: clampHyperlinkRect(r.rect),
      })),
    );
    setHyperlinkPreviewPage((p) => Math.min(Math.max(1, p), totalPages));
  }, [tool.id, totalPages]);

  function clampHyperlinkRect(rect: { x: number; y: number; w: number; h: number }) {
    const w = Math.max(0.02, Math.min(1, rect.w));
    const h = Math.max(0.02, Math.min(1, rect.h));
    const x = Math.max(0, Math.min(1 - w, rect.x));
    const y = Math.max(0, Math.min(1 - h, rect.y));
    return { x, y, w, h };
  }

  const [isWatermarkPreviewOpen, setIsWatermarkPreviewOpen] = useState(false); // For add-watermark: preview modal
  const [editingWatermarkId, setEditingWatermarkId] = useState<string | null>(null); // For add-watermark: currently editing watermark
  // crop: margins are kept as typed (strings) so an empty input is not forced back to "0" while editing
  const [cropMargins, setCropMargins] = useState<{ top: string; bottom: string; left: string; right: string }>({ top: '0', bottom: '0', left: '0', right: '0' });
  const [cropUnit, setCropUnit] = useState<LengthUnit>('mm');
  const [cropAllPages, setCropAllPages] = useState(true);
  // resize
  const [resizePreset, setResizePreset] = useState<ResizePreset>('A4');
  const [resizeCustomWidth, setResizeCustomWidth] = useState('210');
  const [resizeCustomHeight, setResizeCustomHeight] = useState('297');
  const [resizeUnit, setResizeUnit] = useState<LengthUnit>('mm');
  const [resizeOrientation, setResizeOrientation] = useState<ResizeOrientation>('auto');
  // flatten
  const [flattenFormsOpt, setFlattenFormsOpt] = useState(true);
  const [flattenAnnotationsOpt, setFlattenAnnotationsOpt] = useState(true);
  // remove-annotations: 'all' stands for every comment/markup type; links and form fields are separate opt-ins
  const [removeAnnotationGroups, setRemoveAnnotationGroups] = useState<AnnotationGroup[]>(['all']);
  /** Re-expresses a typed length when the mm/pt switch is flipped, so the number keeps its meaning. */
  const convertLength = (raw: string, from: LengthUnit, to: LengthUnit): string => {
    const n = parseLengthInput(raw);
    return !Number.isFinite(n) || from === to ? raw : String(fromPoints(toPoints(n, from), to));
  };
  const switchCropUnit = (to: LengthUnit) => {
    setCropMargins((prev) => ({
      top: convertLength(prev.top, cropUnit, to),
      bottom: convertLength(prev.bottom, cropUnit, to),
      left: convertLength(prev.left, cropUnit, to),
      right: convertLength(prev.right, cropUnit, to),
    }));
    setCropUnit(to);
  };
  const switchResizeUnit = (to: LengthUnit) => {
    setResizeCustomWidth((prev) => convertLength(prev, resizeUnit, to));
    setResizeCustomHeight((prev) => convertLength(prev, resizeUnit, to));
    setResizeUnit(to);
  };
  /** "All Annotations" and the individual comment types are mutually exclusive; links / form fields are independent. */
  const toggleAnnotationGroup = (group: AnnotationGroup, checked: boolean) => {
    const markup: AnnotationGroup[] = ['highlights', 'stickyNotes', 'textComments', 'drawings', 'stamps', 'ink'];
    setRemoveAnnotationGroups((prev) => {
      let next = prev.filter((g) => g !== group);
      if (checked) {
        if (group === 'all') next = next.filter((g) => !markup.includes(g));
        else if (markup.includes(group)) next = next.filter((g) => g !== 'all');
        next.push(group);
      }
      return next;
    });
  };
  const validationTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const { setOriginalFile, setPages, setSelectedPageId, pages: storePages, originalFile: storeOriginalFile } = usePdfStore();

  const config = toolConfigs[tool.id] || toolConfigs.merge;

  // Mirrors for callbacks that must not re-subscribe on every render (drop handlers, loaders).
  const isProcessingRef = useRef(false);
  const isCompleteRef = useRef(false);
  useEffect(() => { isProcessingRef.current = isProcessing; }, [isProcessing]);
  useEffect(() => { isCompleteRef.current = isComplete; }, [isComplete]);
  // Sequence of the latest upload: a slow page-count load of a replaced file must not win.
  const uploadSeqRef = useRef(0);

  /**
   * Localized, user-facing text for any error a tool threw: PdfToolErrors / recognisable pdf-lib
   * and pdf.js failures get their translated sentence, everything else the given fallback.
   * Raw library or JS exception text never reaches the UI.
   */
  const friendlyError = useCallback((err: unknown, fallback: string): string => {
    // Page-range errors carry the exact bad token and the valid range; keep that precision.
    if (isPdfToolError(err) && err.code === 'INVALID_PAGE_RANGE') return err.message;
    const code = classifyPdfError(err);
    return code ? tr(`tools.errors.${code}`, PDF_ERROR_MESSAGES[code]) : toUserMessage(err, fallback);
  }, [tr]);

  /** Render-time safety net for branches that still store raw `err.message` strings. */
  const displayError = (raw: string): string => {
    const known = (Object.keys(PDF_ERROR_MESSAGES) as PdfToolErrorCode[]).find((c) => PDF_ERROR_MESSAGES[c] === raw);
    if (known) return tr(`tools.errors.${known}`, raw);
    return friendlyError(new Error(raw), raw);
  };

  /**
   * Resets EVERY tool-specific state hook (settings, selections, results, error) to its initial
   * value. Called from handleReset ("Start Over"), handleRemoveFile and when a new file replaces
   * the previous one, so nothing chosen for document A is ever applied to document B.
   * When you add a useState hook to this component, add its reset here.
   */
  const resetToolState = () => {
    setIsComplete(false);
    setMergedPdfBytes(null);
    setSplitPdfResults(null);
    setProcessedPdfBytes(null);
    setProcessedText(null);
    setProcessedCsvFiles(null);
    setCsvDelimiter(',');
    setCsvQuoteChar('"');
    setCsvSeparateFiles(false);
    setPptxSlideSize('page');
    setPageRange('');
    setError(null);
    setTotalPages(null);
    setPageRangeWarning(null);
    setSplitEveryN('1');
    setPageOrder([]);
    setPageRotations({});
    setInsertPosition('end');
    setNumberOfBlankPages(1);
    setAfterPageNumber(1);
    setDuplicatePageRange('');
    setNumberOfCopies(1);
    setNumberOfBlankPagesText('1');
    setAfterPageNumberText('1');
    setNumberOfCopiesText('1');
    setMaxFileSize('10 MB');
    setCustomSizeValue('10');
    setCustomSizeUnit('MB');
    setUseCustomSize(false);
    setOversizedParts([]);
    setBookmarkLevel(1);
    setBookmarkInfo(null);
    setSignatureType('draw');
    setSignatureData('');
    setSignaturePage(1);
    setSignatureX(0.5);
    setSignatureY(0.5);
    setTypedSignature('');
    setSignatureFontSize(24);
    setSignatureFontSizeDraft(null);
    setSignatureWidthPts(200);
    setSignatureHeightPts(80);
    setIsSignaturePadOpen(false);
    setIsPositionSelectorOpen(false);
    setIsRedactSelectorOpen(false);
    setRedactions([]);
    setHiddenDataReport(null);
    setHiddenDataScan('idle');
    setCertificateFile(null);
    setCertificatePassword('');
    setCertificateReason('');
    setCertificateLocation('');
    setImageFormat('PNG');
    setImageQuality(0.92);
    setImageScale(2);
    setImageResults(null);
    setExtractedImages(null);
    setExtractImageFormat('PNG');
    setCompressionLevel('medium');
    setOptimizeImageQuality(75);
    setOptimizeTargetProfile('ebook');
    setEnhanceStats(null);
    setQrContent('https://');
    setQrSizeMm(30);
    setQrPosition({ x: 0.88, y: 0.9 });
    setQrPageRange('');
    setQrPreviewPage(1);
    setBarcodeData('1234567890128');
    setBarcodeFormat('CODE128');
    setBarcodePosition({ x: 0.5, y: 0.92 });
    setBarcodeWidthMm(55);
    setBarcodeHeightMm(18);
    setBarcodePageRange('');
    setBarcodePreviewPage(1);
    setBookmarkRows([{ id: 'bm-1', title: 'Chapter 1', pageNumber: 1, level: 0 }]);
    setBookmarksFromFile(0);
    setHyperlinkWarning(null);
    setAttachmentFiles([]);
    setHyperlinkRows([
      {
        id: 'hl-1',
        url: 'https://example.com',
        label: 'Example',
        pageNumber: 1,
        rect: { x: 0.08, y: 0.88, w: 0.42, h: 0.07 },
      },
    ]);
    setHyperlinkPreviewPage(1);
    setSelectedHyperlinkId('hl-1');
    setPageNumberPosition('bottom-center');
    setPageNumberStart(1);
    setPageNumberStartDraft('1');
    setPageNumberFormat('number');
    setPageNumberFontSize(String(PAGE_NUMBER_FONT_SIZE.default));
    setPageNumberSkipFirst('0');
    setPageNumberMargin(String(PAGE_NUMBER_MARGIN.default));
    setIsWatermarkPreviewOpen(false);
    setEditingWatermarkId(null);
    setCropMargins({ top: '0', bottom: '0', left: '0', right: '0' });
    setCropUnit('mm');
    setCropAllPages(true);
    setResizePreset('A4');
    setResizeCustomWidth('210');
    setResizeCustomHeight('297');
    setResizeUnit('mm');
    setResizeOrientation('auto');
    setFlattenFormsOpt(true);
    setFlattenAnnotationsOpt(true);
    setRemoveAnnotationGroups(['all']);
    setGrayscaleMethod('luminosity');
    setInvertMode('full');
    setRasterDpi(150);
    setRasterProgress(null);
    setRasterPreview(null);
  };

  /**
   * Shared page-count loader for PAGE_COUNT_TOOLS. Corrupt, empty, encrypted or non-PDF files
   * produce a visible, localized error instead of a silently disabled action button.
   */
  const loadPageCount = useCallback(async (file: File): Promise<number | null> => {
    try {
      const doc = await loadPdfLib(file, { updateMetadata: false });
      return doc.getPageCount();
    } catch (err) {
      setError(friendlyError(err, tr('tools.errors.fileUnreadable', 'This file could not be read as a PDF. Please check the file and try again.')));
      return null;
    }
  }, [friendlyError, tr]);

  const handleFiles = useCallback(async (newFiles: FileList | File[] | null) => {
    if (!newFiles || isProcessingRef.current) return;

    const incoming = Array.from(newFiles);
    if (incoming.length === 0) return;

    const accept = config.acceptTypes || '.pdf,application/pdf';
    const typesLabel = acceptedTypesLabel(accept);
    const validFiles: File[] = [];
    for (const file of incoming) {
      if (await isAcceptedFile(file, accept)) validFiles.push(file);
    }

    if (validFiles.length === 0) {
      setError(
        tr('tools.view.validation.unsupportedFile', '“{name}” is not a {types} file. Please choose a {types} file.')
          .replace('{name}', incoming[0].name)
          .replace(/\{types\}/g, typesLabel),
      );
      return;
    }

    if (config.acceptMultiple) {
      setFiles(prev => [...prev, ...validFiles]);
      const skipped = incoming.length - validFiles.length;
      setError(
        skipped > 0
          ? tr('tools.view.validation.skippedFiles', '{n} file(s) skipped: this tool accepts {types} files only.')
              .replace('{n}', String(skipped))
              .replace(/\{types\}/g, typesLabel)
          : null,
      );
      return;
    }

    // A new document replaces the old one: nothing selected for the previous file may survive.
    const seq = ++uploadSeqRef.current;
    resetToolState();
    const file = validFiles[0];
    setFiles([file]);
    if (tool.id === 'sign') {
      // Page/position/box were reset for the new document; the drawn/typed signature is kept.
      const keep = signatureKeepRef.current;
      setSignatureType(keep.type);
      setSignatureData(keep.data);
      setTypedSignature(keep.typed);
      setSignatureFontSize(keep.fontSize);
    }

    if (tool.id === 'remove-hidden-data') {
      // "Review hidden data found": count every category before the user cleans the file.
      setHiddenDataScan('scanning');
      try {
        const report = await inspectPdf(file);
        if (seq !== uploadSeqRef.current) return;
        setHiddenDataReport(report);
        setHiddenDataScan('done');
      } catch (err) {
        if (seq !== uploadSeqRef.current) return;
        setHiddenDataScan('failed');
        // Encrypted / unreadable files are reported right away instead of after the Clean click.
        if (isPdfToolError(err) || classifyPdfError(err)) {
          setError(friendlyError(err, tr('tools.errors.fileUnreadable', 'This file could not be read as a PDF. Please check the file and try again.')));
        }
      }
    }

    if (tool.id === 'pdf-to-images' || TEXT_CONVERT_TOOLS.has(tool.id) || TABLE_CONVERT_TOOLS.has(tool.id)) {
      // pdf.js renders owner-restricted PDFs (no open password) just fine, so the page count comes
      // from pdf.js too; pdf-lib would refuse them and hide the "Pages to convert" field.
      let total: number | null = null;
      try {
        const doc = await loadPdfDocument(file);
        total = doc.numPages;
        await doc.destroy().catch(() => undefined);
      } catch (err) {
        if (seq !== uploadSeqRef.current) return;
        setError(friendlyError(err, tr('tools.errors.fileUnreadable', 'This file could not be read as a PDF. Please check the file and try again.')));
      }
      if (seq !== uploadSeqRef.current) return;
      if (total !== null) setTotalPages(total);
    } else if (PAGE_COUNT_TOOLS.has(tool.id)) {
      const total = await loadPageCount(file);
      if (seq !== uploadSeqRef.current) return; // another file was picked meanwhile
      if (total === null) return;
      setTotalPages(total);
      if (tool.id === 'reorder') setPageOrder(Array.from({ length: total }, (_, i) => i));
      if (tool.id === 'insert-blank') setAfterPageNumber(total);
      if (tool.id === 'add-bookmarks') {
        // "Create or edit": start the editor from the outline the file already has.
        try {
          const rows = flattenBookmarks(await readBookmarks(file));
          if (seq !== uploadSeqRef.current) return;
          if (rows.length > 0) {
            setBookmarkRows(rows.map((r, i) => ({
              id: `bm-${i + 1}`,
              title: r.title,
              pageNumber: Math.min(Math.max(1, r.pageNumber), total),
              level: r.level,
            })));
            setBookmarksFromFile(rows.length);
          }
        } catch {
          // The page count already loaded, so the file is readable; an unreadable outline just means an empty editor.
        }
      }
    }

    if (tool.id === 'split-by-bookmarks') {
      try {
        const info = await getBookmarkInfo(file);
        if (seq !== uploadSeqRef.current) return;
        setBookmarkInfo(info);
        if (info.hasBookmarks && info.levels.length > 0) setBookmarkLevel(info.levels[0]);
      } catch (err) {
        if (seq !== uploadSeqRef.current) return;
        setBookmarkInfo({ hasBookmarks: false, levels: [], count: 0, bookmarks: [], skipped: 0, error: 'unreadable' });
        setError(friendlyError(err, tr('tools.errors.fileUnreadable', 'This file could not be read as a PDF. Please check the file and try again.')));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- resetToolState only calls stable state setters
  }, [config.acceptMultiple, config.acceptTypes, tool.id, tr, loadPageCount, friendlyError]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    handleFiles(e.dataTransfer.files);
  }, [handleFiles]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const handleRemoveFile = (index: number) => {
    if (isProcessingRef.current) return;
    const remaining = files.filter((_, i) => i !== index);
    setFiles(remaining);
    // For a single-file tool (or the last file of a list) every per-file selection belongs to the
    // removed document; for a multi-file list only the stale error goes away.
    if (remaining.length === 0 || !config.acceptMultiple) resetToolState();
    else setError(null);
  };

  /** Moves a file-list row (drag-and-drop or the up/down buttons); output order follows the list. */
  const moveFile = (from: number, to: number) => {
    if (isProcessingRef.current) return;
    setFiles(prev => {
      if (from === to || from < 0 || to < 0 || from >= prev.length || to >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  // Validate page range in real-time for split tool (with debounce)
  const validatePageRange = useCallback(async (range: string) => {
    if (tool.id !== 'split' || !range.trim() || files.length === 0 || !totalPages) {
      setPageRangeWarning(null);
      return;
    }

    // The only selection that is not a split: ONE range covering the whole document. Several ranges
    // that together cover every page (halves, "every N pages") are valid.
    let groups: number[][] = [];
    try {
      groups = parsePageRangeGroups(range, totalPages);
    } catch {
      // Ignore parsing errors during typing
    }
    if (groups.length === 1 && groups[0].length === totalPages) {
      setPageRangeWarning(
        tr('tools.settings.split.allPagesWarning', '⚠️ A single range covering all {n} pages would just copy the document. Add two or more ranges to split it.')
          .replace('{n}', String(totalPages)),
      );
    } else {
      setPageRangeWarning(null);
    }
  }, [tool.id, files, totalPages, tr]);

  const handlePageRangeChange = (value: string) => {
    setPageRange(value);
    if (tool.id === 'split') {
      // Clear previous timeout
      if (validationTimeoutRef.current) {
        clearTimeout(validationTimeoutRef.current);
      }
      // Debounce validation
      validationTimeoutRef.current = setTimeout(() => {
        validatePageRange(value);
      }, 500);
    }
  };

  const handleProcess = async () => {
    if (tool.id === 'merge') {
      // Real merge PDF implementation
      if (files.length < 2) {
        setError(tr('tools.view.validation.atLeast2Files', 'Please add at least 2 files'));
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        // Output order follows the file list (the user can reorder it above).
        const mergedBytes = await mergePdf(files);
        setMergedPdfBytes(mergedBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        const message = friendlyError(err, tr('tools.settings.merge.failed', 'Failed to merge the PDF files. Please try again.'));
        // The lib names the input it could not open; keep that name in front of the localized text.
        setError(err instanceof MergeInputError ? `${err.fileName}: ${message}` : message);
        setIsComplete(false);
        setMergedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'split') {
      // Real split PDF implementation
      if (files.length === 0) {
        setError(tr('tools.settings.split.uploadFirst', 'Please upload a PDF file to split.'));
        return;
      }

      if (!pageRange.trim()) {
        setError(tr('tools.view.validation.enterPageRanges', 'Please enter page ranges (e.g., "1-3, 5, 8-10")'));
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const total = (await loadPdfLib(file, { updateMetadata: false })).getPageCount();

        // One output file per comma part; overlapping parts are allowed.
        const ranges = parsePageRangeGroups(pageRange, total);

        // The only selection that is not a split: ONE range covering the whole document. Several
        // ranges that together cover every page are a valid split.
        if (ranges.length === 1 && ranges[0].length === total) {
          setError(
            tr('tools.settings.split.allPagesError', 'You selected all {n} pages in a single range, which would just copy the document. Add two or more ranges (for example 1-3 and 4-6) to split it. Pages you do not select are not included in any output file.')
              .replace('{n}', String(total)),
          );
          setIsComplete(false);
          setSplitPdfResults(null);
          return;
        }

        const splitResults = await splitPdf(file, ranges);

        // Generate filenames
        const baseName = file.name.replace(/\.pdf$/i, '');
        const results = splitResults.map((bytes, index) => {
          const range = ranges[index];
          const startPage = range[0] + 1;
          const endPage = range[range.length - 1] + 1;
          const filename = range.length === 1
            ? `${baseName}_page_${startPage}.pdf`
            : `${baseName}_pages_${startPage}-${endPage}.pdf`;
          return { bytes, filename };
        });

        setSplitPdfResults(results);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.settings.split.failed', 'Failed to split the PDF. Please check your page ranges and try again.')));
        setIsComplete(false);
        setSplitPdfResults(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'delete-pages') {
      // Real delete pages implementation
      if (files.length === 0) {
        setError(tr('tools.settings.delete.uploadFirst', 'Please upload a PDF file to delete pages from.'));
        return;
      }

      if (!pageRange.trim()) {
        setError(tr('tools.view.validation.selectPagesDelete', 'Please select pages to delete'));
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const pdfBytes = await deletePages(files[0], pageRange);
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.settings.delete.failed', 'Failed to delete the pages. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'extract-pages') {
      // Real extract pages implementation
      if (files.length === 0) {
        setError(tr('tools.settings.extract.uploadFirst', 'Please upload a PDF file to extract pages from.'));
        return;
      }

      if (!pageRange.trim()) {
        setError(tr('tools.view.validation.selectPagesExtract', 'Please select pages to extract'));
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const pdfBytes = await extractPages(files[0], pageRange);
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.settings.extract.failed', 'Failed to extract the pages. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'reorder') {
      // Real reorder pages implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to reorder');
        return;
      }

      if (!totalPages || pageOrder.length === 0) {
        setError('PDF pages are not loaded. Please try uploading again.');
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const pdfBytes = await reorderPages(file, pageOrder);

        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error reordering pages:', err);
        setError(friendlyError(err, tr('tools.settings.reorder.processError', 'Failed to reorder pages. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'rotate') {
      // Real rotate pages implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to rotate pages');
        return;
      }

      if (Object.keys(pageRotations).length === 0) {
        setError('Please select at least one page and set rotation angle');
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const pdfBytes = await rotatePages(file, pageRotations);

        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error rotating pages:', err);
        setError(friendlyError(err, tr('tools.settings.rotate.processError', 'Failed to rotate pages. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'duplicate-pages') {
      // Real duplicate pages implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to duplicate pages');
        return;
      }

      if (!duplicatePageRange.trim()) {
        setError('Please specify which pages to duplicate');
        return;
      }

      if (numberOfCopies < 1 || numberOfCopies > 10) {
        setError('Number of copies must be between 1 and 10');
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const pdfBytes = await duplicatePages(file, duplicatePageRange, numberOfCopies);

        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error duplicating pages:', err);
        setError(friendlyError(err, tr('tools.settings.duplicate-pages.processError', 'Failed to duplicate pages. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'insert-blank') {
      // Real insert blank pages implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to insert blank pages');
        return;
      }

      if (numberOfBlankPages < 1 || numberOfBlankPages > 100) {
        setError('Number of blank pages must be between 1 and 100');
        return;
      }

      if (insertPosition === 'after' && (!totalPages || afterPageNumber < 1 || afterPageNumber > totalPages)) {
        setError(`Page number must be between 1 and ${totalPages || 'N/A'}`);
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const pdfBytes = await insertBlankPages(
          file,
          insertPosition,
          numberOfBlankPages,
          insertPosition === 'after' ? afterPageNumber : undefined
        );
        
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error inserting blank pages:', err);
        setError(friendlyError(err, tr('tools.settings.insert-blank.processError', 'Failed to insert blank pages. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'split-by-size') {
      if (files.length === 0) {
        setError(tr('tools.splitBySize.noFile', 'Please upload a PDF file to split by size.'));
        return;
      }

      // Custom or preset limit; parseSizeToBytes rejects garbage and limits that round to 0 bytes.
      const sizeToUse = useCustomSize
        ? `${customSizeValue} ${customSizeUnit}`
        : maxFileSize;
      let maxBytes: number;
      try {
        maxBytes = parseSizeToBytes(sizeToUse);
      } catch {
        setError(tr('tools.splitBySize.invalidSize', 'Invalid size'));
        return;
      }

      setIsProcessing(true);
      setError(null);
      setOversizedParts([]);

      try {
        const file = files[0];
        const { parts } = await splitBySizeDetailed(file, maxBytes);

        const baseName = file.name.replace(/\.pdf$/i, '');
        const results = parts.map((part, index) => ({
          bytes: part.bytes,
          filename: `${baseName}_part_${index + 1}_of_${parts.length}.pdf`,
        }));
        // A page that alone exceeds the limit cannot be split further: say so instead of a silent "Done!".
        setOversizedParts(
          parts.flatMap((part, index) =>
            part.oversized
              ? [{ filename: results[index].filename, bytes: part.bytes.length, page: part.pageIndices[0] + 1 }]
              : [],
          ),
        );

        setSplitPdfResults(results);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error splitting PDF by size:', err);
        setError(friendlyError(err, tr('tools.splitBySize.failed', 'Failed to split the PDF by size. Please try again.')));
        setIsComplete(false);
        setSplitPdfResults(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'sign') {
      // Real sign PDF implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to sign');
        return;
      }

      if (signatureType === 'type' && !typedSignature.trim()) {
        setError(tr('tools.view.validation.signatureText', 'Please enter your signature text'));
        return;
      } else if (signatureType !== 'type' && (!signatureData || signatureData.trim().length === 0)) {
        setError(tr('tools.view.validation.signatureMissing', 'Please create or upload a signature'));
        return;
      }

      if (!signaturePage || signaturePage < 1) {
        setError(tr('tools.view.validation.signaturePage', 'Please select a page for the signature by clicking "Select Position on PDF"'));
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const signatureToUse = signatureType === 'type' ? typedSignature : signatureData;
        
        const pdfBytes = await signPdf(file, {
          signatureType: signatureType,
          signatureData: signatureToUse,
          pageNumber: signaturePage,
          x: signatureX,
          y: signatureY,
          width: signatureWidthPts,
          height: signatureHeightPts,
          fontSize: signatureType === 'type' ? Math.max(8, Math.min(72, signatureFontSize)) : undefined,
        });

        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
        if (code === 'UNSUPPORTED_CHARACTERS') {
          // DejaVu Sans covers Latin/Cyrillic/Greek; CJK, emoji and most other scripts are not drawable.
          const chars = ((err as { characters?: string[] }).characters ?? []).slice(0, 10).join(' ');
          setError(`${tr('tools.sign.errors.unsupportedCharacters', 'The typed signature contains characters that cannot be drawn in the PDF (Latin, Cyrillic and Greek letters are supported):')} ${chars}`);
        } else if (code === 'UNICODE_FONT_UNAVAILABLE') {
          setError(tr('tools.sign.errors.fontUnavailable', 'The font needed for this signature text could not be loaded. Check your connection and try again.'));
        } else if (err instanceof Error && /exceeds total pages|Signature data is required|Page number must be|PNG or JPEG|signature image is not valid/.test(err.message)) {
          setError(err.message);
        } else {
          setError(friendlyError(err, tr('tools.sign.errors.failed', 'Failed to sign PDF. Please try again.')));
        }
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'reverse-order') {
      // Real reverse page order implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to reverse page order');
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const pdfBytes = await reversePageOrder(file);

        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error reversing page order:', err);
        setError(friendlyError(err, tr('tools.settings.reverse-order.processError', 'Failed to reverse page order. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'remove-hidden-data') {
      // Real sanitize PDF implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to sanitize');
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const pdfBytes = await sanitizePdf(file, {
          removeMetadata: true,
          removeJavaScript: true,
          removeEmbeddedFiles: true,
          removeAnnotations: true,
          removeFormData: true,
          removeHiddenLayers: true,
          removeLinks: true,
        });

        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.sanitize.failed', 'Failed to clean the PDF. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'redact') {
      // Real redact PDF implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to redact');
        return;
      }

      if (redactions.length === 0) {
        setError(tr('tools.view.redact.validation.selectAreas', 'Please select areas to redact by clicking "Select Areas to Redact"'));
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const pdfBytes = await redactPdf({
          file,
          redactions,
        });

        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        if (isRedactError(err)) {
          setError(err.code === 'REDACT_NO_AREAS'
            ? tr('tools.view.redact.errors.noAreas', 'No redaction areas selected. Draw at least one box first.')
            : tr('tools.view.redact.errors.areasOutOfRange', 'Some selected areas are on pages this PDF does not have. Please select the areas again.'));
        } else {
          setError(friendlyError(err, tr('tools.view.redact.errors.failed', 'Failed to redact the PDF. Please try again.')));
        }
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'split-by-bookmarks') {
      if (files.length === 0) {
        setError(tr('tools.splitByBookmarks.noFile', 'Please upload a PDF file to split by bookmarks.'));
        return;
      }

      if (!bookmarkInfo || !bookmarkInfo.hasBookmarks) {
        setError(tr('tools.splitByBookmarks.notReady', 'The bookmarks of this PDF could not be read, so it cannot be split.'));
        return;
      }

      if (!bookmarkInfo.levels.includes(bookmarkLevel)) {
        setError(`No bookmarks found at level ${bookmarkLevel}. Available levels: ${bookmarkInfo.levels.join(', ')}`);
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const { parts } = await splitByBookmarks(file, bookmarkLevel);

        // Each part is named after the bookmark it starts at (the lib returns them in page order);
        // the leading part, if any, holds the pages before the first bookmark.
        const baseName = file.name.replace(/\.pdf$/i, '');
        const titles = parts.map((part) =>
          part.isFrontMatter ? tr('tools.splitByBookmarks.frontMatter', 'Front matter') : part.title,
        );
        const filenames = buildPartFileNames(baseName, titles);
        const results = parts.map((part, index) => ({ bytes: part.bytes, filename: filenames[index] }));

        setSplitPdfResults(results);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error splitting PDF by bookmarks:', err);
        const fallback = tr('tools.splitByBookmarks.failed', 'Failed to split the PDF by bookmarks. Please try again.');
        // The lib's own messages ("No bookmarks found at level 4 ...") are written for users; keep them.
        setError(friendlyError(err, err instanceof Error && !isPdfToolError(err) && err.message ? err.message : fallback));
        setIsComplete(false);
        setSplitPdfResults(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'certificate') {
      // Real certificate signing implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to sign');
        return;
      }

      if (!certificateFile) {
        setError(tr('tools.certificate.validation.certificate', 'Please upload a certificate file (.pfx or .p12)'));
        return;
      }

      if (!certificatePassword) {
        setError(tr('tools.certificate.validation.password', 'Please enter the certificate password'));
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const pdfBytes = await certificateSignPdf(file, {
          certificateFile,
          certificatePassword,
          reason: certificateReason || undefined,
          location: certificateLocation || undefined,
        });

        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        if (isCertificateSignError(err)) {
          // Precise, localised reasons: wrong password, not a PKCS#12, EC key, expired, already signed...
          setError(tr(`tools.certificate.errors.${err.code}`, err.message));
        } else {
          setError(friendlyError(err, tr('tools.certificate.errors.failed', 'Failed to sign PDF with certificate. Please try again.')));
        }
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'pdf-to-images') {
      if (files.length === 0) {
        setError(tr('tools.pdfToImages.uploadFirst', 'Please upload a PDF file to convert'));
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const images = await pdfToImages(file, {
          format: imageFormat,
          quality: imageQuality,
          scale: imageScale,
          pageRange: pageRange || undefined,
        });
        setImageResults(images);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        // The converter's own messages (page selection, canvas size) are user-facing; engine
        // failures get the localized sentence, anything else the generic fallback.
        const fallback = tr('tools.pdfToImages.failed', 'Failed to convert PDF to images. Please try again.');
        setError(friendlyError(err, err instanceof Error && !isPdfToolError(err) && err.message ? err.message : fallback));
        setIsComplete(false);
        setImageResults(null);
        setExtractedImages(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'pdf-to-word') {
      // Real PDF to Word implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to convert');
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const docxBytes = await pdfToWord(file, {
          pageRange: pageRange || undefined,
          preserveFormatting: true,
        });
        setProcessedPdfBytes(docxBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error converting PDF to Word:', err);
        setError(friendlyError(err, isPdfNoTextError(err)
          ? tr('tools.settings.convertText.noText', NO_TEXT_MESSAGE)
          : tr('tools.settings.convertText.failedWord', 'Failed to convert the PDF to Word. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'pdf-to-excel') {
      // Real PDF to Excel implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to convert');
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const xlsxBytes = await pdfToExcel(file, { pageRange: pageRange || undefined });
        setProcessedPdfBytes(xlsxBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error converting PDF to Excel:', err);
        setError(friendlyError(err, isNoTextFoundError(err)
          ? tr('tools.settings.pdfToExcel.noText', 'No selectable text was found in this PDF. If it is a scanned document, run OCR first and try again.')
          : tr('tools.settings.pdfToExcel.failed', 'Failed to convert the PDF to Excel. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'pdf-to-text') {
      // Real PDF to Text implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to convert');
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const text = await pdfToText(file, {
          pageRange: pageRange || undefined,
          preserveLineBreaks: true,
          includePageNumbers: false,
        });
        setProcessedText(text);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error converting PDF to Text:', err);
        setError(friendlyError(err, isPdfNoTextError(err)
          ? tr('tools.settings.convertText.noText', NO_TEXT_MESSAGE)
          : tr('tools.settings.convertText.failedText', 'Failed to extract text from the PDF. Please try again.')));
        setIsComplete(false);
        setProcessedText(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'pdf-to-csv') {
      // Real PDF to CSV implementation
      if (files.length === 0) {
        setError('Please upload a PDF file to convert');
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        const file = files[0];
        const csvFiles = await pdfToCsv(file, {
          pageRange: pageRange || undefined,
          delimiter: csvDelimiter,
          quoteChar: csvQuoteChar,
          separateFiles: csvSeparateFiles,
        });
        setProcessedCsvFiles(csvFiles);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error converting PDF to CSV:', err);
        setError(friendlyError(err, isNoTextFoundError(err)
          ? tr('tools.settings.pdfToCsv.noText', 'No selectable text was found in this PDF. If it is a scanned document, run OCR first and try again.')
          : tr('tools.settings.pdfToCsv.failed', 'Failed to convert the PDF to CSV. Please try again.')));
        setIsComplete(false);
        setProcessedCsvFiles(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'pdf-to-html') {
      if (files.length === 0) {
        setError('Please upload a PDF file to convert');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const html = await pdfToHtml(file, {
          pageRange: pageRange || undefined,
          preserveFormatting: true,
        });
        setProcessedText(html);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error converting PDF to HTML:', err);
        setError(friendlyError(err, isPdfNoTextError(err)
          ? tr('tools.settings.convertText.noText', NO_TEXT_MESSAGE)
          : tr('tools.settings.convertText.failedHtml', 'Failed to convert the PDF to HTML. Please try again.')));
        setIsComplete(false);
        setProcessedText(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'pdf-to-markdown') {
      if (files.length === 0) {
        setError('Please upload a PDF file to convert');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const markdown = await pdfToMarkdown(file, {
          pageRange: pageRange || undefined,
          preserveFormatting: true,
          detectHeadings: true,
        });
        setProcessedText(markdown);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error converting PDF to Markdown:', err);
        setError(friendlyError(err, isPdfNoTextError(err)
          ? tr('tools.settings.convertText.noText', NO_TEXT_MESSAGE)
          : tr('tools.settings.convertText.failedMarkdown', 'Failed to convert the PDF to Markdown. Please try again.')));
        setIsComplete(false);
        setProcessedText(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'pdf-to-pptx') {
      if (files.length === 0) {
        setError('Please upload a PDF file to convert');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pptxBytes = await pdfToPptx(file, { pageRange: pageRange || undefined, slideSize: pptxSlideSize });
        setProcessedPdfBytes(pptxBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        console.error('Error converting PDF to PowerPoint:', err);
        setError(friendlyError(err, isPageRenderError(err)
          ? tr('tools.settings.pdfToPptx.renderFailed', 'Page {page} could not be rendered, so the presentation was not created. Try a different page range.').replace('{page}', String(err.pageNumber))
          : tr('tools.settings.pdfToPptx.failed', 'Failed to convert the PDF to PowerPoint. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'html-to-pdf') {
      if (files.length === 0) {
        setError('Please upload an HTML file to convert');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await htmlToPdf(file, {
          pageSize: 'A4',
          orientation: 'portrait',
          margin: { top: 20, right: 20, bottom: 20, left: 20 },
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to convert HTML to PDF. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'word-to-pdf') {
      if (files.length === 0) {
        setError('Please upload a Word document to convert');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await wordToPdf(file, {
          pageSize: 'A4',
          orientation: 'portrait',
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to convert Word to PDF. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'excel-to-pdf') {
      if (files.length === 0) {
        setError('Please upload an Excel file to convert');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await excelToPdf(file, {
          pageSize: 'A4',
          orientation: 'portrait',
          fitToPage: true,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to convert Excel to PDF. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'compress') {
      if (files.length === 0) {
        setError('Please upload a PDF file to compress');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        // Metadata is never dropped: the few bytes it saves are not worth losing document properties.
        const result = await compressPdfDetailed(file, {
          quality: compressionLevel,
          removeMetadata: false,
          optimizeImages: true,
        });
        setProcessedPdfBytes(result.bytes);
        setEnhanceStats({
          originalSize: result.originalSize,
          resultSize: result.compressedSize,
          unchanged: result.unchanged,
          imagesFound: result.images.found,
          imagesChanged: result.images.recoded,
        });
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.view.compress.failed', 'Failed to compress PDF. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'add-watermark') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        if (watermarks.length === 0) {
          setError(tr('tools.settings.add-watermark.errors.none', 'Please add at least one watermark'));
          setIsProcessing(false);
          return;
        }
        const pdfBytes = await addWatermark(file, {
          watermarks: watermarks,
          pageRange: pageRange || undefined,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
        // Clear watermarks after successful application to avoid confusion
        setWatermarks([]);
        if (typeof window !== 'undefined') {
          localStorage.removeItem('pdfeditor_watermarks');
        }
      } catch (err) {
        const wmKey = 'tools.settings.add-watermark.errors';
        const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
        if (isWatermarkError(err)) {
          // Validation errors name the watermark (1-based, as the card lists them) so the user knows which one to fix.
          const suffix: Record<typeof err.code, string> = {
            WATERMARK_NONE: 'none',
            WATERMARK_NO_TEXT: 'noText',
            WATERMARK_NO_IMAGE: 'noImage',
            WATERMARK_UNSUPPORTED_IMAGE: 'unsupportedImage',
            WATERMARK_NO_PAGES: err.index ? 'noPages' : 'noPagesAny',
          };
          setError(tr(`${wmKey}.${suffix[err.code]}`, err.message).replace('{n}', String(err.index ?? '')));
        } else if (code === 'UNSUPPORTED_CHARACTERS') {
          const chars = (err as { characters?: string[] }).characters ?? [];
          setError(
            tr(`${wmKey}.unsupportedCharacters`, 'The watermark text contains characters that cannot be drawn: {chars}. Remove them and try again.')
              .replace('{chars}', chars.join(' ')),
          );
        } else if (code === 'UNICODE_FONT_UNAVAILABLE') {
          setError(tr(`${wmKey}.fontUnavailable`, 'The font needed for this text could not be loaded. Check your connection and try again.'));
        } else {
          setError(friendlyError(err, tr(`${wmKey}.generic`, 'Failed to add watermark. Please try again.')));
        }
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'page-numbers') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pnKey = 'tools.settings.page-numbers';
        // The "Page N" words are localised, so the format template comes from the locale file.
        const formatTemplate: Record<PageNumberFormatKey, string> = {
          number: PAGE_NUMBER_FORMATS.number,
          pageNumber: tr(`${pnKey}.formatTemplate.pageNumber`, PAGE_NUMBER_FORMATS.pageNumber),
          numberOfTotal: PAGE_NUMBER_FORMATS.numberOfTotal,
          pageNumberOfTotal: tr(`${pnKey}.formatTemplate.pageNumberOfTotal`, PAGE_NUMBER_FORMATS.pageNumberOfTotal),
        };
        const clampInt = (raw: string, min: number, max: number, fallback: number) => {
          const n = parseInt(raw, 10);
          return Number.isNaN(n) ? fallback : Math.min(max, Math.max(min, n));
        };
        const pdfBytes = await addPageNumbers(file, {
          position: pageNumberPosition,
          format: formatTemplate[pageNumberFormat],
          startNumber: pageNumberStart,
          fontSize: clampInt(pageNumberFontSize, PAGE_NUMBER_FONT_SIZE.min, PAGE_NUMBER_FONT_SIZE.max, PAGE_NUMBER_FONT_SIZE.default),
          skipFirst: clampInt(pageNumberSkipFirst, 0, 10000, 0),
          margin: clampInt(pageNumberMargin, PAGE_NUMBER_MARGIN.min, PAGE_NUMBER_MARGIN.max, PAGE_NUMBER_MARGIN.default),
          pageRange: pageRange || undefined,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        const pnKey = 'tools.settings.page-numbers.errors';
        const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
        if (code === 'UNSUPPORTED_CHARACTERS') {
          const chars = (err as { characters?: string[] }).characters ?? [];
          setError(tr(`${pnKey}.unsupportedCharacters`, 'The number format contains characters that cannot be drawn: {chars}.').replace('{chars}', chars.join(' ')));
        } else if (code === 'UNICODE_FONT_UNAVAILABLE') {
          setError(tr(`${pnKey}.fontUnavailable`, 'The font needed for this format could not be loaded. Check your connection and try again.'));
        } else {
          setError(friendlyError(err, tr(`${pnKey}.generic`, 'Failed to add page numbers. Please try again.')));
        }
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'crop') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      const marginValues = {
        top: parseLengthInput(cropMargins.top),
        right: parseLengthInput(cropMargins.right),
        bottom: parseLengthInput(cropMargins.bottom),
        left: parseLengthInput(cropMargins.left),
      };
      const marginList = Object.values(marginValues);
      if (marginList.some((v) => !Number.isFinite(v) || v < 0)) {
        setError(tr('tools.settings.crop.errorInvalidMargin', 'Crop margins must be numbers of 0 or more.'));
        return;
      }
      if (marginList.every((v) => v === 0)) {
        setError(tr('tools.settings.crop.errorNoMargins', 'Enter at least one crop margin greater than 0.'));
        return;
      }
      if (!cropAllPages && !pageRange.trim()) {
        setError(tr('tools.settings.crop.errorNoPages', 'Select at least one page to crop.'));
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await cropPages(file, {
          pageRange: cropAllPages ? undefined : pageRange,
          margins: {
            top: toPoints(marginValues.top, cropUnit),
            right: toPoints(marginValues.right, cropUnit),
            bottom: toPoints(marginValues.bottom, cropUnit),
            left: toPoints(marginValues.left, cropUnit),
          },
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        const fallback = tr('tools.settings.crop.failed', 'Failed to crop pages. Please try again.');
        if (err instanceof CropMarginsError && err.code === 'MARGINS_TOO_LARGE') {
          setError(
            tr('tools.settings.crop.errorTooLarge', 'The crop margins are larger than page {page} ({width} × {height} mm). Reduce them so part of the page remains.')
              .replace('{page}', String(err.pageNumber))
              .replace('{width}', String(err.pageWidthMm))
              .replace('{height}', String(err.pageHeightMm)),
          );
        } else if (err instanceof CropMarginsError) {
          setError(tr('tools.settings.crop.errorInvalidMargin', 'Crop margins must be numbers of 0 or more.'));
        } else {
          setError(friendlyError(err, fallback));
        }
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'resize') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      let customSize: { width: number; height: number } | undefined;
      if (resizePreset === 'custom') {
        const w = parseLengthInput(resizeCustomWidth);
        const h = parseLengthInput(resizeCustomHeight);
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
          setError(tr('tools.settings.resize.errorCustomSize', 'Enter a valid width and height greater than 0 for the custom size.'));
          return;
        }
        customSize = { width: toPoints(w, resizeUnit), height: toPoints(h, resizeUnit) };
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await resizePages(file, {
          pageSize: resizePreset,
          customSize,
          pageRange: pageRange || undefined,
          scaleContent: true,
          orientation: resizeOrientation,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        const fallback = tr('tools.settings.resize.failed', 'Failed to resize pages. Please try again.');
        if (err instanceof ResizeSizeError && err.code === 'SIZE_OUT_OF_RANGE') {
          setError(tr('tools.settings.resize.errorSizeRange', 'The custom page size must be between 1 mm and 5080 mm (3 to 14400 pt) in width and height.'));
        } else if (err instanceof ResizeSizeError) {
          setError(tr('tools.settings.resize.errorCustomSize', 'Enter a valid width and height greater than 0 for the custom size.'));
        } else {
          setError(friendlyError(err, fallback));
        }
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'flatten') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      if (!flattenFormsOpt && !flattenAnnotationsOpt) {
        setError(tr('tools.settings.flatten.errorNothing', 'Select at least one thing to flatten.'));
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await flattenPdf(file, {
          flattenForms: flattenFormsOpt,
          flattenAnnotations: flattenAnnotationsOpt,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.settings.flatten.failed', 'Failed to flatten PDF. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'metadata') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await editMetadata(file, {
          // Metadata should come from UI state
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to edit metadata. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'extract-images') {
      if (files.length === 0) {
        setError(tr('tools.extractImages.uploadFirst', 'Please upload a PDF file'));
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const images = await extractImages(file, {
          pageRange: pageRange || undefined,
          format: extractImageFormat,
        });
        if (images.length === 0) {
          // A text-only PDF is not a success: say so instead of a Done card with a dead button.
          setError(tr('tools.extractImages.noneFound', 'No embedded images were found in this PDF. Use “PDF to Images” to convert whole pages into pictures instead.'));
          setIsComplete(false);
          setImageResults(null);
          setExtractedImages(null);
          return;
        }
        setExtractedImages(images);
        setImageResults(images.map(img => ({
          dataUrl: img.dataUrl,
          pageNumber: img.pageNumber,
          filename: `image_${img.pageNumber}_${img.index}.${img.format.toLowerCase()}`,
        })));
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.extractImages.failed', 'Failed to extract images. Please try again.')));
        setIsComplete(false);
        setImageResults(null);
        setExtractedImages(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'remove-images') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const result = await removeImagesDetailed(file);
        setProcessedPdfBytes(result.bytes);
        setEnhanceStats({
          originalSize: result.originalSize,
          resultSize: result.resultSize,
          unchanged: false,
          imagesFound: result.imagesRemoved + result.inlineImagesRemoved,
          imagesChanged: result.imagesRemoved + result.inlineImagesRemoved,
        });
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.view.remove-images.failed', 'Failed to remove images. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'optimize-images') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const result = await optimizeImagesDetailed(file, {
          quality: optimizeImageQuality / 100,
          maxResolution: OPTIMIZE_PROFILE_MAX_RES[optimizeTargetProfile],
        });
        setProcessedPdfBytes(result.bytes);
        setEnhanceStats({
          originalSize: result.originalSize,
          resultSize: result.optimizedSize,
          unchanged: result.unchanged,
          imagesFound: result.images.found,
          imagesChanged: result.images.recoded,
        });
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.optimizeImages.failed', 'Failed to optimize images. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'add-qr-code') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const text = qrContent.trim();
        // The input starts as "https://"; a bare scheme would be stamped as a useless code.
        if (isBlankQrContent(text)) {
          setError(tr('tools.qrCode.errorEmpty', 'Please enter text or a URL for the QR code'));
          setIsProcessing(false);
          return;
        }
        const pdfBytes = await addQrCode(file, {
          content: text,
          pageRange: qrPageRange.trim() || undefined,
          position: qrPosition,
          size: qrSizeMm * MM_TO_PT,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        const fallback = tr('tools.qrCode.errorFailed', 'Failed to add QR code. Please try again.');
        setError(isQrCodeError(err) ? qrErrorMessage(err, tr, fallback) : friendlyError(err, fallback));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'add-barcode') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const text = barcodeData.trim();
        if (!text) {
          setError(tr('tools.barcode.errorEmpty', 'Please enter barcode data'));
          setIsProcessing(false);
          return;
        }
        const pdfBytes = await addBarcode(file, {
          data: text,
          type: barcodeFormat,
          pageRange: barcodePageRange.trim() || undefined,
          position: barcodePosition,
          width: barcodeWidthMm * MM_TO_PT,
          height: barcodeHeightMm * MM_TO_PT,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        const fallback = tr('tools.barcode.errorFailed', 'Failed to add barcode. Please try again.');
        setError(isBarcodeError(err) ? barcodeErrorMessage(err, tr, fallback) : friendlyError(err, fallback));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'add-bookmarks') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      if (bookmarkRows.length === 0) {
        setError(tr('tools.bookmarks.errorEmpty', 'Add at least one bookmark.'));
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        // No page count means the upload could not be opened; the lib then raises the same friendly error.
        const clampPage = (n: number) => (totalPages ? Math.min(Math.max(1, n), totalPages) : Math.max(1, n));
        const bookmarks = buildBookmarkTree(bookmarkRows.map((r) => ({
          title: r.title.trim() || tr('tools.bookmarks.untitled', 'Untitled'),
          pageNumber: clampPage(Number.isFinite(r.pageNumber) ? Math.floor(r.pageNumber) : 1),
          level: r.level,
        })));
        // The editor started from the file's own outline, so writing it back is the "edit".
        const pdfBytes = await addBookmarks(file, { bookmarks, replaceExisting: true });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.bookmarks.errorFailed', 'Failed to add bookmarks. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'add-hyperlinks') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      if (hyperlinkRows.length === 0) {
        setError(tr('tools.hyperlinks.errorEmpty', 'Add at least one link.'));
        return;
      }
      setIsProcessing(true);
      setError(null);
      setHyperlinkWarning(null);
      try {
        const file = files[0];
        const clampPage = (n: number) => (totalPages ? Math.min(Math.max(1, n), totalPages) : Math.max(1, n));
        const hyperlinks = hyperlinkRows.map((row, i) => {
          const u = normalizeUrl(row.url.trim());
          if (!u) {
            throw new Error(tr('tools.hyperlinks.errorUrl', 'Each link needs a valid URL (http(s) or mailto).'));
          }
          if (!/^https?:\/\//i.test(u) && !/^mailto:/i.test(u)) {
            throw new Error(tr('tools.hyperlinks.errorScheme', 'Unsupported URL scheme: {url}. Use http(s) or mailto:.').replace('{url}', u));
          }
          // A row still at its "https://" default must not become a dead link.
          if (!isValidLinkUrl(u)) {
            throw new Error(tr('tools.hyperlinks.errorUrlRow', 'Link {n} needs a valid URL (http(s) or mailto).').replace('{n}', String(i + 1)));
          }
          return {
            url: u,
            pageNumber: clampPage(Number.isFinite(row.pageNumber) ? Math.floor(row.pageNumber) : 1),
            label: row.label.trim(),
            rect: clampHyperlinkRect(row.rect),
          };
        });
        const pdfBytes = await addHyperlinks(file, {
          hyperlinks,
          onWarning: (w) =>
            setHyperlinkWarning(
              tr('tools.hyperlinks.labelWarning', 'Some label characters cannot be drawn and were replaced with “?”: {chars}').replace(
                '{chars}',
                w.characters.join(' '),
              ),
            ),
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.hyperlinks.errorFailed', 'Failed to add hyperlinks. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'add-attachments') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      if (attachmentFiles.length === 0) {
        setError(tr('tools.attachments.errorEmpty', 'Add at least one file to embed.'));
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await addAttachments(file, { attachments: attachmentFiles });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.attachments.errorFailed', 'Failed to embed the files. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'stamp') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await addStamp(file, {
          text: 'STAMP', // Should come from UI
          pageRange: pageRange || undefined,
          position: { x: 0.5, y: 0.5 },
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to add stamp. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'bates-numbering') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await batesNumbering(file, {
          prefix: 'DOC-', // Should come from UI
          startNumber: 1,
          digits: 6,
          position: 'bottom-right',
          pageRange: pageRange || undefined,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to add Bates numbering. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'fill-sign') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await fillSign(file, {
          formData: {}, // Should come from UI
          signatureData: signatureData || undefined,
          signaturePage: signaturePage,
          signatureX: signatureX,
          signatureY: signatureY,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to fill and sign. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'create-form') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await createForm(file, {
          fields: [], // Should come from UI
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to create form. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'ocr') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await ocrPdf(file, {
          language: 'eng', // Should come from UI
          pageRange: pageRange || undefined,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to perform OCR. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'searchable-pdf') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await makeSearchable(file, {
          language: 'eng', // Should come from UI
          pageRange: pageRange || undefined,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to make PDF searchable. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'compare') {
      if (files.length < 2) {
        setError('Please upload 2 PDF files to compare');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const result = await comparePdfs(files[0], files[1]);
        setProcessedText(JSON.stringify(result, null, 2));
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to compare PDFs. Please try again.');
        setIsComplete(false);
        setProcessedText(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'repair') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await repairPdf(file);
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to repair PDF. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'pdf-statistics') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const stats = await getPdfStatistics(file);
        setProcessedText(JSON.stringify(stats, null, 2));
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to get PDF statistics. Please try again.');
        setIsComplete(false);
        setProcessedText(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'linearize') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await linearizePdf(file);
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to linearize PDF. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'color-space') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await convertColorSpace(file, {
          targetSpace: 'CMYK', // Should come from UI
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to convert color space. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'accessibility') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const report = await checkAccessibility(file);
        setProcessedText(JSON.stringify(report, null, 2));
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to check accessibility. Please try again.');
        setIsComplete(false);
        setProcessedText(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'pdfa') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await convertToPdfa(file, {
          level: 'B', // Should come from UI
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to convert to PDF/A. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'pdfx') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await convertToPdfx(file, {
          profile: 'PDF/X-1a', // Should come from UI
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to convert to PDF/X. Please try again.');
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'validate') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const result = await validatePdf(file);
        setProcessedText(JSON.stringify(result, null, 2));
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to validate PDF. Please try again.');
        setIsComplete(false);
        setProcessedText(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'grayscale') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      setRasterProgress(null);
      try {
        const file = files[0];
        const pdfBytes = await grayscalePdf(file, {
          method: grayscaleMethod,
          dpi: rasterDpi,
          onProgress: (done, total) => setRasterProgress({ done, total }),
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.settings.grayscale.failed', 'Failed to convert to grayscale. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
        setRasterProgress(null);
      }
    } else if (tool.id === 'invert-colors') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      setIsProcessing(true);
      setError(null);
      setRasterProgress(null);
      try {
        const file = files[0];
        const pdfBytes = await invertColors(file, {
          mode: invertMode,
          dpi: rasterDpi,
          onProgress: (done, total) => setRasterProgress({ done, total }),
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.settings.invert-colors.failed', 'Failed to invert colors. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
        setRasterProgress(null);
      }
    } else if (tool.id === 'remove-annotations') {
      if (files.length === 0) {
        setError('Please upload a PDF file');
        return;
      }
      if (removeAnnotationGroups.length === 0) {
        setError(tr('tools.settings.remove-annotations.errorNothing', 'Select at least one annotation type to remove.'));
        return;
      }
      setIsProcessing(true);
      setError(null);
      try {
        const file = files[0];
        const pdfBytes = await removeAnnotations(file, { groups: removeAnnotationGroups });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        setError(friendlyError(err, tr('tools.settings.remove-annotations.failed', 'Failed to remove annotations. Please try again.')));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else if (tool.id === 'images-to-pdf') {
      if (files.length === 0) {
        setError(tr('tools.imagesToPdf.uploadFirst', 'Please upload at least one image file'));
        return;
      }

      // Validate that all files are images
      const invalidFiles = files.filter(
        file => !file.type.startsWith('image/') &&
        !file.name.match(/\.(png|jpe?g|jfif|webp|gif|bmp|avif|heic|heif|svg|tiff?|ico)$/i)
      );

      if (invalidFiles.length > 0) {
        setError(tr('tools.imagesToPdf.invalidFiles', 'These files are not images: {names}').replace('{names}', invalidFiles.map(f => f.name).join(', ')));
        return;
      }

      setIsProcessing(true);
      setError(null);

      try {
        // `files` is the list as the user ordered it (drag / move buttons): page order follows it.
        const pdfBytes = await imagesToPdf(files, {
          pageSize: 'A4',
          orientation: 'portrait',
          fitToPage: true,
          margin: 0,
        });
        setProcessedPdfBytes(pdfBytes);
        setIsComplete(true);
        setError(null);
      } catch (err) {
        // The converter names the failing file in its message; keep that over the generic text.
        const fallback = tr('tools.imagesToPdf.failed', 'Failed to convert images to PDF. Please try again.');
        setError(friendlyError(err, err instanceof Error && err.message ? err.message : fallback));
        setIsComplete(false);
        setProcessedPdfBytes(null);
      } finally {
        setIsProcessing(false);
      }
    } else {
      // Stub for other tools
      setIsProcessing(true);
      setTimeout(() => {
        setIsProcessing(false);
        setIsComplete(true);
      }, 2000);
    }
  };

  const handleReset = () => {
    uploadSeqRef.current++;
    setFiles([]);
    setIsProcessing(false);
    setIsComplete(false);
    setMergedPdfBytes(null);
    setSplitPdfResults(null);
    setProcessedPdfBytes(null);
    setProcessedText(null);
    setProcessedCsvFiles(null);
    setImageResults(null);
    setError(null);
    resetToolState();
  };

  const handleDownload = async () => {
    if (tool.id === 'merge') {
      if (!mergedPdfBytes) {
        console.error('Merged PDF bytes not available');
        setError('Merged PDF is not ready. Please try merging again.');
        return;
      }
      
      // Generate filename from input files
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '') 
        : 'merged';
      const filename = files.length > 1 
        ? `${baseName}_merged.pdf`
        : `${baseName}.pdf`;
      
      try {
        downloadMergedPdf(mergedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading PDF:', err);
        setError('Failed to download PDF. Please try again.');
      }
    } else if (tool.id === 'split' || tool.id === 'split-by-size' || tool.id === 'split-by-bookmarks') {
      if (!splitPdfResults || splitPdfResults.length === 0) {
        console.error('Split PDF results not available');
        setError('Split PDFs are not ready. Please try splitting again.');
        return;
      }
      
      try {
        if (tool.id === 'split') {
          await downloadSplitPdfs(splitPdfResults);
        } else if (tool.id === 'split-by-size') {
          await downloadSplitBySizePdfs(splitPdfResults);
        } else {
          await downloadSplitByBookmarksPdfs(splitPdfResults);
        }
      } catch (err) {
        console.error('Error downloading split PDFs:', err);
        setError('Failed to download PDFs. Please try again.');
      }
    } else if (tool.id === 'delete-pages' || tool.id === 'extract-pages') {
      if (!processedPdfBytes) {
        console.error('Processed PDF bytes not available');
        setError(`${tool.id === 'delete-pages' ? 'Updated' : 'Extracted'} PDF is not ready. Please try again.`);
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '') 
        : tool.id === 'delete-pages' ? 'updated' : 'extracted';
      const filename = tool.id === 'delete-pages'
        ? `${baseName}_updated.pdf`
        : `${baseName}_extracted.pdf`;
      
      try {
        if (tool.id === 'delete-pages') {
          downloadDeletePdf(processedPdfBytes, filename);
        } else {
          downloadExtractPdf(processedPdfBytes, filename);
        }
      } catch (err) {
        console.error('Error downloading PDF:', err);
        setError('Failed to download PDF. Please try again.');
      }
    } else if (tool.id === 'reorder') {
      if (!processedPdfBytes) {
        console.error('Reordered PDF bytes not available');
        setError('Reordered PDF is not ready. Please try again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '') 
        : 'reordered';
      const filename = `${baseName}_reordered.pdf`;
      
      try {
        downloadDeletePdf(processedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading PDF:', err);
        setError('Failed to download PDF. Please try again.');
      }
    } else if (tool.id === 'rotate') {
      if (!processedPdfBytes) {
        console.error('Rotated PDF bytes not available');
        setError('Rotated PDF is not ready. Please try again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '') 
        : 'rotated';
      const filename = `${baseName}_rotated.pdf`;
      
      try {
        downloadRotatePdf(processedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading PDF:', err);
        setError('Failed to download PDF. Please try again.');
      }
    } else if (tool.id === 'insert-blank') {
      if (!processedPdfBytes) {
        console.error('Updated PDF bytes not available');
        setError('Updated PDF is not ready. Please try again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '') 
        : 'updated';
      const filename = `${baseName}_updated.pdf`;
      
      try {
        downloadInsertBlankPdf(processedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading PDF:', err);
        setError('Failed to download PDF. Please try again.');
      }
    } else if (tool.id === 'duplicate-pages') {
      if (!processedPdfBytes) {
        console.error('Updated PDF bytes not available');
        setError('Updated PDF is not ready. Please try again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '') 
        : 'updated';
      const filename = `${baseName}_updated.pdf`;
      
      try {
        downloadDuplicatePdf(processedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading PDF:', err);
        setError('Failed to download PDF. Please try again.');
      }
    } else if (tool.id === 'sign') {
      if (!processedPdfBytes) {
        console.error('Signed PDF bytes not available');
        setError('Signed PDF is not ready. Please try again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '') 
        : 'signed';
      const filename = `${baseName}_signed.pdf`;
      
      try {
        downloadSignedPdf(processedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading signed PDF:', err);
        setError('Failed to download signed PDF. Please try again.');
      }
    } else if (tool.id === 'reverse-order') {
      if (!processedPdfBytes) {
        console.error('Reversed PDF bytes not available');
        setError('Reversed PDF is not ready. Please try again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '') 
        : 'reversed';
      const filename = `${baseName}_reversed.pdf`;
      
      try {
        downloadReversePdf(processedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading PDF:', err);
        setError('Failed to download PDF. Please try again.');
      }
    } else if (tool.id === 'redact') {
      if (!processedPdfBytes) {
        console.error('Redacted PDF bytes not available');
        setError('Redacted PDF is not ready. Please try again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '') 
        : 'redacted';
      const filename = `${baseName}_redacted.pdf`;
      
      try {
        downloadRedactedPdf(processedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading PDF:', err);
        setError('Failed to download PDF. Please try again.');
      }
    } else if (tool.id === 'remove-hidden-data') {
      if (!processedPdfBytes) {
        console.error('Sanitized PDF bytes not available');
        setError('Sanitized PDF is not ready. Please try again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '') 
        : 'sanitized';
      const filename = `${baseName}_sanitized.pdf`;
      
      try {
        downloadSanitizedPdf(processedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading PDF:', err);
        setError('Failed to download PDF. Please try again.');
      }
    } else if (tool.id === 'certificate') {
      if (!processedPdfBytes) {
        console.error('Certificate-signed PDF bytes not available');
        setError('Certificate-signed PDF is not ready. Please try again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '') 
        : 'certificate-signed';
      const filename = `${baseName}_certificate-signed.pdf`;
      
      try {
        downloadCertificateSignedPdf(processedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading PDF:', err);
        setError('Failed to download PDF. Please try again.');
      }
    } else if (tool.id === 'pdf-to-images') {
      if (!imageResults || imageResults.length === 0) {
        console.error('Image results not available');
        setError('Images are not ready. Please try converting again.');
        return;
      }
      
      try {
        // Download as ZIP if multiple images, otherwise download single image
        if (imageResults.length > 1) {
          await downloadImagesAsZip(imageResults, files[0] ? imageBaseName(files[0].name) : undefined);
        } else {
          // Single image download
          const link = document.createElement('a');
          link.href = imageResults[0].dataUrl;
          link.download = imageResults[0].filename;
          link.style.display = 'none';
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
        }
      } catch (err) {
        setError(friendlyError(err, tr('tools.pdfToImages.downloadFailed', 'Failed to download images. Please try again.')));
      }
    } else if (tool.id === 'images-to-pdf') {
      if (!processedPdfBytes) {
        console.error('PDF bytes not available');
        setError('PDF is not ready. Please try converting again.');
        return;
      }
      
      // Generate filename from input files
      const baseName = files.length > 0
        ? files[0].name.replace(/\.(png|jpe?g|jfif|webp|gif|bmp|avif|heic|heif|svg|tiff?|ico)$/i, '')
        : 'combined';
      const filename = files.length === 1
        ? `${baseName}.pdf`
        : `${baseName}_combined.pdf`;

      try {
        downloadImagesPdf(processedPdfBytes, filename);
      } catch (err) {
        setError(friendlyError(err, tr('tools.imagesToPdf.downloadFailed', 'Failed to download PDF. Please try again.')));
      }
    } else if (tool.id === 'pdf-to-word') {
      if (!processedPdfBytes) {
        console.error('Word document bytes not available');
        setError('Word document is not ready. Please try converting again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '')
        : 'converted';
      const filename = `${baseName}.docx`;
      
      try {
        downloadWord(processedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading Word document:', err);
        setError('Failed to download Word document. Please try again.');
      }
    } else if (tool.id === 'pdf-to-excel') {
      if (!processedPdfBytes) {
        console.error('Excel file bytes not available');
        setError('Excel file is not ready. Please try converting again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '')
        : 'converted';
      const filename = `${baseName}.xlsx`;
      
      try {
        downloadExcel(processedPdfBytes, filename);
      } catch (err) {
        console.error('Error downloading Excel file:', err);
        setError('Failed to download Excel file. Please try again.');
      }
    } else if (tool.id === 'pdf-to-text') {
      if (!processedText) {
        console.error('Text content not available');
        setError('Text content is not ready. Please try converting again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '')
        : 'extracted';
      const filename = `${baseName}.txt`;
      
      try {
        downloadText(processedText, filename);
      } catch (err) {
        console.error('Error downloading text file:', err);
        setError('Failed to download text file. Please try again.');
      }
    } else if (tool.id === 'pdf-to-csv') {
      if (!processedCsvFiles || processedCsvFiles.length === 0) {
        console.error('CSV files not available');
        setError('CSV files are not ready. Please try converting again.');
        return;
      }
      
      // Generate filename from input file
      const baseName = files.length > 0 
        ? files[0].name.replace(/\.pdf$/i, '')
        : 'extracted';
      
      try {
        if (processedCsvFiles.length === 1) {
          // Single CSV file
          const filename = processedCsvFiles[0].filename || `${baseName}.csv`;
          downloadCsv(processedCsvFiles[0].bytes, filename);
        } else {
          // Multiple CSV files - download as ZIP
          await downloadCsvFiles(processedCsvFiles, `${baseName}.zip`);
        }
      } catch (err) {
        console.error('Error downloading CSV file(s):', err);
        setError('Failed to download CSV file(s). Please try again.');
      }
    } else if (tool.id === 'pdf-to-html') {
      if (!processedText) {
        setError('HTML content is not ready. Please try converting again.');
        return;
      }
      const baseName = files.length > 0 ? files[0].name.replace(/\.pdf$/i, '') : 'converted';
      downloadHtml(processedText, `${baseName}.html`);
    } else if (tool.id === 'pdf-to-markdown') {
      if (!processedText) {
        setError('Markdown content is not ready. Please try converting again.');
        return;
      }
      const baseName = files.length > 0 ? files[0].name.replace(/\.pdf$/i, '') : 'converted';
      downloadMarkdown(processedText, `${baseName}.md`);
    } else if (tool.id === 'pdf-to-pptx') {
      if (!processedPdfBytes) {
        setError('PowerPoint file is not ready. Please try converting again.');
        return;
      }
      const baseName = files.length > 0 ? files[0].name.replace(/\.pdf$/i, '') : 'converted';
      downloadPptx(processedPdfBytes, `${baseName}.pptx`);
    } else if (tool.id === 'html-to-pdf' || tool.id === 'word-to-pdf' || tool.id === 'excel-to-pdf') {
      if (!processedPdfBytes) {
        setError('PDF file is not ready. Please try converting again.');
        return;
      }
      const baseName = files.length > 0 ? files[0].name.replace(/\.(html|htm|docx?|xlsx?)$/i, '') : 'converted';
      if (tool.id === 'html-to-pdf') {
        downloadHtmlPdf(processedPdfBytes, `${baseName}.pdf`);
      } else if (tool.id === 'word-to-pdf') {
        downloadWordPdf(processedPdfBytes, `${baseName}.pdf`);
      } else {
        downloadExcelPdf(processedPdfBytes, `${baseName}.pdf`);
      }
    } else if (tool.id === 'compress' || tool.id === 'add-watermark' || tool.id === 'page-numbers' || 
               tool.id === 'crop' || 
               tool.id === 'resize' || tool.id === 'flatten' || tool.id === 'metadata') {
      if (!processedPdfBytes) {
        setError('PDF file is not ready. Please try processing again.');
        return;
      }
      const baseName = files.length > 0 ? files[0].name.replace(/\.pdf$/i, '') : 'processed';
      const suffix = tool.id === 'compress' ? '_compressed' :
                     tool.id === 'add-watermark' ? '_watermarked' :
                     tool.id === 'page-numbers' ? '_numbered' :
                     tool.id === 'crop' ? '_cropped' :
                     tool.id === 'resize' ? '_resized' :
                     tool.id === 'flatten' ? '_flattened' :
                     '_updated';
      if (tool.id === 'compress') {
        downloadCompressedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'add-watermark') {
        downloadWatermarkedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'page-numbers') {
        downloadNumberedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'crop') {
        downloadCroppedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'resize') {
        downloadResizedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'flatten') {
        downloadFlattenedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else {
        downloadMetadataPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      }
    } else if (tool.id === 'extract-images') {
      if (!extractedImages || extractedImages.length === 0) {
        setError('No images extracted. Please try extracting again.');
        return;
      }
      const baseName = files.length > 0 ? files[0].name.replace(/\.pdf$/i, '') : 'extracted';

      try {
        // Images were encoded in the chosen format during extraction (the format buttons are
        // hidden once the result is shown), so they go straight into the ZIP.
        await downloadExtractedImages(extractedImages, baseName);
      } catch (err) {
        setError(friendlyError(err, tr('tools.pdfToImages.downloadFailed', 'Failed to download images. Please try again.')));
      }
    } else if (tool.id === 'remove-images' || tool.id === 'optimize-images' || tool.id === 'add-qr-code' ||
               tool.id === 'add-barcode' || tool.id === 'add-bookmarks' || tool.id === 'add-hyperlinks' ||
               tool.id === 'add-attachments' || tool.id === 'stamp' || tool.id === 'bates-numbering' ||
               tool.id === 'fill-sign' || tool.id === 'create-form' || tool.id === 'ocr' ||
               tool.id === 'searchable-pdf' || tool.id === 'repair' || tool.id === 'linearize' ||
               tool.id === 'color-space' || tool.id === 'pdfa' || tool.id === 'pdfx' ||
               tool.id === 'grayscale' || tool.id === 'invert-colors' || tool.id === 'remove-annotations') {
      if (!processedPdfBytes) {
        setError('PDF file is not ready. Please try processing again.');
        return;
      }
      const baseName = files.length > 0 ? files[0].name.replace(/\.pdf$/i, '') : 'processed';
      const suffix = tool.id === 'remove-images' ? '_no_images' :
                     tool.id === 'optimize-images' ? '_optimized' :
                     tool.id === 'add-qr-code' ? '_qr' :
                     tool.id === 'add-barcode' ? '_barcode' :
                     tool.id === 'add-bookmarks' ? '_bookmarked' :
                     tool.id === 'add-hyperlinks' ? '_hyperlinked' :
                     tool.id === 'add-attachments' ? '_attached' :
                     tool.id === 'stamp' ? '_stamped' :
                     tool.id === 'bates-numbering' ? '_bates' :
                     tool.id === 'fill-sign' ? '_filled_signed' :
                     tool.id === 'create-form' ? '_form' :
                     tool.id === 'ocr' ? '_ocr' :
                     tool.id === 'searchable-pdf' ? '_searchable' :
                     tool.id === 'repair' ? '_repaired' :
                     tool.id === 'linearize' ? '_linearized' :
                     tool.id === 'color-space' ? '_colorspace' :
                     tool.id === 'pdfa' ? '_pdfa' :
                     tool.id === 'pdfx' ? '_pdfx' :
                     tool.id === 'grayscale' ? '_grayscale' :
                     tool.id === 'invert-colors' ? '_inverted' :
                     tool.id === 'remove-annotations' ? '_clean' :
                     '_updated';
      if (tool.id === 'remove-images') {
        downloadNoImagesPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'optimize-images') {
        downloadOptimizedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'add-qr-code') {
        downloadQrCodePdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'add-barcode') {
        downloadBarcodePdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'add-bookmarks') {
        downloadBookmarkedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'add-hyperlinks') {
        downloadHyperlinkedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'add-attachments') {
        downloadAttachedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'stamp') {
        downloadStampedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'bates-numbering') {
        downloadBatesPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'fill-sign') {
        downloadFillSignPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'create-form') {
        downloadFormPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'ocr') {
        downloadOcrPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'searchable-pdf') {
        downloadSearchablePdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'repair') {
        downloadRepairedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'linearize') {
        downloadLinearizedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'color-space') {
        downloadColorSpacePdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'pdfa') {
        downloadPdfa(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'pdfx') {
        downloadPdfx(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'grayscale') {
        downloadGrayscalePdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else if (tool.id === 'invert-colors') {
        downloadInvertedPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      } else {
        downloadNoAnnotationsPdf(processedPdfBytes, `${baseName}${suffix}.pdf`);
      }
    } else if (tool.id === 'compare' || tool.id === 'pdf-statistics' || tool.id === 'accessibility' || tool.id === 'validate') {
      if (!processedText) {
        setError('Results are not ready. Please try processing again.');
        return;
      }
      const baseName = files.length > 0 ? files[0].name.replace(/\.pdf$/i, '') : 'result';
      const extension = tool.id === 'compare' ? '.json' :
                        tool.id === 'pdf-statistics' ? '.json' :
                        tool.id === 'accessibility' ? '.json' :
                        '.json';
      downloadText(processedText, `${baseName}_${tool.id}${extension}`);
    } else {
      // Stub for other tools
      alert('This is a stub — download functionality will be implemented soon!');
    }
  };

  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const acceptAttr = config.acceptTypes || '.pdf,application/pdf';

  // A PDF dropped next to the zone (or while the Done card is shown, where the zone is not
  // rendered) must not make the browser navigate away from the tool: guard the whole document,
  // and hand drops outside the zone to the tool while a new upload is possible.
  const handleFilesRef = useRef(handleFiles);
  useEffect(() => { handleFilesRef.current = handleFiles; }, [handleFiles]);
  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onDragOver = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      const insideZone = e.target instanceof Element && e.target.closest('.upload-zone');
      if (insideZone || isCompleteRef.current || isProcessingRef.current) return;
      handleFilesRef.current(e.dataTransfer?.files ?? null);
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  // Rendered in both the upload and the Done state (download failures happen there).
  const errorBanner = error ? (
    <div className="mb-6 p-4 rounded-xl border border-error-500/30 bg-error-500/5 animate-fade-in" role="alert">
      <div className="flex items-start gap-3">
        <X size={20} strokeWidth={2} className="text-error-400 flex-shrink-0 mt-0.5" />
        <div className="flex-1">
          <p className="text-sm font-medium text-error-300 mb-1">{tr('common.error', 'Error')}</p>
          <p className="text-sm text-error-400/80">{displayError(error)}</p>
        </div>
        <button
          onClick={() => setError(null)}
          className="text-error-400 hover:text-error-300 transition-colors"
          aria-label={tr('common.dismissError', 'Dismiss error')}
        >
          <X size={16} strokeWidth={2} />
        </button>
      </div>
    </div>
  ) : null;

  const resultLabel = tr(`tools.view.${tool.id}.resultLabel`, config.resultLabel);
  const chooseFileLabel = config.acceptMultiple
    ? tr('tools.view.chooseFiles', 'Choose Files')
    : tr('tools.view.chooseFile', 'Choose File');

  return (
    <div className="w-full max-w-3xl mx-auto animate-fade-in" >
      {/* Back button & Title */}
      <div className="mb-6">
        <button
          onClick={onBack}
          className="flex items-center gap-2 text-surface-400 hover:text-surface-200 transition-colors mb-4 group"
        >
          <ArrowLeft size={20} strokeWidth={2} className="transition-transform group-hover:-translate-x-1" />
          <span className="text-sm font-medium">{tr('tools.view.back', 'Back to Tools')}</span>
        </button>

        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-primary-500/15 flex items-center justify-center text-primary-400">
            {tool.icon}
          </div>
          <div>
            <TitleTag className="text-2xl font-bold text-white">{tr(`tools.items.${tool.id}.title`, tool.title)}</TitleTag>
            <p className="text-surface-400 text-sm">{tr(`tools.items.${tool.id}.desc`, tool.description)}</p>
          </div>
        </div>
      </div>

      {/* Steps indicator */}
      {(tool.id !== 'split' || locale !== 'en') && (
        <div className="mb-6 p-4 rounded-xl bg-surface-800/40 border border-surface-700/50">
          <div className="flex items-start gap-3">
            <CheckCircle size={20} strokeWidth={2} className="text-primary-400 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.view.howItWorks', 'How it works:')}</p>
              <ol className="space-y-1">
                {config.steps.map((step, idx) => (
                  <li key={idx} className="flex items-center gap-2 text-sm text-surface-400">
                    <span className={`
                      flex-shrink-0 w-5 h-5 rounded-full text-xs font-bold flex items-center justify-center
                      ${idx === 0 && files.length > 0 ? 'bg-success-500/20 text-success-400' : ''}
                      ${idx === 0 && files.length === 0 ? 'bg-primary-500/20 text-primary-400' : ''}
                      ${idx === 1 && files.length > 0 && !isComplete ? 'bg-primary-500/20 text-primary-400' : ''}
                      ${idx === 1 && (files.length === 0 || isComplete) ? 'bg-surface-700/50 text-surface-500' : ''}
                      ${idx === 2 && isComplete ? 'bg-success-500/20 text-success-400' : ''}
                      ${idx === 2 && !isComplete ? 'bg-surface-700/50 text-surface-500' : ''}
                    `}>
                      {(idx === 0 && files.length > 0) || (idx === 2 && isComplete) ? (
                        <CircleCheck size={12} strokeWidth={3} />
                      ) : (
                        idx + 1
                      )}
                    </span>
                    <span className={
                      (idx === 0 && files.length > 0) || (idx === 2 && isComplete)
                        ? 'text-success-400 line-through'
                        : ''
                    }>
                      {tr(`tools.view.${tool.id}.steps.${idx + 1}`, step)}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>
      )}

      {/* Completed state */}
      {isComplete ? (
        <div className="animate-fade-in">
          <div className="p-8 rounded-2xl border border-success-500/30 bg-success-500/5 text-center">
            <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-success-500/20 flex items-center justify-center">
              <CircleCheck size={32} strokeWidth={2} className="text-success-400" />
            </div>
            <h3 className="text-xl font-bold text-white mb-2">{tr('tools.complete.done', 'Done!')}</h3>
            <p className="text-surface-400 mb-6">
              {tr('tools.complete.readyPrefix', 'Your')} {resultLabel.toLowerCase()} {tr('tools.complete.readySuffix', 'is ready to download.')}
            </p>

            {/* compress / optimize-images / remove-images: before/after size so the claim is verifiable */}
            {(tool.id === 'compress' || tool.id === 'optimize-images' || tool.id === 'remove-images') && enhanceStats && (
              <div className="mb-6 text-sm text-surface-300 space-y-1" data-testid="enhance-stats">
                {enhanceStats.unchanged ? (
                  <p>
                    {tool.id === 'optimize-images' && enhanceStats.imagesFound === 0
                      ? tr('tools.view.enhance.noImages', 'No images were found in this PDF, so the file was left unchanged.')
                      : tr('tools.view.enhance.notSmaller', 'This PDF could not be made smaller at this setting, so the original file is returned unchanged.')}
                  </p>
                ) : (
                  <p>
                    {tr('tools.view.enhance.sizeResult', '{original} → {result} ({percent}% smaller)')
                      .replace('{original}', formatBytes(enhanceStats.originalSize))
                      .replace('{result}', formatBytes(enhanceStats.resultSize))
                      .replace('{percent}', String(Math.max(0, Math.round((1 - enhanceStats.resultSize / Math.max(1, enhanceStats.originalSize)) * 100))))}
                  </p>
                )}
                {tool.id === 'remove-images' && (
                  <p className="text-surface-400">
                    {(enhanceStats.imagesChanged ?? 0) === 0
                      ? tr('tools.view.enhance.noImages', 'No images were found in this PDF, so the file was left unchanged.')
                      : tr('tools.view.enhance.imagesRemoved', '{n} image(s) removed').replace('{n}', String(enhanceStats.imagesChanged))}
                  </p>
                )}
                {tool.id !== 'remove-images' && !enhanceStats.unchanged && (enhanceStats.imagesFound ?? 0) > 0 && (
                  <p className="text-surface-400">
                    {tr('tools.view.enhance.imagesRecoded', '{n} of {total} image(s) recompressed')
                      .replace('{n}', String(enhanceStats.imagesChanged ?? 0))
                      .replace('{total}', String(enhanceStats.imagesFound ?? 0))}
                  </p>
                )}
              </div>
            )}

            {/* Download button */}
            <div className="flex items-center justify-center gap-3">
              <button
                className={`btn-primary btn-lg ${
                  (tool.id === 'merge' && !mergedPdfBytes) || 
                  ((tool.id === 'split' || tool.id === 'split-by-size' || tool.id === 'split-by-bookmarks') && (!splitPdfResults || splitPdfResults.length === 0)) ||
                  ((tool.id === 'delete-pages' || tool.id === 'extract-pages') && !processedPdfBytes) ||
                  (tool.id === 'reorder' && !processedPdfBytes) ||
                  (tool.id === 'rotate' && !processedPdfBytes) ||
                  ((tool.id === 'pdf-to-word' || tool.id === 'pdf-to-excel' || tool.id === 'pdf-to-pptx' || 
                    tool.id === 'html-to-pdf' || tool.id === 'word-to-pdf' || tool.id === 'excel-to-pdf' ||
                    tool.id === 'compress' || tool.id === 'add-watermark' || tool.id === 'page-numbers' ||
                    tool.id === 'crop' ||
                    tool.id === 'resize' || tool.id === 'flatten' || tool.id === 'metadata' ||
                    tool.id === 'remove-images' || tool.id === 'optimize-images' || tool.id === 'add-qr-code' ||
                    tool.id === 'add-barcode' || tool.id === 'add-bookmarks' || tool.id === 'add-hyperlinks' ||
                    tool.id === 'add-attachments' || tool.id === 'stamp' || tool.id === 'bates-numbering' ||
                    tool.id === 'fill-sign' || tool.id === 'create-form' || tool.id === 'ocr' ||
                    tool.id === 'searchable-pdf' || tool.id === 'repair' || tool.id === 'linearize' ||
                    tool.id === 'color-space' || tool.id === 'pdfa' || tool.id === 'pdfx' ||
                    tool.id === 'grayscale' || tool.id === 'invert-colors' || tool.id === 'remove-annotations') && !processedPdfBytes) ||
                  ((tool.id === 'pdf-to-text' || tool.id === 'pdf-to-html' || tool.id === 'pdf-to-markdown' ||
                   tool.id === 'compare' || tool.id === 'pdf-statistics' || tool.id === 'accessibility' ||
                   tool.id === 'validate') && !processedText) ||
                  (tool.id === 'pdf-to-csv' && (!processedCsvFiles || processedCsvFiles.length === 0)) ||
                  (tool.id === 'extract-images' && (!imageResults || imageResults.length === 0))
                    ? 'opacity-50 cursor-not-allowed' 
                    : ''
                }`}
                onClick={() => {
                  handleDownload().catch((err) => {
                    console.error('Error downloading result:', err);
                    setError(friendlyError(err, tr('tools.errors.downloadFailed', 'The download failed. Please try again.')));
                  });
                }}
                disabled={
                  (tool.id === 'merge' && !mergedPdfBytes) ||
                  ((tool.id === 'split' || tool.id === 'split-by-size' || tool.id === 'split-by-bookmarks') && (!splitPdfResults || splitPdfResults.length === 0)) ||
                  ((tool.id === 'delete-pages' || tool.id === 'extract-pages') && !processedPdfBytes) ||
                  (tool.id === 'reorder' && !processedPdfBytes) ||
                  (tool.id === 'rotate' && !processedPdfBytes) ||
                  ((tool.id === 'pdf-to-word' || tool.id === 'pdf-to-excel' || tool.id === 'pdf-to-pptx' || 
                    tool.id === 'html-to-pdf' || tool.id === 'word-to-pdf' || tool.id === 'excel-to-pdf' ||
                    tool.id === 'compress' || tool.id === 'add-watermark' || tool.id === 'page-numbers' ||
                    tool.id === 'crop' ||
                    tool.id === 'resize' || tool.id === 'flatten' || tool.id === 'metadata' ||
                    tool.id === 'remove-images' || tool.id === 'optimize-images' || tool.id === 'add-qr-code' ||
                    tool.id === 'add-barcode' || tool.id === 'add-bookmarks' || tool.id === 'add-hyperlinks' ||
                    tool.id === 'add-attachments' || tool.id === 'stamp' || tool.id === 'bates-numbering' ||
                    tool.id === 'fill-sign' || tool.id === 'create-form' || tool.id === 'ocr' ||
                    tool.id === 'searchable-pdf' || tool.id === 'repair' || tool.id === 'linearize' ||
                    tool.id === 'color-space' || tool.id === 'pdfa' || tool.id === 'pdfx' ||
                    tool.id === 'grayscale' || tool.id === 'invert-colors' || tool.id === 'remove-annotations') && !processedPdfBytes) ||
                  ((tool.id === 'pdf-to-text' || tool.id === 'pdf-to-html' || tool.id === 'pdf-to-markdown' ||
                   tool.id === 'compare' || tool.id === 'pdf-statistics' || tool.id === 'accessibility' ||
                   tool.id === 'validate') && !processedText) ||
                  (tool.id === 'pdf-to-csv' && (!processedCsvFiles || processedCsvFiles.length === 0)) ||
                  (tool.id === 'extract-images' && (!imageResults || imageResults.length === 0))
                }
              >
                <FileText size={20} strokeWidth={2} />
                {tr('tools.complete.download', 'Download')} {resultLabel}
                {(tool.id === 'split' || tool.id === 'split-by-size' || tool.id === 'split-by-bookmarks') && splitPdfResults && splitPdfResults.length > 0 && (
                  <span className="ml-2 text-xs">({splitPdfResults.length} {tr('tools.complete.files', 'files')})</span>
                )}
                {tool.id === 'pdf-to-csv' && processedCsvFiles && processedCsvFiles.length > 1 && (
                  <span className="ml-2 text-xs">({processedCsvFiles.length} {tr('tools.complete.files', 'files')})</span>
                )}
                {tool.id === 'extract-images' && extractedImages && extractedImages.length > 0 && (
                  <span className="ml-2 text-xs">
                    ({extractedImages.length === 1
                      ? tr('tools.extractImages.extractedOne', '1 image extracted')
                      : tr('tools.extractImages.extractedCount', '{n} images extracted').replace('{n}', String(extractedImages.length))})
                  </span>
                )}
              </button>
              <button
                onClick={handleReset}
                className="btn-secondary btn-lg"
              >
                {tr('tools.complete.startOver', 'Start Over')}
              </button>
            </div>
            {tool.id === 'merge' && !mergedPdfBytes && (
              <p className="text-xs text-warning-400 text-center mt-2">
                {tr('tools.complete.mergeNotReady', 'Merged PDF is not ready. Please try merging again.')}
              </p>
            )}
            {(tool.id === 'split' || tool.id === 'split-by-size' || tool.id === 'split-by-bookmarks') && (!splitPdfResults || splitPdfResults.length === 0) && (
              <p className="text-xs text-warning-400 text-center mt-2">
                {tr('tools.complete.splitNotReady', 'Split PDFs are not ready. Please try splitting again.')}
              </p>
            )}
            {tool.id === 'split-by-size' && oversizedParts.length > 0 && (
              <div className="mt-4 p-3 rounded-lg bg-warning-500/10 border border-warning-500/30 text-left">
                <p className="text-xs font-medium text-warning-400 mb-1">
                  ⚠ {tr('tools.splitBySize.oversizedTitle', 'Some parts are larger than the limit')}
                </p>
                <p className="text-xs text-surface-400 mb-1">
                  {tr('tools.splitBySize.oversizedExplain', 'A single page cannot be split any further, so these parts exceed the limit of')} {useCustomSize ? `${customSizeValue} ${customSizeUnit}` : maxFileSize}:
                </p>
                <ul className="text-xs text-surface-300 space-y-0.5">
                  {oversizedParts.map((part) => (
                    <li key={part.filename}>
                      {part.filename} — {formatBytes(part.bytes)} ({tr('tools.splitBySize.page', 'page')} {part.page})
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {(tool.id === 'delete-pages' || tool.id === 'extract-pages') && !processedPdfBytes && (
              <p className="text-xs text-warning-400 text-center mt-2">
                {tool.id === 'delete-pages'
                  ? tr('tools.complete.updatedNotReady', 'Updated PDF is not ready. Please try again.')
                  : tr('tools.complete.extractedNotReady', 'Extracted PDF is not ready. Please try again.')}
              </p>
            )}
            {tool.id === 'reorder' && !processedPdfBytes && (
              <p className="text-xs text-warning-400 text-center mt-2">
                {tr('tools.complete.reorderedNotReady', 'Reordered PDF is not ready. Please try again.')}
              </p>
            )}
            {tool.id === 'rotate' && !processedPdfBytes && (
              <p className="text-xs text-warning-400 text-center mt-2">
                {tr('tools.complete.rotatedNotReady', 'Rotated PDF is not ready. Please try again.')}
              </p>
            )}
          </div>
          {errorBanner && <div className="mt-4">{errorBanner}</div>}
        </div>
      ) : (
        <>
          {/* Upload Area */}
          <div
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            className={`
              upload-zone p-8 min-h-[200px] mb-4
              ${isDragging ? 'upload-zone-active' : ''}
              ${isProcessing ? 'opacity-60 pointer-events-none' : ''}
            `}
            aria-disabled={isProcessing}
          >
            <input
              type="file"
              accept={acceptAttr}
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                // Clear the value so picking the same file again (after removing it) fires change.
                e.target.value = '';
                handleFiles(picked);
              }}
              className={tool.id === 'split' ? 'sr-only peer' : 'hidden'}
              aria-label={tool.id === 'split' ? chooseFileLabel : undefined}
              id={`tool-file-input-${tool.id}`}
              multiple={config.acceptMultiple}
              disabled={isProcessing}
            />

            <label
              htmlFor={`tool-file-input-${tool.id}`}
              className="w-full cursor-pointer rounded-lg peer-focus-visible:ring-2 peer-focus-visible:ring-primary-400 peer-focus-visible:ring-offset-4 peer-focus-visible:ring-offset-surface-900"
            >
              <div className="space-y-4 text-center">
                <div className={`
                  relative w-16 h-16 mx-auto rounded-2xl transition-all duration-300
                  ${isDragging ? 'bg-primary-500/20 scale-110' : 'bg-surface-700/50'}
                  flex items-center justify-center
                `}>
                  <svg
                    className={`w-8 h-8 transition-colors duration-200 ${isDragging ? 'text-primary-400' : 'text-surface-400'}`}
                    fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m6.75 12l-3-3m0 0l-3 3m3-3v6m-1.5-15H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
                  </svg>
                  {isDragging && (
                    <div className="absolute inset-0 rounded-2xl bg-primary-500/20 animate-pulse" />
                  )}
                </div>

                <div className="space-y-1">
                  <p className="text-base font-medium text-surface-200">
                    {isDragging ? tr('tools.view.dropHere', 'Drop here!') : tr(`tools.view.${tool.id}.uploadLabel`, config.uploadLabel)}
                  </p>
                  <p className="text-sm text-surface-500">{tr(`tools.view.${tool.id}.uploadDescription`, config.uploadDescription)}</p>
                </div>

                <span className="btn btn-md btn-primary inline-flex font-semibold">
                  <Upload size={16} strokeWidth={2} />
                  {chooseFileLabel}
                </span>
              </div>
            </label>
          </div>

          {/* Tool Info Section - Show before file upload */}
          {files.length === 0 && <ToolInfo tool={tool} />}

          {/* Files list */}
          {files.length > 0 && (
            <div className="mb-6 space-y-2 animate-fade-in">
              <p className="text-sm font-medium text-surface-300 mb-2">
                {(() => {
                  const key = 'tools.view.filesSelected';
                  const msg = t(key);
                  if (msg && msg !== key) {
                    return msg.replace('{n}', String(files.length));
                  }
                  return `${files.length} file${files.length > 1 ? 's' : ''} selected:`;
                })()}
              </p>
              {files.map((file, idx) => (
                <div
                  key={`${file.name}-${idx}`}
                  className="flex items-center gap-3 p-3 rounded-xl bg-surface-800/50 border border-surface-700/50 group"
                  draggable={config.acceptMultiple && files.length > 1 && !isProcessing}
                  onDragStart={(e) => {
                    if (!config.acceptMultiple || files.length < 2) return;
                    dragFileIndexRef.current = idx;
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', String(idx)); // Firefox needs data to start a drag
                  }}
                  onDragOver={(e) => {
                    // Only a row drag is accepted here; a file drop from the desktop keeps bubbling
                    // to the upload zone's own handlers (this list is outside that zone).
                    if (dragFileIndexRef.current === null) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                  }}
                  onDrop={(e) => {
                    const from = dragFileIndexRef.current;
                    dragFileIndexRef.current = null;
                    if (from === null) return;
                    e.preventDefault();
                    e.stopPropagation();
                    moveFile(from, idx);
                  }}
                  onDragEnd={() => { dragFileIndexRef.current = null; }}
                >
                  {/* File icon */}
                  <div className="w-10 h-10 rounded-lg bg-error-500/10 flex items-center justify-center flex-shrink-0">
                    <FileText size={20} strokeWidth={1.5} className="text-error-400" />
                  </div>

                  {/* File info */}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-surface-200 truncate">{file.name}</p>
                    <p className="text-xs text-surface-500">{formatFileSize(file.size)}</p>
                  </div>

                  {/* Reorder controls (for multi-file tools): drag handle + buttons for touch/keyboard */}
                  {config.acceptMultiple && files.length > 1 && (
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => moveFile(idx, idx - 1)}
                        disabled={isProcessing || idx === 0}
                        className="p-1 rounded-lg text-surface-500 hover:text-primary-400 hover:bg-surface-700/50 disabled:opacity-30 disabled:hover:text-surface-500 transition-colors"
                        title={tr('tools.view.reorder.moveUp', 'Move up')}
                        aria-label={tr('tools.view.reorder.moveUp', 'Move up')}
                      >
                        <ChevronUp size={16} strokeWidth={2} />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveFile(idx, idx + 1)}
                        disabled={isProcessing || idx === files.length - 1}
                        className="p-1 rounded-lg text-surface-500 hover:text-primary-400 hover:bg-surface-700/50 disabled:opacity-30 disabled:hover:text-surface-500 transition-colors"
                        title={tr('tools.view.reorder.moveDown', 'Move down')}
                        aria-label={tr('tools.view.reorder.moveDown', 'Move down')}
                      >
                        <ChevronDown size={16} strokeWidth={2} />
                      </button>
                      <div className="text-surface-500 cursor-grab active:cursor-grabbing p-1" title={tr('tools.view.reorder.dragHandle', 'Drag to reorder')}>
                        <GripVertical size={16} strokeWidth={2} />
                      </div>
                    </div>
                  )}

                  {/* Remove button */}
                  <button
                    onClick={() => handleRemoveFile(idx)}
                    disabled={isProcessing}
                    className="opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 disabled:opacity-30 p-1.5 rounded-lg hover:bg-error-500/10 text-surface-500 hover:text-error-400 transition-all"
                    title={tr('tools.view.removeFile', 'Remove file')}
                    aria-label={tr('tools.view.removeFile', 'Remove file')}
                  >
                    <X size={16} strokeWidth={2} />
                  </button>
                </div>
              ))}

              {/* Add more files button (for multi-file tools) */}
              {config.acceptMultiple && (
                <label
                  htmlFor={`tool-file-input-${tool.id}`}
                  aria-disabled={isProcessing}
                  className={`flex items-center justify-center gap-2 p-3 rounded-xl border-2 border-dashed border-surface-700/50 hover:border-primary-500/30 text-surface-500 hover:text-primary-400 cursor-pointer transition-colors ${isProcessing ? 'opacity-60 pointer-events-none' : ''}`}
                >
                  <Plus size={16} strokeWidth={2} />
                  <span className="text-sm font-medium">{tr('tools.view.addMoreFiles', 'Add More Files')}</span>
                </label>
              )}
            </div>
          )}

          {/* Tool-specific options stub */}
          {files.length > 0 && (
            <div className="mb-6 animate-fade-in">
              {/* Reorder pages */}
              {tool.id === 'reorder' && totalPages !== null && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50">
                  <p className="text-sm font-medium text-surface-200 mb-2">
                    {tr('tools.view.reorder.title', 'Reorder Pages')}
                  </p>
                  <p className="text-xs text-surface-400 mb-3">
                    {tr('tools.view.reorder.hint', 'Drag pages to reorder or use position selectors to set the order')}
                  </p>
                  <PageReorder
                    totalPages={totalPages}
                    pdfFile={files.length > 0 ? files[0] : null}
                    onChange={setPageOrder}
                  />
                </div>
              )}

              {/* Reverse order: step 2 of the tool promises a preview of the new order */}
              {tool.id === 'reverse-order' && totalPages !== null && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50">
                  <ReverseOrderPreview totalPages={totalPages} pdfFile={files.length > 0 ? files[0] : null} />
                </div>
              )}
              
              {/* Compression level */}
              {tool.id === 'compress' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50">
                  <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.view.compress.level', 'Compression Level')}</p>
                  <div className="flex gap-2">
                    {(['Low', 'Medium', 'High'] as const).map((level) => {
                      const levelKey = level.toLowerCase() as 'low' | 'medium' | 'high';
                      const isSelected = compressionLevel === levelKey;
                      return (
                        <button
                          key={level}
                          onClick={() => setCompressionLevel(levelKey)}
                          className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                            isSelected 
                              ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' 
                              : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                          }`}
                        >
                          {tr(`tools.view.compress.${levelKey}`, level)}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-xs text-surface-400 mt-3">
                    {compressionLevel === 'low'
                      ? tr('tools.view.compress.hint.low', 'Best quality: photos are re-encoded at JPEG quality 85% and limited to 3000 px (print-safe).')
                      : compressionLevel === 'high'
                        ? tr('tools.view.compress.hint.high', 'Smallest file: JPEG quality 50%, photos limited to 1200 px (visibly softer, good for e-mail).')
                        : tr('tools.view.compress.hint.medium', 'Balanced: JPEG quality 70%, photos limited to 2000 px (sharp on screen and on a desk printer).')}{' '}
                    {tr('tools.view.compress.hint.always', 'Text, bookmarks, forms and document properties are always kept.')}
                  </p>
                </div>
              )}

              {/* Rotate pages */}
              {tool.id === 'rotate' && totalPages !== null && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50">
                  <p className="text-sm font-medium text-surface-200 mb-2">
                    {tr('tools.view.rotate.title', 'Rotate Pages')}
                  </p>
                  <p className="text-xs text-surface-400 mb-3">
                    {tr('tools.view.rotate.help', 'Select pages and choose rotation angle. Click on thumbnails to preview.')}
                  </p>
                  <PageRotate
                    totalPages={totalPages}
                    pdfFile={files.length > 0 ? files[0] : null}
                    onChange={setPageRotations}
                  />
                </div>
              )}

              {/* Image format and settings for pdf-to-images */}
              {tool.id === 'pdf-to-images' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.pdfToImages.imageFormat', 'Image Format')}</p>
                    <div className="flex gap-2">
                      {(['PNG', 'JPEG', 'WebP'] as ImageFormat[]).map((format) => (
                        <button
                          key={format}
                          onClick={() => setImageFormat(format)}
                          className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                            format === imageFormat
                              ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                              : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                          }`}
                        >
                          {format}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Quality slider for JPEG/WebP */}
                  {(imageFormat === 'JPEG' || imageFormat === 'WebP') && (
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm font-medium text-surface-200">{tr('tools.pdfToImages.quality', 'Quality')}</p>
                        <span className="text-xs text-surface-400">{Math.round(imageQuality * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min="0.1"
                        max="1"
                        step="0.01"
                        value={imageQuality}
                        onChange={(e) => setImageQuality(parseFloat(e.target.value))}
                        className="w-full h-2 bg-surface-700 rounded-lg appearance-none cursor-pointer accent-primary-500"
                      />
                      <div className="flex justify-between text-xs text-surface-500 mt-1">
                        <span>{tr('tools.pdfToImages.lowerSize', 'Lower size')}</span>
                        <span>{tr('tools.pdfToImages.higherQuality', 'Higher quality')}</span>
                      </div>
                    </div>
                  )}

                  {/* Scale factor */}
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-sm font-medium text-surface-200">{tr('tools.pdfToImages.resolutionScale', 'Resolution Scale')}</p>
                      <span className="text-xs text-surface-400">{imageScale}x</span>
                    </div>
                    <input
                      type="range"
                      min="0.5"
                      max="4"
                      step="0.5"
                      value={imageScale}
                      onChange={(e) => setImageScale(parseFloat(e.target.value))}
                      className="w-full h-2 bg-surface-700 rounded-lg appearance-none cursor-pointer accent-primary-500"
                    />
                    <div className="flex justify-between text-xs text-surface-500 mt-1">
                      <span>{tr('tools.pdfToImages.lowerQuality', 'Lower quality')}</span>
                      <span>{tr('tools.pdfToImages.higherQuality', 'Higher quality')}</span>
                    </div>
                    <p className="text-xs text-surface-500 mt-2">
                      {imageScale === 1
                        ? tr('tools.pdfToImages.originalSize', 'Original size')
                        : imageScale < 1
                          ? tr('tools.pdfToImages.reducedSize', 'Reduced size')
                          : tr('tools.pdfToImages.enhancedSize', 'Enhanced size')} ({imageScale * 100}% {tr('tools.pdfToImages.ofOriginal', 'of original')})
                    </p>
                  </div>

                  {/* Page range selector */}
                  {totalPages && (
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">
                        {tr('tools.pdfToImages.pagesOptional', 'Pages to Convert (optional)')}
                      </p>
                      <p className="text-xs text-surface-400 mb-3">
                        {tr('tools.pdfToImages.pagesHelp', 'Leave empty to convert all pages. Examples: "1-5", "1,3,5", "1-3,5,7-9"')}
                      </p>
                      <input
                        type="text"
                        value={pageRange}
                        onChange={(e) => setPageRange(e.target.value)}
                        placeholder={`${tr('tools.pdfToImages.allPages', 'All pages')} (1-${totalPages})`}
                        className="w-full px-3 py-2 rounded-lg bg-surface-700/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500/50 focus:border-primary-500/50"
                      />
                      {pageRange.trim() && (
                        <p className="text-xs text-surface-500 mt-2">
                          {tr('tools.pdfToImages.pdfHas', 'The PDF has')} {totalPages} {totalPages !== 1 ? tr('pageselector.pages', 'pages') : tr('pageselector.page', 'page')}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Page range for the text converters (pdf-to-word / text / html / markdown) */}
              {TEXT_CONVERT_TOOLS.has(tool.id) && totalPages && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-3">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">
                      {tr('tools.pdfToWord.pagesOptional', 'Pages to Convert (optional)')}
                    </p>
                    <p className="text-xs text-surface-400 mb-3">
                      {tr('tools.pdfToWord.pagesHelp', 'Leave empty to convert all pages. Examples: "1-5", "1,3,5", "1-3,5,7-9"')}
                    </p>
                    <input
                      type="text"
                      value={pageRange}
                      onChange={(e) => setPageRange(e.target.value)}
                      placeholder={`${tr('tools.pdfToWord.allPages', 'All pages')} (1-${totalPages})`}
                      aria-invalid={pageRange.trim() ? !isTextConvertRangeValid(pageRange, totalPages) : undefined}
                      className="w-full px-3 py-2 rounded-lg bg-surface-700/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500/50 focus:border-primary-500/50"
                    />
                    {pageRange.trim() && !isTextConvertRangeValid(pageRange, totalPages) && (
                      <p className="text-xs text-error-400 mt-2" role="alert">
                        {tr('tools.settings.convertText.rangeInvalid', 'Invalid page selection. Use page numbers and ranges such as 1-3, 5, 8-10.')}
                      </p>
                    )}
                    {pageRange.trim() && (
                      <p className="text-xs text-surface-500 mt-2">
                        {tr('tools.pdfToWord.pdfHas', 'PDF has')} {totalPages} {totalPages !== 1 ? tr('pageselector.pages', 'pages') : tr('pageselector.page', 'page')}
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Page range + CSV / slide options for pdf-to-excel, pdf-to-csv, pdf-to-pptx */}
              {TABLE_CONVERT_TOOLS.has(tool.id) && totalPages && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <label htmlFor="table-convert-page-range" className="block text-sm font-medium text-surface-200 mb-2">
                      {tr('tools.settings.convertPages.pagesOptional', 'Pages to convert (optional)')}
                    </label>
                    <p className="text-xs text-surface-400 mb-3">
                      {tr('tools.settings.convertPages.pagesHelp', 'Leave empty to convert all pages. Examples: 1-5, 1,3,5, 1-3,5,7-9')}
                    </p>
                    <input
                      id="table-convert-page-range"
                      type="text"
                      value={pageRange}
                      onChange={(e) => setPageRange(e.target.value)}
                      placeholder={`${tr('tools.settings.convertPages.allPages', 'All pages')} (1-${totalPages})`}
                      aria-invalid={pageRange.trim() ? !isTableConvertRangeValid(pageRange, totalPages) : undefined}
                      className="w-full px-3 py-2 rounded-lg bg-surface-700/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500/50 focus:border-primary-500/50"
                    />
                    {pageRange.trim() && !isTableConvertRangeValid(pageRange, totalPages) && (
                      <p className="text-xs text-error-400 mt-2" role="alert">
                        {tr('tools.errors.INVALID_PAGE_RANGE', PDF_ERROR_MESSAGES.INVALID_PAGE_RANGE)}
                      </p>
                    )}
                    {pageRange.trim() && (
                      <p className="text-xs text-surface-500 mt-2">
                        {tr('tools.settings.convertPages.pdfHas', 'The PDF has')} {totalPages} {totalPages !== 1 ? tr('pageselector.pages', 'pages') : tr('pageselector.page', 'page')}
                      </p>
                    )}
                  </div>

                  {tool.id === 'pdf-to-csv' && (
                    <div className="space-y-3">
                      <p className="text-sm font-medium text-surface-200">{tr('tools.settings.pdfToCsv.heading', 'CSV options')}</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label htmlFor="pdf-to-csv-delimiter" className="block text-xs text-surface-400 mb-1">
                            {tr('tools.settings.pdfToCsv.delimiter', 'Delimiter')}
                          </label>
                          <select
                            id="pdf-to-csv-delimiter"
                            value={csvDelimiter}
                            onChange={(e) => setCsvDelimiter(e.target.value as CsvDelimiter)}
                            className="w-full px-3 py-2 rounded-lg bg-surface-700/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500/50"
                          >
                            <option value=",">{tr('tools.settings.pdfToCsv.delimiterComma', 'Comma (,)')}</option>
                            <option value=";">{tr('tools.settings.pdfToCsv.delimiterSemicolon', 'Semicolon (;)')}</option>
                            <option value={'\t'}>{tr('tools.settings.pdfToCsv.delimiterTab', 'Tab')}</option>
                            <option value="|">{tr('tools.settings.pdfToCsv.delimiterPipe', 'Pipe (|)')}</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor="pdf-to-csv-quote" className="block text-xs text-surface-400 mb-1">
                            {tr('tools.settings.pdfToCsv.quoteChar', 'Quote character')}
                          </label>
                          <select
                            id="pdf-to-csv-quote"
                            value={csvQuoteChar}
                            onChange={(e) => setCsvQuoteChar(e.target.value as CsvQuoteChar)}
                            className="w-full px-3 py-2 rounded-lg bg-surface-700/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500/50"
                          >
                            <option value={'"'}>{tr('tools.settings.pdfToCsv.quoteDouble', 'Double quote (")')}</option>
                            <option value="'">{tr('tools.settings.pdfToCsv.quoteSingle', "Single quote (')")}</option>
                          </select>
                        </div>
                      </div>
                      <label htmlFor="pdf-to-csv-separate-files" className="flex items-center gap-2 text-sm text-surface-200 cursor-pointer">
                        <input
                          id="pdf-to-csv-separate-files"
                          type="checkbox"
                          checked={csvSeparateFiles}
                          onChange={(e) => setCsvSeparateFiles(e.target.checked)}
                          className="w-4 h-4 rounded border-surface-600 bg-surface-700/50 accent-primary-500"
                        />
                        {tr('tools.settings.pdfToCsv.separateFiles', 'One CSV file per page (downloaded as a ZIP)')}
                      </label>
                      <p className="text-xs text-surface-500">
                        {tr('tools.settings.pdfToCsv.formulaGuard', 'Cells starting with = + - @ get a leading apostrophe so spreadsheets show them as text instead of running them as formulas.')}
                      </p>
                    </div>
                  )}

                  {tool.id === 'pdf-to-pptx' && (
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.settings.pdfToPptx.heading', 'Slide options')}</p>
                      <label htmlFor="pdf-to-pptx-slide-size" className="block text-xs text-surface-400 mb-1">
                        {tr('tools.settings.pdfToPptx.slideSize', 'Slide size')}
                      </label>
                      <select
                        id="pdf-to-pptx-slide-size"
                        value={pptxSlideSize}
                        onChange={(e) => setPptxSlideSize(e.target.value as PptxSlideSize)}
                        className="w-full px-3 py-2 rounded-lg bg-surface-700/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500/50"
                      >
                        <option value="page">{tr('tools.settings.pdfToPptx.sizePage', 'Match the PDF page (portrait stays portrait)')}</option>
                        <option value="16:9">{tr('tools.settings.pdfToPptx.size169', 'Widescreen 16:9 (page centred)')}</option>
                        <option value="4:3">{tr('tools.settings.pdfToPptx.size43', 'Standard 4:3 (page centred)')}</option>
                      </select>
                    </div>
                  )}
                </div>
              )}

              {/* Page range for split/extract/delete */}
              {(tool.id === 'split' || tool.id === 'extract-pages' || tool.id === 'delete-pages') && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-3">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">
                      {tool.id === 'split' 
                        ? tr('tools.split.heading', 'Pages to Split Into Separate Files') 
                        : tool.id === 'extract-pages' 
                          ? tr('tools.extract.heading', 'Pages to Extract') 
                          : tr('tools.delete.heading', 'Pages to Delete')}
                    </p>
                    {tool.id === 'split' && (
                      <p className="text-xs text-surface-400 mb-3">
                        {tr('tools.split.section.desc', 'Select which pages should be split into separate PDF files. Each range will create a new file.')}
                      </p>
                    )}
                    {(tool.id === 'extract-pages' || tool.id === 'delete-pages') && (
                      <p className="text-xs text-surface-400 mb-3">
                        {tool.id === 'extract-pages' 
                          ? tr('tools.extract.section.desc', 'Click on pages to select which ones to extract into a new PDF file.')
                          : tr('tools.delete.section.desc', 'Click on pages to select which ones to delete from the PDF.')}
                      </p>
                    )}
                    
                    {tool.id === 'split' && totalPages && (() => {
                      // "Every N pages" quick action: fills the range list below with consecutive chunks.
                      const perFile = Number.parseInt(splitEveryN, 10);
                      const perFileValid = Number.isInteger(perFile) && perFile >= 1 && perFile <= totalPages;
                      return (
                        <div className="mb-3 p-3 rounded-lg bg-surface-800/30 border border-surface-700/50">
                          <p className="text-xs font-medium text-surface-300 mb-2">
                            {tr('tools.settings.split.everyN.label', 'Split every N pages')}
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="number"
                              inputMode="numeric"
                              min={1}
                              max={totalPages}
                              value={splitEveryN}
                              onChange={(e) => setSplitEveryN(e.target.value)}
                              aria-label={tr('tools.settings.split.everyN.pagesPerFile', 'pages per file')}
                              className="w-20 px-3 py-2 rounded-lg bg-surface-900/70 border border-surface-600/50 text-surface-200 text-sm font-medium focus:border-primary-500/50 outline-none"
                            />
                            <span className="text-xs text-surface-400">{tr('tools.settings.split.everyN.pagesPerFile', 'pages per file')}</span>
                            <button
                              type="button"
                              onClick={() => handlePageRangeChange(everyNPagesRangeString(totalPages, perFile))}
                              disabled={!perFileValid || isProcessing}
                              className="btn btn-sm btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {tr('tools.settings.split.everyN.apply', 'Apply')}
                            </button>
                          </div>
                          {perFileValid && (
                            <p className="text-xs text-surface-500 mt-2">
                              {tr('tools.settings.split.everyN.result', 'Creates {files} files with up to {n} pages each. You can still adjust the ranges below.')
                                .replace('{files}', String(Math.ceil(totalPages / perFile)))
                                .replace('{n}', String(perFile))}
                            </p>
                          )}
                        </div>
                      );
                    })()}

                    {tool.id === 'split' ? (
                      <PageRangeSelector
                        key={files[0] ? `${files[0].name}-${files[0].size}-${files[0].lastModified}` : 'no-file'}
                        totalPages={totalPages}
                        value={pageRange}
                        onChange={handlePageRangeChange}
                        onWarningChange={setPageRangeWarning}
                      />
                    ) : (
                      <PageSelector
                        key={files[0] ? `${files[0].name}-${files[0].size}-${files[0].lastModified}` : 'no-file'}
                        totalPages={totalPages}
                        value={pageRange}
                        onChange={handlePageRangeChange}
                      />
                    )}
                    
                    {pageRangeWarning && (
                      <div className="mt-2 p-2 rounded-lg bg-warning-500/10 border border-warning-500/20">
                        <p className="text-xs text-warning-300">{pageRangeWarning}</p>
                      </div>
                    )}
                    {totalPages && !pageRangeWarning && pageRange.trim() && (
                      <p className="text-xs text-success-400 mt-2">
                        {tr('tools.pages.ok', `✓ PDF has ${totalPages} page${totalPages !== 1 ? 's' : ''}. Your selection looks good!`)}
                      </p>
                    )}
                  </div>
                  
                  {tool.id === 'split' && (
                    <div className="p-3 rounded-lg bg-primary-500/10 border border-primary-500/20">
                      <p className="text-xs font-semibold text-primary-300 mb-2">📋 {tr('tools.view.howItWorks', 'How it works:')}</p>
                      <ul className="text-xs text-surface-400 space-y-1.5 list-disc list-inside">
                        <li>{tr('tools.split.tips.1', 'Each range you add creates a separate PDF file')}</li>
                        <li>{tr('tools.split.tips.2', 'Use "From page" and "To page" to select a range (e.g., pages 1-5)')}</li>
                        <li>{tr('tools.split.tips.3', 'If "From" and "To" are the same, it creates a file with a single page')}</li>
                        <li>{tr('tools.split.tips.4', 'You can add multiple ranges to split the PDF into multiple files')}</li>
                      </ul>
                    </div>
                  )}
                  
                  {tool.id === 'split' && (
                    <p className="text-xs text-surface-500">
                      {tr('tools.split.note', 'ℹ️ Pages you do not include in any range are left out of the output files. A single range covering the whole document is not a split - add two or more ranges.')}
                    </p>
                  )}
                  {(tool.id === 'extract-pages' || tool.id === 'delete-pages') && (
                    <p className="text-xs text-surface-500">
                      {tool.id === 'delete-pages' 
                        ? tr('tools.delete.note', '⚠️ Note: You cannot delete all pages - at least one page must remain.')
                        : tr('tools.extract.note', 'Select one or more pages to extract into a new PDF file.')}
                    </p>
                  )}
                </div>
              )}

              {/* Signature settings for sign */}
              {tool.id === 'sign' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.sign.signatureType', 'Signature Type')}</p>
                    <div className="flex gap-2">
                      {(['draw', 'type', 'image'] as const).map((type) => (
                        <button
                          key={type}
                          type="button"
                          onClick={() => {
                            setSignatureType(type);
                            setSignatureData('');
                            setTypedSignature('');
                            if (type !== 'type') {
                              setSignatureFontSize(24);
                            }
                          }}
                          className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                            signatureType === type 
                              ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' 
                              : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                          }`}
                        >
                          {type === 'draw'
                            ? tr('tools.sign.draw', 'Draw')
                            : type === 'type'
                              ? tr('tools.sign.type', 'Type')
                              : tr('tools.sign.uploadImage', 'Upload Image')}
                        </button>
                      ))}
                    </div>
                  </div>

                  {signatureType === 'draw' && (
                    <div className="space-y-3">
                      <button
                        type="button"
                        onClick={() => setIsSignaturePadOpen(true)}
                        className="w-full px-4 py-3 rounded-lg bg-primary-500/10 border border-primary-500/30 text-primary-300 hover:bg-primary-500/20 transition-all text-sm font-medium"
                      >
                        {signatureData ? tr('tools.sign.editSignature', 'Edit Signature') : tr('tools.sign.drawSignature', 'Draw Signature')}
                      </button>
                      {signatureData && (
                        <div className="relative">
                          <img 
                            src={signatureData} 
                            alt="Signature" 
                            className="w-full h-32 object-contain bg-white rounded-lg border border-surface-600/50"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setSignatureData('');
                              setIsSignaturePadOpen(false);
                            }}
                            className="absolute top-2 right-2 p-1 rounded-full bg-error-500/20 hover:bg-error-500/30 text-error-400 transition-colors"
                          >
                            <X size={16} />
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {signatureType === 'type' && (
                    <div className="space-y-3">
                      <div>
                        <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.sign.enterName', 'Enter Your Name')}</p>
                        <input
                          type="text"
                          value={typedSignature}
                          onChange={(e) => setTypedSignature(e.target.value)}
                          placeholder={tr('tools.sign.namePlaceholder', 'John Doe')}
                          className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                        />
                      </div>
                      <div>
                        <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.sign.fontSize', 'Font Size')}</p>
                        <input
                          type="number"
                          value={signatureFontSizeDraft ?? signatureFontSize}
                          onChange={(e) => {
                            // Clamping every keystroke made "12" end up as 72; keep the raw text and clamp on blur.
                            setSignatureFontSizeDraft(e.target.value);
                            const v = parseInt(e.target.value, 10);
                            if (v >= 8 && v <= 72) setSignatureFontSize(v);
                          }}
                          onBlur={() => {
                            const v = parseInt(signatureFontSizeDraft ?? '', 10);
                            if (Number.isFinite(v)) setSignatureFontSize(Math.max(8, Math.min(72, v)));
                            setSignatureFontSizeDraft(null);
                          }}
                          min="8"
                          max="72"
                          className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                        />
                      </div>
                      {typedSignature && (
                        <div className="w-full h-32 px-4 bg-white rounded-lg border border-surface-600/50 flex items-center justify-center overflow-hidden">
                          <p className="text-black text-center whitespace-nowrap" style={{
                            fontFamily: 'Helvetica, Arial, sans-serif',
                            fontSize: `${signatureFontSize}px`
                          }}>
                            {typedSignature}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {signatureType === 'image' && (
                    <div className="space-y-3">
                      <label className="block">
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/jpg"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) {
                              // Re-encoded through a canvas so EXIF-rotated phone photos are embedded upright.
                              signatureImageToDataUrl(file).then((dataUrl) => setSignatureData(dataUrl)).catch(() => {
                                setError(tr('tools.sign.errors.imageUnreadable', 'This image could not be read. Please upload a PNG or JPEG file.'));
                              });
                            }
                          }}
                          className="hidden"
                        />
                        <div className="w-full px-4 py-3 rounded-lg bg-primary-500/10 border border-primary-500/30 text-primary-300 hover:bg-primary-500/20 transition-all text-sm font-medium text-center cursor-pointer">
                          {signatureData ? tr('tools.sign.changeImage', 'Change Image') : tr('tools.sign.uploadSignatureImage', 'Upload Signature Image')}
                        </div>
                      </label>
                      {signatureData && (
                        <div className="relative">
                          <img 
                            src={signatureData} 
                            alt="Signature" 
                            className="w-full h-32 object-contain bg-white rounded-lg border border-surface-600/50"
                          />
                          <button
                            type="button"
                            onClick={() => setSignatureData('')}
                            className="absolute top-2 right-2 p-1 rounded-full bg-error-500/20 hover:bg-error-500/30 text-error-400 transition-colors"
                          >
                            <X size={16} />
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Position selector */}
                  {files.length > 0 && (signatureData || (signatureType === 'type' && typedSignature.trim())) && (
                    <div className="space-y-3">
                      <div>
                        <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.sign.signaturePosition', 'Signature Position')}</p>
                        <button
                          type="button"
                          onClick={() => setIsPositionSelectorOpen(true)}
                          className="w-full px-4 py-3 rounded-lg bg-primary-500/10 border border-primary-500/30 text-primary-300 hover:bg-primary-500/20 transition-all text-sm font-medium flex items-center justify-center gap-2"
                        >
                          <FileText size={18} />
                          {signaturePage && (signatureX !== 0.5 || signatureY !== 0.5)
                            ? `${tr('tools.sign.page', 'Page')} ${signaturePage} - ${tr('tools.sign.position', 'Position')} (${signatureX.toFixed(2)}, ${signatureY.toFixed(2)})`
                            : tr('tools.sign.selectPosition', 'Select Position on PDF')}
                        </button>
                        {signaturePage && totalPages && (
                          <p className="text-xs text-surface-500 mt-1">
                            {tr('tools.sign.current', 'Current')}: {tr('tools.sign.page', 'Page')} {signaturePage} {tr('tools.sign.of', 'of')} {totalPages} {tr('tools.sign.at', 'at')} ({signatureX.toFixed(2)}, {signatureY.toFixed(2)})
                          </p>
                        )}
                        <p className="text-xs text-surface-400 mt-1">
                          {tr('tools.sign.positionHint', 'Click to open PDF preview and select where to place your signature')}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Watermark options */}
              {tool.id === 'add-watermark' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <p className="text-sm font-medium text-surface-200">{tr('tools.watermark.header', 'Watermarks')}</p>
                      {watermarks.length > 0 && (
                        <button
                          onClick={() => {
                            if (confirm(tr('tools.settings.add-watermark.clearConfirm', "Clear all watermarks? They will also be removed from this browser's saved settings."))) {
                              setWatermarks([]);
                              if (typeof window !== 'undefined') {
                                localStorage.removeItem('pdfeditor_watermarks');
                              }
                            }
                          }}
                          className="px-2 py-1 rounded-lg bg-surface-700/50 hover:bg-surface-700 text-surface-400 hover:text-surface-200 text-xs transition-colors"
                          title={tr('tools.settings.add-watermark.clearAllTitle', 'Clear all watermarks')}
                        >
                          {tr('tools.settings.add-watermark.clearAll', 'Clear All')}
                        </button>
                      )}
                    </div>
                    <button
                      onClick={() => {
                        const newWatermark: WatermarkConfig = {
                          id: `watermark-${Date.now()}`,
                          type: 'text',
                          text: 'WATERMARK',
                          position: 'diagonal',
                          opacity: 30,
                          rotation: -45,
                          fontSize: 48,
                          color: { r: 0.7, g: 0.7, b: 0.7 },
                          scale: 0.5,
                        };
                        setWatermarks([...watermarks, newWatermark]);
                        setEditingWatermarkId(newWatermark.id);
                        // Automatically open preview after adding watermark
                        if (files.length > 0) {
                          setTimeout(() => setIsWatermarkPreviewOpen(true), 100);
                        }
                      }}
                      className="px-6 py-3 rounded-lg bg-primary-500/20 hover:bg-primary-500/30 border-2 border-primary-500/40 text-primary-300 text-sm font-semibold transition-all flex items-center gap-2 shadow-lg shadow-primary-500/20 hover:shadow-xl hover:shadow-primary-500/30 hover:scale-105"
                      data-testid="watermark-add-button"
                    >
                      <Plus size={18} />
                      {tr('tools.settings.add-watermark.addButton', 'Add Watermark')}
                    </button>
                  </div>

                  {watermarks.length === 0 ? (
                    <p className="text-xs text-surface-500 text-center py-4">
                      {tr('tools.settings.add-watermark.empty', 'No watermarks added. Click "Add Watermark" to create one.')}
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {watermarks.map((watermark, index) => {
                        const isEditing = editingWatermarkId === watermark.id;
                        return (
                          <div
                            key={watermark.id}
                            className={`p-3 rounded-lg border transition-all ${
                              isEditing
                                ? 'bg-surface-700/50 border-primary-500/50'
                                : 'bg-surface-900/30 border-surface-600/30'
                            }`}
                          >
                            <div className="flex items-start justify-between mb-2">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-medium text-surface-400">
                                  {tr('tools.settings.add-watermark.item', 'Watermark {n}').replace('{n}', String(index + 1))}
                                </span>
                                <span className="text-xs px-2 py-0.5 rounded bg-surface-700/50 text-surface-400">
                                  {watermark.type === 'text' ? tr('tools.settings.add-watermark.typeText', 'Text') : tr('tools.settings.add-watermark.typeImage', 'Image')}
                                </span>
                              </div>
                              <div className="flex items-center gap-1">
                                <button
                                  onClick={() => setIsWatermarkPreviewOpen(true)}
                                  className="p-1.5 rounded hover:bg-surface-700 text-surface-400 hover:text-surface-200 transition-colors"
                                  title={tr('tools.settings.add-watermark.previewTitle', 'Preview')}
                                >
                                  <FileText size={14} />
                                </button>
                                <button
                                  onClick={() => {
                                    if (isEditing) {
                                      setEditingWatermarkId(null);
                                    } else {
                                      setEditingWatermarkId(watermark.id);
                                    }
                                  }}
                                  className="p-1.5 rounded hover:bg-surface-700 text-surface-400 hover:text-surface-200 transition-colors"
                                  title={isEditing ? tr('tools.settings.add-watermark.doneTitle', 'Done') : tr('tools.settings.add-watermark.editTitle', 'Edit')}
                                >
                                  {isEditing ? <CheckCircle size={14} /> : <PenSquare size={14} />}
                                </button>
                                <button
                                  onClick={() => {
                                    setWatermarks(watermarks.filter(w => w.id !== watermark.id));
                                    if (editingWatermarkId === watermark.id) {
                                      setEditingWatermarkId(null);
                                    }
                                  }}
                                  className="p-1.5 rounded hover:bg-surface-700 text-surface-400 hover:text-surface-200 transition-colors"
                                  title={tr('tools.settings.add-watermark.deleteTitle', 'Delete')}
                                >
                                  <X size={14} />
                                </button>
                              </div>
                            </div>

                            {isEditing && (
                              <div className="space-y-3 mt-3 pt-3 border-t border-surface-700/50">
                                {/* Type selector */}
                                <div>
                                  <p className="text-xs font-medium text-surface-300 mb-2">{tr('tools.watermark.type', 'Type')}</p>
                                  <div className="flex gap-2">
                                    <button
                                      onClick={() => {
                                        setWatermarks(watermarks.map(w =>
                                          w.id === watermark.id ? { ...w, type: 'text' as const } : w
                                        ));
                                      }}
                                      className={`flex-1 px-3 py-2 rounded-lg text-xs font-medium transition-all ${
                                        watermark.type === 'text'
                                          ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                                          : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                                      }`}
                                    >
                                      {tr('tools.settings.add-watermark.typeText', 'Text')}
                                    </button>
                                    <button
                                      onClick={() => {
                                        setWatermarks(watermarks.map(w =>
                                          w.id === watermark.id ? { ...w, type: 'image' as const } : w
                                        ));
                                      }}
                                      className={`flex-1 px-3 py-2 rounded-lg text-xs font-medium transition-all ${
                                        watermark.type === 'image'
                                          ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                                          : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                                      }`}
                                    >
                                      {tr('tools.settings.add-watermark.typeImage', 'Image')}
                                    </button>
                                  </div>
                                </div>

                                {/* Text watermark options */}
                                {watermark.type === 'text' && (
                                  <>
                                    <div>
                                      <p className="text-xs font-medium text-surface-300 mb-2">{tr('tools.watermark.textLabel', 'Text')}</p>
                                      <input
                                        type="text"
                                        value={watermark.text || ''}
                                        onChange={(e) => {
                                          setWatermarks(watermarks.map(w =>
                                            w.id === watermark.id ? { ...w, text: e.target.value } : w
                                          ));
                                        }}
                                        placeholder={tr('tools.settings.add-watermark.textPlaceholder', 'e.g. CONFIDENTIAL, DRAFT')}
                                        data-testid="watermark-text-input"
                                        className="w-full px-3 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                                      />
                                    </div>
                                    <div>
                                      <p className="text-xs font-medium text-surface-300 mb-2">
                                        {tr('tools.settings.add-watermark.fontSize', 'Font Size: {n}px').replace('{n}', String(watermark.fontSize || 48))}
                                      </p>
                                      <input
                                        type="range"
                                        min="12"
                                        max="120"
                                        value={watermark.fontSize || 48}
                                        onChange={(e) => {
                                          setWatermarks(watermarks.map(w =>
                                            w.id === watermark.id ? { ...w, fontSize: parseInt(e.target.value) } : w
                                          ));
                                        }}
                                        className="w-full"
                                      />
                                    </div>
                                  </>
                                )}

                                {/* Image watermark options */}
                                {watermark.type === 'image' && (
                                  <div>
                                    <p className="text-xs font-medium text-surface-300 mb-2">{tr('tools.watermark.imageLabel', 'Image')}</p>
                                    <input
                                      type="file"
                                      accept="image/png,image/jpeg,image/jpg"
                                      onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        if (file) {
                                          const reader = new FileReader();
                                          reader.onload = (event) => {
                                            const dataUrl = event.target?.result as string;
                                            setWatermarks(watermarks.map(w =>
                                              w.id === watermark.id
                                                ? { ...w, imageFile: file, imageDataUrl: dataUrl }
                                                : w
                                            ));
                                          };
                                          reader.readAsDataURL(file);
                                        }
                                      }}
                                      className="w-full px-3 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                                    />
                                    {watermark.imageDataUrl && (
                                      <img
                                        src={watermark.imageDataUrl}
                                        alt="Watermark preview"
                                        className="mt-2 max-w-full max-h-32 object-contain rounded"
                                      />
                                    )}
                                    <div className="mt-2">
                                      <p className="text-xs font-medium text-surface-300 mb-2">
                                        {tr('tools.settings.add-watermark.scale', 'Scale: {n}%').replace('{n}', String(Math.round((watermark.scale || 0.5) * 100)))}
                                      </p>
                                      <input
                                        type="range"
                                        min="10"
                                        max="100"
                                        value={(watermark.scale || 0.5) * 100}
                                        onChange={(e) => {
                                          setWatermarks(watermarks.map(w =>
                                            w.id === watermark.id
                                              ? { ...w, scale: parseInt(e.target.value) / 100 }
                                              : w
                                          ));
                                        }}
                                        className="w-full"
                                      />
                                    </div>
                                  </div>
                                )}

                                {/* Position selector */}
                                <div>
                                  <p className="text-xs font-medium text-surface-300 mb-2">{tr('tools.watermark.position', 'Position')}</p>
                                  <div className="grid grid-cols-3 gap-2">
                                    {['center', 'top-left', 'top-right', 'bottom-left', 'bottom-right', 'diagonal'].map((pos) => (
                                      <button
                                        key={pos}
                                      onClick={() => {
                                        setWatermarks(watermarks.map(w =>
                                          w.id === watermark.id
                                            ? { ...w, position: pos as WatermarkConfig['position'] }
                                            : w
                                        ));
                                      }}
                                        className={`px-2 py-1.5 rounded-lg text-xs font-medium transition-all ${
                                          watermark.position === pos
                                            ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                                            : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                                        }`}
                                      >
                                        {tr(`tools.settings.add-watermark.position.${pos}`, pos.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' '))}
                                      </button>
                                    ))}
                                  </div>
                                </div>

                                {/* Opacity and Rotation */}
                                <div className="grid grid-cols-2 gap-3">
                                  <div>
                                    <p className="text-xs font-medium text-surface-300 mb-2">
                                      {tr('tools.settings.add-watermark.opacity', 'Opacity: {n}%').replace('{n}', String(watermark.opacity))}
                                    </p>
                                    <input
                                      type="range"
                                      min="10"
                                      max="100"
                                      value={watermark.opacity}
                                      onChange={(e) => {
                                        setWatermarks(watermarks.map(w =>
                                          w.id === watermark.id ? { ...w, opacity: parseInt(e.target.value) } : w
                                        ));
                                      }}
                                      className="w-full"
                                    />
                                  </div>
                                  <div>
                                    <p className="text-xs font-medium text-surface-300 mb-2">
                                      {tr('tools.settings.add-watermark.angle', 'Angle: {n}°').replace('{n}', String(watermark.rotation))}
                                    </p>
                                    <input
                                      type="range"
                                      min="-90"
                                      max="90"
                                      value={watermark.rotation}
                                      onChange={(e) => {
                                        setWatermarks(watermarks.map(w =>
                                          w.id === watermark.id ? { ...w, rotation: parseInt(e.target.value) } : w
                                        ));
                                      }}
                                      className="w-full"
                                    />
                                  </div>
                                </div>
                              </div>
                            )}

                            {!isEditing && (
                              <div className="text-xs text-surface-500 mt-2">
                                {watermark.type === 'text' && watermark.text && (
                                  <span>{tr('tools.settings.add-watermark.summaryText', 'Text: "{text}"').replace('{text}', watermark.text)}</span>
                                )}
                                {watermark.type === 'image' && watermark.imageFile && (
                                  <span>{tr('tools.settings.add-watermark.summaryImage', 'Image: {name}').replace('{name}', watermark.imageFile.name)}</span>
                                )}
                                <span className="mx-2">•</span>
                                <span>{tr('tools.settings.add-watermark.summaryPosition', 'Position: {position}').replace('{position}', tr(`tools.settings.add-watermark.position.${watermark.position}`, watermark.position))}</span>
                                <span className="mx-2">•</span>
                                <span>{tr('tools.settings.add-watermark.summaryOpacity', 'Opacity: {n}%').replace('{n}', String(watermark.opacity))}</span>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {watermarks.length > 0 && (
                    <button
                      onClick={() => setIsWatermarkPreviewOpen(true)}
                      className="w-full mt-4 px-4 py-2.5 rounded-lg bg-primary-500/20 hover:bg-primary-500/30 border border-primary-500/40 text-primary-300 text-sm font-medium transition-colors flex items-center justify-center gap-2"
                    >
                      <FileText size={16} />
                      {tr('tools.settings.add-watermark.previewButton', 'Preview Watermarks')}
                    </button>
                  )}
                </div>
              )}

              {/* Page numbers options */}
              {tool.id === 'page-numbers' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4 relative z-10">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.pageNumbers.position', 'Position')}</p>
                    <div className="grid grid-cols-3 gap-2 relative z-10">
                      {[
                        { label: tr('tools.settings.page-numbers.position.top-left', 'Top Left'), value: 'top-left' as const },
                        { label: tr('tools.settings.page-numbers.position.top-center', 'Top Center'), value: 'top-center' as const },
                        { label: tr('tools.settings.page-numbers.position.top-right', 'Top Right'), value: 'top-right' as const },
                        { label: tr('tools.settings.page-numbers.position.bottom-left', 'Bottom Left'), value: 'bottom-left' as const },
                        { label: tr('tools.settings.page-numbers.position.bottom-center', 'Bottom Center'), value: 'bottom-center' as const },
                        { label: tr('tools.settings.page-numbers.position.bottom-right', 'Bottom Right'), value: 'bottom-right' as const }
                      ].map((pos) => (
                        <button
                          key={pos.value}
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setPageNumberPosition(pos.value);
                          }}
                          className={`px-3 py-2 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                            pageNumberPosition === pos.value
                              ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                              : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                          }`}
                        >
                          {pos.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.pageNumbers.startFrom', 'Start from')}</p>
                      <input
                        type="number"
                        data-testid="page-numbers-start"
                        value={pageNumberStartDraft}
                        onChange={(e) => {
                          // Keep the raw text so the field can be cleared and retyped; commit valid values live.
                          setPageNumberStartDraft(e.target.value);
                          const val = parseInt(e.target.value, 10);
                          if (!isNaN(val) && val >= 1) setPageNumberStart(val);
                        }}
                        onBlur={(e) => {
                          const val = parseInt(e.target.value, 10);
                          if (isNaN(val) || val < 1) {
                            setPageNumberStart(1);
                            setPageNumberStartDraft('1');
                          } else {
                            setPageNumberStartDraft(String(val));
                          }
                        }}
                        min={1}
                        className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                      />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.settings.page-numbers.format', 'Format')}</p>
                      <select
                        data-testid="page-numbers-format"
                        value={pageNumberFormat}
                        onChange={(e) => setPageNumberFormat(e.target.value as PageNumberFormatKey)}
                        className="w-full px-3 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                      >
                        <option value="number">{tr('tools.settings.page-numbers.format.number', '1')}</option>
                        <option value="pageNumber">{tr('tools.settings.page-numbers.format.pageNumber', 'Page 1')}</option>
                        <option value="numberOfTotal">{tr('tools.settings.page-numbers.format.numberOfTotal', '1 / N')}</option>
                        <option value="pageNumberOfTotal">{tr('tools.settings.page-numbers.format.pageNumberOfTotal', 'Page 1 of N')}</option>
                      </select>
                    </div>
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.settings.page-numbers.fontSize', 'Font size')}</p>
                      <input
                        type="number"
                        data-testid="page-numbers-font-size"
                        value={pageNumberFontSize}
                        onChange={(e) => setPageNumberFontSize(e.target.value)}
                        onBlur={(e) => {
                          const val = parseInt(e.target.value, 10);
                          setPageNumberFontSize(String(isNaN(val) ? PAGE_NUMBER_FONT_SIZE.default : Math.min(PAGE_NUMBER_FONT_SIZE.max, Math.max(PAGE_NUMBER_FONT_SIZE.min, val))));
                        }}
                        min={PAGE_NUMBER_FONT_SIZE.min}
                        max={PAGE_NUMBER_FONT_SIZE.max}
                        className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                      />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.settings.page-numbers.margin', 'Margin (pt)')}</p>
                      <input
                        type="number"
                        data-testid="page-numbers-margin"
                        value={pageNumberMargin}
                        onChange={(e) => setPageNumberMargin(e.target.value)}
                        onBlur={(e) => {
                          const val = parseInt(e.target.value, 10);
                          setPageNumberMargin(String(isNaN(val) ? PAGE_NUMBER_MARGIN.default : Math.min(PAGE_NUMBER_MARGIN.max, Math.max(PAGE_NUMBER_MARGIN.min, val))));
                        }}
                        min={PAGE_NUMBER_MARGIN.min}
                        max={PAGE_NUMBER_MARGIN.max}
                        className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                      />
                    </div>
                    <div className="col-span-2">
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.settings.page-numbers.skipFirst', 'Skip first pages')}</p>
                      <input
                        type="number"
                        data-testid="page-numbers-skip-first"
                        value={pageNumberSkipFirst}
                        onChange={(e) => setPageNumberSkipFirst(e.target.value)}
                        onBlur={(e) => {
                          const val = parseInt(e.target.value, 10);
                          setPageNumberSkipFirst(String(isNaN(val) || val < 0 ? 0 : val));
                        }}
                        min={0}
                        className="w-24 px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                      />
                      <p className="text-xs text-surface-500 mt-1">{tr('tools.settings.page-numbers.skipFirstHint', 'Pages left without a number, e.g. 1 for a cover sheet')}</p>
                    </div>
                  </div>
                </div>
              )}

              {/* Stamp options */}
              {tool.id === 'stamp' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.stamp.type', 'Stamp type')}</p>
                  <div className="flex flex-wrap gap-2">
                    {['APPROVED', 'DRAFT', 'CONFIDENTIAL', 'FINAL', 'COPY', 'VOID', 'RECEIVED', 'Custom...'].map((s) => (
                      <button
                        key={s}
                        className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${s === 'APPROVED' ? 'bg-success-500/20 border border-success-500/40 text-success-300' : s === 'Custom...' ? 'bg-primary-500/10 border border-primary-500/30 text-primary-400' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Resize / page size */}
              {tool.id === 'resize' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.resize.targetSize', 'Target page size')}</p>
                    <div className="flex flex-wrap gap-2">
                      {(['A4', 'A3', 'A5', 'Letter', 'Legal', 'Tabloid', 'custom'] as ResizePreset[]).map((size) => (
                        <button
                          key={size}
                          type="button"
                          onClick={() => setResizePreset(size)}
                          aria-pressed={resizePreset === size}
                          className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${resizePreset === size ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}
                        >
                          {size === 'custom' ? tr('tools.settings.resize.custom', 'Custom') : size}
                        </button>
                      ))}
                    </div>
                  </div>
                  {resizePreset === 'custom' && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <p className="text-xs text-surface-400 mb-1">{tr('tools.settings.resize.width', 'Width')} ({resizeUnit})</p>
                        <input
                          type="number"
                          min={0}
                          step="any"
                          value={resizeCustomWidth}
                          onChange={(e) => setResizeCustomWidth(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                        />
                      </div>
                      <div>
                        <p className="text-xs text-surface-400 mb-1">{tr('tools.settings.resize.height', 'Height')} ({resizeUnit})</p>
                        <input
                          type="number"
                          min={0}
                          step="any"
                          value={resizeCustomHeight}
                          onChange={(e) => setResizeCustomHeight(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                        />
                      </div>
                      <div className="col-span-2 flex items-center gap-2">
                        <span className="text-xs text-surface-400">{tr('tools.settings.resize.unit', 'Unit')}</span>
                        {(['mm', 'pt'] as LengthUnit[]).map((u) => (
                          <button
                            key={u}
                            type="button"
                            onClick={() => switchResizeUnit(u)}
                            aria-pressed={resizeUnit === u}
                            className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${resizeUnit === u ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}
                          >
                            {u}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div>
                    <p className="text-xs text-surface-400 mb-2">{tr('tools.settings.resize.orientation', 'Orientation')}</p>
                    <div className="flex flex-wrap gap-2">
                      {([
                        { value: 'auto', label: tr('tools.settings.resize.orientationAuto', 'Match source') },
                        { value: 'portrait', label: tr('tools.settings.resize.orientationPortrait', 'Portrait') },
                        { value: 'landscape', label: tr('tools.settings.resize.orientationLandscape', 'Landscape') },
                      ] as Array<{ value: ResizeOrientation; label: string }>).map((o) => (
                        <button
                          key={o.value}
                          type="button"
                          onClick={() => setResizeOrientation(o.value)}
                          aria-pressed={resizeOrientation === o.value}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${resizeOrientation === o.value ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}
                        >
                          {o.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="text-xs text-surface-500">{tr('tools.settings.resize.hint', 'Content is scaled proportionally and centred on the new page size; links and form fields move with it.')}</p>
                </div>
              )}

              {/* Metadata fields */}
              {tool.id === 'metadata' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-3">
                  {['Title', 'Author', 'Subject', 'Keywords', 'Creator'].map((field) => (
                    <div key={field}>
                      <p className="text-sm font-medium text-surface-200 mb-1">{field}</p>
                      <input
                        type="text"
                        placeholder={`Enter ${field.toLowerCase()}...`}
                        className="w-full px-4 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                      />
                    </div>
                  ))}
                </div>
              )}

              {/* Flatten options */}
              {tool.id === 'flatten' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-3">
                  <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.flatten.what', 'What to flatten')}</p>
                  <div>
                    <label className="flex items-center gap-3 cursor-pointer group">
                      <input type="checkbox" checked={flattenFormsOpt} onChange={(e) => setFlattenFormsOpt(e.target.checked)} className="w-4 h-4 rounded border-surface-600 bg-surface-800 text-primary-500 focus:ring-primary-500/25" />
                      <span className="text-sm text-surface-300 group-hover:text-surface-100 transition-colors">{tr('tools.settings.flatten.formFields', 'Form Fields')}</span>
                    </label>
                    <p className="text-xs text-surface-500 ml-7 mt-1">{tr('tools.settings.flatten.formFieldsHint', 'Field values are painted onto the page and the fields are removed')}</p>
                  </div>
                  <div>
                    <label className="flex items-center gap-3 cursor-pointer group">
                      <input type="checkbox" checked={flattenAnnotationsOpt} onChange={(e) => setFlattenAnnotationsOpt(e.target.checked)} className="w-4 h-4 rounded border-surface-600 bg-surface-800 text-primary-500 focus:ring-primary-500/25" />
                      <span className="text-sm text-surface-300 group-hover:text-surface-100 transition-colors">{tr('tools.settings.flatten.annotations', 'Annotations')}</span>
                    </label>
                    <p className="text-xs text-surface-500 ml-7 mt-1">{tr('tools.settings.flatten.annotationsHint', 'Comments, highlights and stamps become part of the page; hyperlinks stay clickable')}</p>
                  </div>
                </div>
              )}


              {/* Insert blank page - position */}
              {tool.id === 'insert-blank' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.view.insert-blank.position', 'Insert Position')}</p>
                    <div className="flex gap-2">
                      {[
                        { label: tr('tools.view.insert-blank.beginning','Beginning'), value: 'beginning' as const },
                        { label: tr('tools.view.insert-blank.end','End'), value: 'end' as const },
                        { label: tr('tools.view.insert-blank.after','After Page...'), value: 'after' as const }
                      ].map((pos) => (
                        <button
                          key={pos.value}
                          onClick={() => setInsertPosition(pos.value)}
                          className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                            insertPosition === pos.value
                              ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                              : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                          }`}
                        >
                          {pos.label}
                        </button>
                      ))}
                    </div>
                    {insertPosition === 'after' && totalPages && (
                      <div className="mt-3">
                        <p className="text-xs text-surface-400 mb-1.5">{tr('tools.view.insert-blank.afterWhich', 'After which page?')}</p>
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            value={afterPageNumberText}
                            onChange={(e) => {
                              // Keep whatever is typed (incl. an empty field); only a value past the
                              // last page is clamped immediately. Validation happens on blur.
                              const val = parseInt(e.target.value, 10);
                              if (!isNaN(val) && totalPages !== null && val > totalPages) {
                                setAfterPageNumberText(String(totalPages));
                                setAfterPageNumber(totalPages);
                                return;
                              }
                              setAfterPageNumberText(e.target.value);
                              if (!isNaN(val) && val >= 1) setAfterPageNumber(val);
                            }}
                            onBlur={() => {
                              const val = parseInt(afterPageNumberText, 10);
                              const valid = isNaN(val) || val < 1 ? 1 : totalPages !== null && val > totalPages ? totalPages : val;
                              setAfterPageNumber(valid);
                              setAfterPageNumberText(String(valid));
                            }}
                            min={1}
                            max={totalPages ?? 1}
                            className="w-24 px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                          />
                          <span className="text-xs text-surface-500">{tr('tools.insertBlank.of', 'of')} {totalPages}</span>
                        </div>
                        <p className="text-xs text-surface-500 mt-1.5">
                          {tr('tools.insertBlank.afterPageHint', 'Blank pages will be inserted after page')} {afterPageNumber}
                        </p>
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-sm font-medium text-surface-200">{tr('tools.insertBlank.countTitle', 'Number of Blank Pages')}</p>
                      <span className="text-xs text-surface-500">
                        {numberOfBlankPages} {numberOfBlankPages === 1 ? tr('pageselector.page', 'page') : tr('pageselector.pages', 'pages')}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        type="number"
                        value={numberOfBlankPagesText}
                        onChange={(e) => {
                          // Keep whatever is typed (incl. an empty field); only a value above the
                          // maximum is clamped immediately. Validation happens on blur.
                          const val = parseInt(e.target.value, 10);
                          if (!isNaN(val) && val > 100) {
                            setNumberOfBlankPagesText('100');
                            setNumberOfBlankPages(100);
                            return;
                          }
                          setNumberOfBlankPagesText(e.target.value);
                          if (!isNaN(val) && val >= 1) setNumberOfBlankPages(val);
                        }}
                        onBlur={() => {
                          const val = parseInt(numberOfBlankPagesText, 10);
                          const valid = isNaN(val) || val < 1 ? 1 : Math.min(100, val);
                          setNumberOfBlankPages(valid);
                          setNumberOfBlankPagesText(String(valid));
                        }}
                        min={1}
                        max={100}
                        className="w-24 px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                      />
                      <div className="flex gap-1">
                        <button
                          onClick={() => setNumberOfBlankPages(Math.max(1, numberOfBlankPages - 1))}
                          className="px-3 py-1.5 rounded-lg bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50 disabled:opacity-50 disabled:cursor-not-allowed transition-all text-sm font-medium"
                          disabled={numberOfBlankPages <= 1}
                        >
                          −
                        </button>
                        <button
                          onClick={() => setNumberOfBlankPages(Math.min(100, numberOfBlankPages + 1))}
                          className="px-3 py-1.5 rounded-lg bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50 disabled:opacity-50 disabled:cursor-not-allowed transition-all text-sm font-medium"
                          disabled={numberOfBlankPages >= 100}
                        >
                          +
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-surface-500 mt-2">
                      {insertPosition === 'beginning' && tr('tools.view.insert-blank.summary.beginning', `Will add ${numberOfBlankPages} blank ${numberOfBlankPages === 1 ? 'page' : 'pages'} at the beginning of your PDF`)}
                      {insertPosition === 'end' && tr('tools.view.insert-blank.summary.end', `Will add ${numberOfBlankPages} blank ${numberOfBlankPages === 1 ? 'page' : 'pages'} at the end of your PDF`)}
                      {insertPosition === 'after' && totalPages && tr('tools.view.insert-blank.summary.after', `Will add ${numberOfBlankPages} blank ${numberOfBlankPages === 1 ? 'page' : 'pages'} after page ${afterPageNumber}`)}
                    </p>
                  </div>
                </div>
              )}

              {/* Duplicate pages */}
              {tool.id === 'duplicate-pages' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-sm font-medium text-surface-200">{tr('tools.duplicate.selectTitle', 'Select Pages to Duplicate')}</p>
                      {totalPages && (
                        <span className="text-xs text-surface-500">
                          {tr('tools.duplicate.total', 'Total')}: {totalPages} {tr('pageselector.pages', 'pages')}
                        </span>
                      )}
                    </div>
                    {totalPages ? (
                      <PageSelector
                        totalPages={totalPages}
                        value={duplicatePageRange}
                        onChange={setDuplicatePageRange}
                      />
                    ) : (
                      <p className="text-xs text-surface-400">{tr('pageselector.uploadToSelect', 'Upload a PDF file to select pages')}</p>
                    )}
                    <p className="text-xs text-surface-500 mt-3">
                      {tr('tools.duplicate.hint', 'Each selected page will be duplicated right after its original in the PDF.')}
                    </p>
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-sm font-medium text-surface-200">{tr('tools.duplicate.numCopies', 'Number of Copies')}</p>
                      <span className="text-xs text-surface-500">
                        {numberOfCopies}{' '}
                        {numberOfCopies === 1
                          ? tr('tools.duplicate.copy', 'copy')
                          : tr('tools.duplicate.copies', 'copies')}{' '}
                        {tr('tools.duplicate.perPage', 'per page')}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        type="number"
                        value={numberOfCopiesText}
                        onChange={(e) => {
                          // Keep whatever is typed (incl. an empty field); only a value above the
                          // maximum is clamped immediately. Validation happens on blur.
                          const val = parseInt(e.target.value, 10);
                          if (!isNaN(val) && val > 10) {
                            setNumberOfCopiesText('10');
                            setNumberOfCopies(10);
                            return;
                          }
                          setNumberOfCopiesText(e.target.value);
                          if (!isNaN(val) && val >= 1) setNumberOfCopies(val);
                        }}
                        onBlur={() => {
                          const val = parseInt(numberOfCopiesText, 10);
                          const valid = isNaN(val) || val < 1 ? 1 : Math.min(10, val);
                          setNumberOfCopies(valid);
                          setNumberOfCopiesText(String(valid));
                        }}
                        min={1}
                        max={10}
                        className="w-24 px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                      />
                      <div className="flex gap-1">
                        <button
                          onClick={() => setNumberOfCopies(Math.max(1, numberOfCopies - 1))}
                          className="px-3 py-1.5 rounded-lg bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50 disabled:opacity-50 disabled:cursor-not-allowed transition-all text-sm font-medium"
                          disabled={numberOfCopies <= 1}
                        >
                          −
                        </button>
                        <button
                          onClick={() => setNumberOfCopies(Math.min(10, numberOfCopies + 1))}
                          className="px-3 py-1.5 rounded-lg bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50 disabled:opacity-50 disabled:cursor-not-allowed transition-all text-sm font-medium"
                          disabled={numberOfCopies >= 10}
                        >
                          +
                        </button>
                      </div>
                    </div>
                    {duplicatePageRange && totalPages !== null && (() => {
                      try {
                        const pages = parsePageRange(duplicatePageRange, totalPages);
                        const totalNewPages = pages.length * numberOfCopies;
                        return pages.length > 0 ? (
                          <p className="text-xs text-primary-400 mt-2 font-medium">
                            ✓ {tr('tools.duplicate.willCreate', 'Will create')} {totalNewPages} {tr('tools.duplicate.duplicate', 'duplicate')} {totalNewPages === 1 ? tr('pageselector.page', 'page') : tr('pageselector.pages', 'pages')} ({pages.length} {tr('tools.duplicate.original', 'original')} {pages.length === 1 ? tr('pageselector.page', 'page') : tr('pageselector.pages', 'pages')} × {numberOfCopies} {numberOfCopies === 1 ? tr('tools.duplicate.copy', 'copy') : tr('tools.duplicate.copies', 'copies')})
                          </p>
                        ) : null;
                      } catch {
                        return null;
                      }
                    })()}
                  </div>
                </div>
              )}

              {/* Split by size */}
              {tool.id === 'split-by-size' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.splitBySize.maxPerPart', 'Max File Size Per Part')}</p>
                    
                    {/* Quick presets */}
                    <div className="mb-4">
                      <p className="text-xs text-surface-400 mb-2">{tr('tools.splitBySize.quickPresets', 'Quick presets:')}</p>
                      <div className="flex flex-wrap gap-2">
                        {['5 MB', '10 MB', '25 MB', '50 MB', '100 MB'].map((s) => (
                          <button
                            key={s}
                            onClick={() => {
                              setMaxFileSize(s);
                              setUseCustomSize(false);
                            }}
                            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                              !useCustomSize && maxFileSize === s
                                ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                                : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                            }`}
                          >
                            {s}
                          </button>
                        ))}
                      </div>
                    </div>
                    
                    {/* Custom size input */}
                    <div className="mb-4">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-xs font-medium text-surface-300">{tr('tools.splitBySize.custom', 'Or set custom size:')}</p>
                        <button
                          onClick={() => setUseCustomSize(!useCustomSize)}
                          className={`text-xs px-3 py-1 rounded-lg transition-all ${
                            useCustomSize
                              ? 'bg-primary-500/20 text-primary-300 border border-primary-500/40'
                              : 'bg-surface-700/30 text-surface-400 border border-surface-600/30 hover:bg-surface-700/50'
                          }`}
                        >
                          {useCustomSize ? tr('tools.splitBySize.usingCustom', 'Using Custom') : tr('tools.splitBySize.useCustom', 'Use Custom')}
                        </button>
                      </div>
                      
                      {useCustomSize && (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              value={customSizeValue}
                              onChange={(e) => setCustomSizeValue(e.target.value)}
                              min="0.1"
                              step="0.1"
                              placeholder={tr('tools.splitBySize.customPlaceholder', '10')}
                              className="flex-1 px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                            />
                            <select
                              value={customSizeUnit}
                              onChange={(e) => setCustomSizeUnit(e.target.value)}
                              className="px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                            >
                              <option value="KB">KB</option>
                              <option value="MB">MB</option>
                              <option value="GB">GB</option>
                            </select>
                          </div>
                          
                          {/* Validation feedback */}
                          {customSizeValue && (() => {
                            try {
                              // Validation happens here and on Start, never in onChange, so intermediate
                              // keystrokes ("0", "0.", ".5") are never thrown away.
                              const customSizeStr = `${customSizeValue} ${customSizeUnit}`;
                              parseSizeToBytes(customSizeStr);

                              return (
                                <p className="text-xs text-primary-400">
                                  ✓ {tr('tools.splitBySize.validSize', 'Valid size')}: {customSizeStr}
                                </p>
                              );
                            } catch {
                              return (
                                <p className="text-xs text-error-400">
                                  ⚠ {tr('tools.splitBySize.invalidSize', 'Invalid size')}
                                </p>
                              );
                            }
                          })()}
                        </div>
                      )}
                    </div>
                    
                    {/* File info and preview */}
                    {files.length > 0 && (
                      <div className="p-3 rounded-lg bg-surface-900/50 border border-surface-700/50 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs text-surface-400">{tr('tools.splitBySize.original', 'Original file size:')}</span>
                          <span className="text-xs font-medium text-surface-200">{formatBytes(files[0].size)}</span>
                        </div>
                        {files[0].size > 0 && (() => {
                          try {
                            const sizeToUse = useCustomSize 
                              ? `${customSizeValue} ${customSizeUnit}`
                              : maxFileSize;
                            const maxBytes = parseSizeToBytes(sizeToUse);
                            const estimatedParts = Math.ceil(files[0].size / maxBytes);
                            
                            if (estimatedParts === 1) {
                              return (
                                <div className="flex items-center justify-between pt-2 border-t border-surface-700/50">
                                  <span className="text-xs text-surface-400">{tr('tools.splitBySize.result', 'Result:')}</span>
                                  <span className="text-xs font-medium text-success-400">
                                    ✓ {tr('tools.splitBySize.fits', 'File fits in one part')} ({sizeToUse})
                                  </span>
                                </div>
                              );
                            }
                            
                            return (
                              <div className="flex items-center justify-between pt-2 border-t border-surface-700/50">
                                <span className="text-xs text-surface-400">{tr('tools.splitBySize.estimatedParts', 'Estimated parts:')}</span>
                                <span className="text-xs font-medium text-primary-400">
                                  {estimatedParts} {estimatedParts === 1 ? tr('pagerange.fileLower', 'file') : tr('pagerange.files', 'files')} ({tr('tools.splitBySize.maxEach', 'max')} {sizeToUse} {tr('tools.splitBySize.each', 'each')})
                                </span>
                              </div>
                            );
                          } catch {
                            return null;
                          }
                        })()}
                      </div>
                    )}
                    
                    <p className="text-xs text-surface-500 mt-3">
                      {tr('tools.splitBySize.note', 'PDF will be split into multiple files, each not exceeding the selected size. Useful for email attachments or file size limits.')}
                    </p>
                  </div>
                </div>
              )}

              {/* Split by bookmarks */}
              {tool.id === 'split-by-bookmarks' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.splitByBookmarks.title', 'Split at Bookmark Level')}</p>
                    
                    {!bookmarkInfo && files.length > 0 && (
                      <p className="text-xs text-surface-400 mb-3">{tr('tools.splitByBookmarks.loading', 'Loading bookmark information...')}</p>
                    )}
                    
                    {bookmarkInfo && !bookmarkInfo.hasBookmarks && (
                      <div className="p-3 rounded-lg bg-error-500/10 border border-error-500/20">
                        {/* "Could not read" (encrypted / damaged / engine) must never be reported as "has no bookmarks". */}
                        <p className="text-xs text-error-400 font-medium mb-1">
                          ⚠ {bookmarkInfo.error
                            ? tr('tools.splitByBookmarks.loadFailed', 'Could not read the bookmarks')
                            : tr('tools.splitByBookmarks.none', 'No bookmarks found')}
                        </p>
                        <p className="text-xs text-surface-400">
                          {bookmarkInfo.error === 'encrypted'
                            ? tr('tools.splitByBookmarks.errEncrypted', 'This PDF is password-protected or has security restrictions. Remove the password first, then upload the unlocked file.')
                            : bookmarkInfo.error === 'engine'
                              ? tr('tools.splitByBookmarks.errEngine', 'The PDF engine could not be loaded, so the bookmarks could not be read. Check your connection, reload the page and try again.')
                              : bookmarkInfo.error === 'no-destinations'
                                ? tr('tools.splitByBookmarks.errNoDestinations', 'The bookmarks of this PDF do not lead to any page (web links or external targets), so there is nothing to split at.')
                                : bookmarkInfo.error === 'unreadable'
                                  ? tr('tools.splitByBookmarks.errUnreadable', 'This file could not be read as a PDF. It may be damaged, empty or not a PDF at all.')
                                  : tr('tools.splitByBookmarks.noOutline', 'This PDF does not have bookmarks/outline structure. Please use a PDF with bookmarks or try a different tool.')}
                        </p>
                      </div>
                    )}
                    
                    {bookmarkInfo && bookmarkInfo.hasBookmarks && (
                      <>
                        <div className="mb-3">
                          <div className="flex items-center justify-between mb-2">
                            <p className="text-xs text-surface-400">{tr('tools.splitByBookmarks.available', 'Available levels:')}</p>
                            <span className="text-xs font-medium text-primary-400">
                              {bookmarkInfo.count} {bookmarkInfo.count === 1 ? tr('tools.splitByBookmarks.bookmark', 'bookmark') : tr('tools.splitByBookmarks.bookmarks', 'bookmarks')} {tr('tools.splitByBookmarks.found', 'found')}
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {bookmarkInfo.levels.map((level) => {
                              const levelNames: { [key: number]: string } = {
                                1: tr('tools.splitByBookmarks.level1', 'Level 1 (Chapters)'),
                                2: tr('tools.splitByBookmarks.level2', 'Level 2 (Sections)'),
                                3: tr('tools.splitByBookmarks.level3', 'Level 3 (Sub-sections)'),
                                4: tr('tools.splitByBookmarks.level4', 'Level 4'),
                                5: tr('tools.splitByBookmarks.level5', 'Level 5'),
                              };
                              const levelName = levelNames[level] || `${tr('tools.splitByBookmarks.level', 'Level')} ${level}`;
                              // Only bookmarks that lead to a page become split points, so only those are counted.
                              const countAtLevel = bookmarkInfo.bookmarks?.filter(b => b.level === level && b.pageIndex !== null).length || 0;
                              
                              return (
                                <button
                                  key={level}
                                  onClick={() => setBookmarkLevel(level)}
                                  className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                                    bookmarkLevel === level
                                      ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                                      : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                                  }`}
                                >
                                  {levelName}
                                  {countAtLevel > 0 && (
                                    <span className="ml-2 text-xs opacity-75">({countAtLevel})</span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                        
                        {bookmarkInfo.bookmarks && bookmarkInfo.bookmarks.length > 0 && (() => {
                          // Listed in page order (the order the files are produced in); entries without a
                          // page destination are not split points and are only counted as skipped.
                          const atLevel = bookmarkInfo.bookmarks
                            .filter(b => b.level === bookmarkLevel && b.pageIndex !== null)
                            .sort((a, b) => (a.pageIndex ?? 0) - (b.pageIndex ?? 0));
                          const hasFrontMatter = atLevel.length > 0 && (atLevel[0].pageIndex ?? 0) > 0;
                          return (
                            <>
                              <div className="p-3 rounded-lg bg-surface-900/50 border border-surface-700/50 max-h-48 overflow-y-auto">
                                <p className="text-xs text-surface-400 mb-2">{tr('tools.splitByBookmarks.atLevel', 'Bookmarks at level')} {bookmarkLevel}:</p>
                                <div className="space-y-1">
                                  {atLevel.slice(0, 10).map((bookmark, idx) => (
                                    <div key={idx} className="text-xs text-surface-300 flex items-center gap-2">
                                      <span className="w-1.5 h-1.5 rounded-full bg-primary-400"></span>
                                      <span className="truncate">{bookmark.title}</span>
                                      <span className="text-surface-500">({tr('tools.splitByBookmarks.page', 'page')} {(bookmark.pageIndex ?? 0) + 1})</span>
                                    </div>
                                  ))}
                                  {atLevel.length > 10 && (
                                    <p className="text-xs text-surface-500 mt-1">
                                      ... {tr('tools.splitByBookmarks.andMore', 'and')} {atLevel.length - 10} {tr('tools.splitByBookmarks.more', 'more')}
                                    </p>
                                  )}
                                </div>
                              </div>
                              {bookmarkInfo.skipped > 0 && (
                                <p className="text-xs text-surface-500 mt-2">
                                  {tr('tools.splitByBookmarks.skipped', 'Skipped (no page destination):')} {bookmarkInfo.skipped}
                                </p>
                              )}
                              {hasFrontMatter && (
                                <p className="text-xs text-surface-500 mt-2">
                                  {tr('tools.splitByBookmarks.frontMatterNote', 'Pages before the first bookmark are saved as a separate first file.')}
                                </p>
                              )}
                            </>
                          );
                        })()}

                        <p className="text-xs text-surface-500 mt-3">
                          {tr('tools.splitByBookmarks.summary', 'PDF will be split at each bookmark of level')} {bookmarkLevel}. {tr('tools.splitByBookmarks.eachCreates', 'Each bookmark will create a separate PDF file.')}
                        </p>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* Sanitize / Remove hidden data */}
              {tool.id === 'remove-hidden-data' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.sanitize.title', 'Sanitize PDF')}</p>
                    <p className="text-xs text-surface-400 mb-4">
                      {tr('tools.sanitize.desc', 'Remove all hidden data, metadata, and sensitive information from your PDF for safe sharing.')}
                    </p>
                    {hiddenDataScan === 'scanning' && (
                      <p className="text-xs text-surface-400 mb-3">{tr('tools.sanitize.scanning', 'Scanning the file for hidden data…')}</p>
                    )}
                    {hiddenDataScan === 'done' && (
                      <p className="text-xs text-surface-300 mb-3">{tr('tools.sanitize.reviewTitle', 'Hidden data found in this file')}</p>
                    )}
                    {hiddenDataScan === 'failed' && (
                      <p className="text-xs text-warning-400/80 mb-3">{tr('tools.sanitize.scanFailed', 'The file could not be scanned. Cleaning will still remove every category listed above.')}</p>
                    )}
                    <div className="space-y-2">
                      {([
                        ['metadata', tr('tools.sanitize.item.metadata', 'Metadata (author, title, dates, etc.)')],
                        ['javascript', tr('tools.sanitize.item.js', 'JavaScript & Actions')],
                        ['embeddedFiles', tr('tools.sanitize.item.embedded', 'Embedded Files & Attachments')],
                        ['annotations', tr('tools.sanitize.item.comments', 'Comments & Annotations')],
                        ['formFields', tr('tools.sanitize.item.forms', 'Form fields (filled-in values are flattened into the page; the fillable fields are removed)')],
                        ['hiddenLayers', tr('tools.sanitize.item.layers', 'Hidden Layers')],
                        ['links', tr('tools.sanitize.item.links', 'Cross-references & Links')],
                      ] as Array<[keyof HiddenDataReport, string]>).map(([key, label]) => {
                        const count = hiddenDataReport ? hiddenDataReport[key] : null;
                        return (
                          <div key={key} className="flex items-center gap-2 text-xs text-surface-300">
                            <span className={`w-1.5 h-1.5 rounded-full ${count ? 'bg-warning-400' : 'bg-success-400'}`}></span>
                            <span className="flex-1">{label}</span>
                            {count !== null && (
                              <span className={count ? 'text-warning-300' : 'text-surface-500'} data-testid={`sanitize-count-${key}`}>
                                {count
                                  ? tr('tools.sanitize.found', '{n} found').replace('{n}', String(count))
                                  : tr('tools.sanitize.none', 'none found')}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <div className="pt-3 border-t border-surface-700/50">
                    <p className="text-xs text-info-400/80">
                      ℹ️ {tr('tools.sanitize.note', 'Everything listed above is removed in your browser. Pages, text, images, bookmarks and visible content stay unchanged.')}
                    </p>
                  </div>
                </div>
              )}

              {/* Redact options */}
              {tool.id === 'redact' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.view.redact.selectTitle', 'Select Areas to Redact')}</p>
                    <p className="text-xs text-surface-400 mb-3">
                      {tr('tools.view.redact.selectDesc', 'Click "Select Areas" to draw rectangles over sensitive information that should be permanently blacked out.')}
                    </p>
                    <button
                      onClick={() => setIsRedactSelectorOpen(true)}
                      className="w-full px-4 py-2.5 rounded-lg bg-error-500/20 border border-error-500/40 text-error-300 hover:bg-error-500/30 transition-colors text-sm font-medium"
                    >
                      {tr('tools.view.redact.selectCta', 'Select Areas to Redact')}
                    </button>
                  </div>
                  {redactions.length > 0 && (
                    <div className="p-3 rounded-lg bg-surface-900/50 border border-surface-600/50">
                      <p className="text-xs text-surface-300 mb-1">
                        {redactions.length} {redactions.length !== 1 ? tr('tools.view.redact.areas', 'redaction areas') : tr('tools.view.redact.area', 'redaction area')} {tr('tools.view.redact.selected', 'selected')}
                      </p>
                      <button
                        onClick={() => setRedactions([])}
                        className="text-xs text-error-400 hover:text-error-300 transition-colors"
                      >
                        {tr('tools.view.redact.clearAll', 'Clear all')}
                      </button>
                    </div>
                  )}
                  <p className="text-xs text-error-400/80">⚠️ {tr('tools.view.redact.permanent', 'Redaction is permanent and cannot be undone')}</p>
                  <p className="text-xs text-surface-400">
                    {tr('tools.view.redact.rasterNote', 'Pages with redactions are converted to images (text on those pages is no longer selectable or searchable). That is what makes the removal permanent — nothing under a black box can be recovered.')}
                  </p>
                </div>
              )}


              {/* Invert colors: settings card shared with grayscale, see "Grayscale / Invert colors" below */}

              {/* Remove annotations options */}
              {tool.id === 'remove-annotations' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-3">
                  <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.removeAnnotations.title', 'Annotations to remove')}</p>
                  {([
                    { group: 'highlights', label: tr('tools.settings.remove-annotations.highlights', 'Highlights') },
                    { group: 'stickyNotes', label: tr('tools.settings.remove-annotations.stickyNotes', 'Sticky Notes') },
                    { group: 'textComments', label: tr('tools.settings.remove-annotations.textComments', 'Text Comments') },
                    { group: 'drawings', label: tr('tools.settings.remove-annotations.drawings', 'Drawing Markups') },
                    { group: 'stamps', label: tr('tools.settings.remove-annotations.stamps', 'Stamps') },
                    { group: 'ink', label: tr('tools.settings.remove-annotations.ink', 'Ink (Freehand)') },
                    { group: 'all', label: tr('tools.settings.remove-annotations.all', 'All Annotations') },
                  ] as Array<{ group: AnnotationGroup; label: string }>).map((a) => (
                    <label key={a.group} className="flex items-center gap-3 cursor-pointer group">
                      <input
                        type="checkbox"
                        checked={removeAnnotationGroups.includes(a.group)}
                        onChange={(e) => toggleAnnotationGroup(a.group, e.target.checked)}
                        className="w-4 h-4 rounded border-surface-600 bg-surface-800 text-primary-500 focus:ring-primary-500/25"
                      />
                      <span className="text-sm text-surface-300 group-hover:text-surface-100 transition-colors">{a.label}</span>
                    </label>
                  ))}
                  <p className="text-xs font-medium text-surface-400 pt-2">{tr('tools.settings.remove-annotations.alsoRemove', 'Also remove')}</p>
                  {([
                    { group: 'links', label: tr('tools.settings.remove-annotations.links', 'Links') },
                    { group: 'formFields', label: tr('tools.settings.remove-annotations.formFields', 'Form Fields') },
                  ] as Array<{ group: AnnotationGroup; label: string }>).map((a) => (
                    <label key={a.group} className="flex items-center gap-3 cursor-pointer group">
                      <input
                        type="checkbox"
                        checked={removeAnnotationGroups.includes(a.group)}
                        onChange={(e) => toggleAnnotationGroup(a.group, e.target.checked)}
                        className="w-4 h-4 rounded border-surface-600 bg-surface-800 text-primary-500 focus:ring-primary-500/25"
                      />
                      <span className="text-sm text-surface-300 group-hover:text-surface-100 transition-colors">{a.label}</span>
                    </label>
                  ))}
                  <p className="text-xs text-surface-500">{tr('tools.settings.remove-annotations.hint', 'Removed annotations are deleted from the file, so their text cannot be recovered.')}</p>
                </div>
              )}

              {/* Crop page options */}
              {tool.id === 'crop' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm font-medium text-surface-200">
                      {cropUnit === 'mm' ? tr('tools.crop.margins', 'Crop margins (mm)') : tr('tools.settings.crop.marginsPt', 'Crop margins (pt)')}
                    </p>
                    <div className="flex items-center gap-1" role="group" aria-label={tr('tools.settings.crop.unit', 'Unit')}>
                      {(['mm', 'pt'] as LengthUnit[]).map((u) => (
                        <button
                          key={u}
                          type="button"
                          onClick={() => switchCropUnit(u)}
                          aria-pressed={cropUnit === u}
                          className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${cropUnit === u ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}
                        >
                          {u}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    {([
                      { side: 'top', label: tr('tools.settings.crop.top', 'Top') },
                      { side: 'bottom', label: tr('tools.settings.crop.bottom', 'Bottom') },
                      { side: 'left', label: tr('tools.settings.crop.left', 'Left') },
                      { side: 'right', label: tr('tools.settings.crop.right', 'Right') },
                    ] as Array<{ side: 'top' | 'bottom' | 'left' | 'right'; label: string }>).map(({ side, label }) => (
                      <div key={side}>
                        <p className="text-xs text-surface-400 mb-1">{label}</p>
                        <input
                          type="number"
                          min={0}
                          step="any"
                          value={cropMargins[side]}
                          onChange={(e) => setCropMargins((prev) => ({ ...prev, [side]: e.target.value }))}
                          className="w-full px-3 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                        />
                      </div>
                    ))}
                  </div>
                  <label className="flex items-center gap-3 cursor-pointer group">
                    <input type="checkbox" checked={cropAllPages} onChange={(e) => setCropAllPages(e.target.checked)} className="w-4 h-4 rounded border-surface-600 bg-surface-800 text-primary-500 focus:ring-primary-500/25" />
                    <span className="text-sm text-surface-300 group-hover:text-surface-100 transition-colors">{tr('tools.crop.applyAll', 'Apply to all pages')}</span>
                  </label>
                  {!cropAllPages && (
                    <div>
                      <p className="text-xs text-surface-400 mb-2">{tr('tools.settings.crop.pages', 'Pages to crop')}</p>
                      <PageSelector totalPages={totalPages} value={pageRange} onChange={handlePageRangeChange} />
                    </div>
                  )}
                  <p className="text-xs text-surface-500">{tr('tools.settings.crop.hint', 'Margins are measured from the page edges as displayed. The content underneath is kept; only the visible area shrinks.')}</p>
                </div>
              )}

              {/* Extract images format */}
              {tool.id === 'extract-images' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50">
                  <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.extractImages.format', 'Output format')}</p>
                  <div className="flex gap-2">
                    {(['PNG', 'JPEG'] as const).map((f) => (
                      <button
                        key={f}
                        onClick={() => setExtractImageFormat(f)}
                        className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                          extractImageFormat === f
                            ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                            : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Optimize images quality */}
              {tool.id === 'optimize-images' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.optimizeImages.targetQuality', 'Max image size (longest side)')}</p>
                    <div className="flex flex-wrap gap-2">
                      {([
                        { id: 'screen' as const, label: tr('tools.optimizeImages.profileScreen', 'Screen (~960px)') },
                        { id: 'ebook' as const, label: tr('tools.optimizeImages.profileEbook', 'eBook (~1600px)') },
                        { id: 'print' as const, label: tr('tools.optimizeImages.profilePrint', 'Print (~3000px)') },
                      ]).map(({ id, label }) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setOptimizeTargetProfile(id)}
                          className={`flex-1 min-w-[100px] px-3 py-2 rounded-lg text-xs font-medium transition-all ${
                            optimizeTargetProfile === id
                              ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                              : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between items-baseline mb-2">
                      <p className="text-sm font-medium text-surface-200">{tr('tools.optimizeImages.imageQuality', 'JPEG quality')}</p>
                      <span className="text-xs text-surface-500 tabular-nums">{optimizeImageQuality}%</span>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      value={optimizeImageQuality}
                      onChange={(e) => setOptimizeImageQuality(Number(e.target.value))}
                      className="w-full accent-primary-500"
                    />
                    <div className="flex justify-between text-xs text-surface-500 mt-1"><span>{tr('tools.optimizeImages.qualityLow', 'Low (smaller size)')}</span><span>{tr('tools.optimizeImages.qualityHigh', 'High (larger size)')}</span></div>
                  </div>
                </div>
              )}

              {/* QR Code options */}
              {tool.id === 'add-qr-code' && (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.qrCode.content', 'QR content')}</p>
                      <input
                        type="text"
                        value={qrContent}
                        onChange={(e) => setQrContent(e.target.value)}
                        placeholder={tr('tools.qrCode.contentPlaceholder', 'https://example.com or any text')}
                        className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                      />
                    </div>
                    <div className="flex flex-col sm:flex-row gap-4">
                      <div className="flex-1">
                        <div className="flex justify-between mb-2">
                          <p className="text-sm font-medium text-surface-200">{tr('tools.qrCode.size', 'Size (mm)')}</p>
                          <span className="text-xs text-surface-500 tabular-nums">{qrSizeMm} mm</span>
                        </div>
                        <input
                          type="range"
                          min={8}
                          max={80}
                          value={qrSizeMm}
                          onChange={(e) => setQrSizeMm(Number(e.target.value))}
                          className="w-full accent-primary-500"
                        />
                      </div>
                      <div className="flex-1">
                        <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.qrCode.page', 'Pages to add QR')}</p>
                        <input
                          type="text"
                          value={qrPageRange}
                          onChange={(e) => setQrPageRange(e.target.value)}
                          placeholder={tr('tools.qrCode.pagePlaceholder', 'All or 1,3-5')}
                          className="w-full px-3 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                        />
                        <p className="text-xs text-surface-500 mt-1">{tr('tools.qrCode.pageHint', 'Leave empty to add the QR on every page.')}</p>
                      </div>
                    </div>
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.qrCode.position', 'Quick position')}</p>
                      <div className="grid grid-cols-3 gap-2">
                        {(
                          [
                            ['topLeft', 'Top Left', { x: 0.08, y: 0.08 }],
                            ['topCenter', 'Top Center', { x: 0.5, y: 0.08 }],
                            ['topRight', 'Top Right', { x: 0.92, y: 0.08 }],
                            ['centerLeft', 'Center Left', { x: 0.08, y: 0.5 }],
                            ['center', 'Center', { x: 0.5, y: 0.5 }],
                            ['centerRight', 'Center Right', { x: 0.92, y: 0.5 }],
                            ['bottomLeft', 'Bottom Left', { x: 0.08, y: 0.92 }],
                            ['bottomCenter', 'Bottom Center', { x: 0.5, y: 0.92 }],
                            ['bottomRight', 'Bottom Right', { x: 0.92, y: 0.92 }],
                          ] as const
                        ).map(([key, label, pos]) => {
                          const active =
                            Math.abs(qrPosition.x - pos.x) < 0.04 && Math.abs(qrPosition.y - pos.y) < 0.04;
                          return (
                            <button
                              key={key}
                              type="button"
                              onClick={() => setQrPosition({ x: pos.x, y: pos.y })}
                              className={`px-2 py-2 rounded-lg text-xs font-medium transition-all ${
                                active
                                  ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                                  : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                              }`}
                            >
                              {tr(`tools.codePosition.${key}`, label)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                  {files.length > 0 && (
                    <QrCodePreview
                      pdfFile={files[0]}
                      qrContent={qrContent}
                      sizeMm={qrSizeMm}
                      position={qrPosition}
                      onPositionChange={setQrPosition}
                      onSizeMmChange={setQrSizeMm}
                      previewPage={qrPreviewPage}
                      onPreviewPageChange={setQrPreviewPage}
                    />
                  )}
                </div>
              )}

              {/* Barcode options */}
              {tool.id === 'add-barcode' && (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.barcode.type', 'Barcode type')}</p>
                      <div className="flex flex-wrap gap-2">
                        {(
                          [
                            ['CODE128', tr('tools.barcode.typeCode128', 'Code 128')],
                            ['CODE39', tr('tools.barcode.typeCode39', 'Code 39')],
                            ['EAN13', tr('tools.barcode.typeEan13', 'EAN-13')],
                            ['UPC', tr('tools.barcode.typeUpc', 'UPC-A')],
                            ['ITF14', tr('tools.barcode.typeItf14', 'ITF-14')],
                            ['QR', tr('tools.barcode.typeQr', 'QR Code')],
                          ] as [BarcodeFormat, string][]
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setBarcodeFormat(id)}
                            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                              barcodeFormat === id
                                ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                                : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <p className="text-xs text-surface-500 mt-2">
                        {barcodeFormat === 'EAN13' &&
                          tr('tools.barcode.hintEan', 'EAN-13: 12 or 13 digits.')}
                        {barcodeFormat === 'UPC' &&
                          tr('tools.barcode.hintUpc', 'UPC-A: 11 or 12 digits.')}
                        {barcodeFormat === 'ITF14' &&
                          tr('tools.barcode.hintItf', 'ITF-14: 13 or 14 digits.')}
                        {barcodeFormat === 'QR' && tr('tools.barcode.hintQr', 'QR: any text or URL.')}
                      </p>
                    </div>
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.barcode.data', 'Barcode data')}</p>
                      <input
                        type="text"
                        value={barcodeData}
                        onChange={(e) => setBarcodeData(e.target.value)}
                        placeholder={
                          barcodeFormat === 'QR'
                            ? tr('tools.barcode.dataPlaceholderQr', 'https://… or text')
                            : barcodeFormat === 'EAN13'
                              ? '5901234123457'
                              : tr('tools.barcode.dataPlaceholder', 'Enter data…')
                        }
                        className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <div className="flex justify-between mb-2">
                          <p className="text-sm font-medium text-surface-200">{tr('tools.barcode.widthMm', 'Width (mm)')}</p>
                          <span className="text-xs text-surface-500 tabular-nums">{barcodeWidthMm} mm</span>
                        </div>
                        <input
                          type="range"
                          min={20}
                          max={120}
                          value={barcodeWidthMm}
                          onChange={(e) => setBarcodeWidthMm(Number(e.target.value))}
                          className="w-full accent-primary-500"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between mb-2">
                          <p className="text-sm font-medium text-surface-200">{tr('tools.barcode.heightMm', 'Height (mm)')}</p>
                          <span className="text-xs text-surface-500 tabular-nums">{barcodeHeightMm} mm</span>
                        </div>
                        <input
                          type="range"
                          min={6}
                          max={50}
                          value={barcodeHeightMm}
                          onChange={(e) => setBarcodeHeightMm(Number(e.target.value))}
                          className="w-full accent-primary-500"
                        />
                      </div>
                    </div>
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.barcode.pages', 'Pages')}</p>
                      <input
                        type="text"
                        value={barcodePageRange}
                        onChange={(e) => setBarcodePageRange(e.target.value)}
                        placeholder={tr('tools.barcode.pagePlaceholder', 'All or 1,3-5')}
                        className="w-full px-3 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                      />
                      <p className="text-xs text-surface-500 mt-1">{tr('tools.barcode.pageHint', 'Leave empty for all pages.')}</p>
                    </div>
                    <div>
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.barcode.position', 'Quick position')}</p>
                      <div className="grid grid-cols-3 gap-2">
                        {(
                          [
                            ['topLeft', 'Top Left', { x: 0.08, y: 0.08 }],
                            ['topCenter', 'Top Center', { x: 0.5, y: 0.08 }],
                            ['topRight', 'Top Right', { x: 0.92, y: 0.08 }],
                            ['centerLeft', 'Center Left', { x: 0.08, y: 0.5 }],
                            ['center', 'Center', { x: 0.5, y: 0.5 }],
                            ['centerRight', 'Center Right', { x: 0.92, y: 0.5 }],
                            ['bottomLeft', 'Bottom Left', { x: 0.08, y: 0.92 }],
                            ['bottomCenter', 'Bottom Center', { x: 0.5, y: 0.92 }],
                            ['bottomRight', 'Bottom Right', { x: 0.92, y: 0.92 }],
                          ] as const
                        ).map(([key, label, pos]) => {
                          const active =
                            Math.abs(barcodePosition.x - pos.x) < 0.04 && Math.abs(barcodePosition.y - pos.y) < 0.04;
                          return (
                            <button
                              key={key}
                              type="button"
                              onClick={() => setBarcodePosition({ x: pos.x, y: pos.y })}
                              className={`px-2 py-2 rounded-lg text-xs font-medium transition-all ${
                                active
                                  ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300'
                                  : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'
                              }`}
                            >
                              {tr(`tools.codePosition.${key}`, label)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                  {files.length > 0 && (
                    <BarcodePreview
                      pdfFile={files[0]}
                      barcodeData={barcodeData}
                      barcodeFormat={barcodeFormat}
                      position={barcodePosition}
                      widthMm={barcodeWidthMm}
                      heightMm={barcodeHeightMm}
                      onPositionChange={setBarcodePosition}
                      onWidthMmChange={setBarcodeWidthMm}
                      onHeightMmChange={setBarcodeHeightMm}
                      previewPage={barcodePreviewPage}
                      onPreviewPageChange={setBarcodePreviewPage}
                    />
                  )}
                </div>
              )}

              {/* Bookmark editor */}
              {tool.id === 'add-bookmarks' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-surface-200">{tr('tools.bookmarks.add', 'Add bookmarks')}</p>
                    {totalPages != null && (
                      <p className="text-xs text-surface-500">
                        {tr('tools.bookmarks.pagesInDoc', '{count} pages in document').replace('{count}', String(totalPages))}
                      </p>
                    )}
                  </div>
                  <p className="text-xs text-surface-500">
                    {tr(
                      'tools.bookmarks.replaceHint',
                      'Bookmarks already in the file are loaded below. Saving writes this list back as the document outline, replacing the previous one.',
                    )}
                  </p>
                  {bookmarksFromFile > 0 && (
                    <p className="text-xs text-primary-300/90">
                      {tr('tools.bookmarks.loadedExisting', '{count} bookmarks loaded from the file').replace('{count}', String(bookmarksFromFile))}
                    </p>
                  )}
                  <div className="space-y-2">
                    {bookmarkRows.map((row, idx) => {
                      const prevLevel = idx > 0 ? bookmarkRows[idx - 1].level : -1;
                      const canIndent = row.level < prevLevel + 1;
                      const swapWith = (other: number) =>
                        setBookmarkRows((prev) => {
                          if (other < 0 || other >= prev.length) return prev;
                          const next = [...prev];
                          [next[idx], next[other]] = [next[other], next[idx]];
                          return next;
                        });
                      const setLevel = (level: number) =>
                        setBookmarkRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, level } : r)));
                      return (
                      <div key={row.id} className="flex items-center gap-2" style={{ paddingLeft: Math.min(row.level, 6) * 20 }}>
                        <div className="flex flex-col shrink-0 -my-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => swapWith(idx - 1)}
                            className="p-0.5 rounded text-surface-500 hover:text-surface-200 hover:bg-surface-700/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                            aria-label={tr('tools.bookmarks.moveUp', 'Move up')}
                          >
                            <ChevronUp size={14} strokeWidth={2} />
                          </button>
                          <button
                            type="button"
                            disabled={idx === bookmarkRows.length - 1}
                            onClick={() => swapWith(idx + 1)}
                            className="p-0.5 rounded text-surface-500 hover:text-surface-200 hover:bg-surface-700/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                            aria-label={tr('tools.bookmarks.moveDown', 'Move down')}
                          >
                            <ChevronDown size={14} strokeWidth={2} />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={row.title}
                          onChange={(e) => {
                            const v = e.target.value;
                            setBookmarkRows((prev) =>
                              prev.map((r) => (r.id === row.id ? { ...r, title: v } : r)),
                            );
                          }}
                          placeholder={tr('tools.bookmarks.titlePlaceholder', 'Bookmark title')}
                          className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                        />
                        <span className="text-xs text-surface-500 shrink-0">{tr('tools.bookmarks.page', '→ Page')}</span>
                        <input
                          type="number"
                          min={1}
                          max={totalPages ?? undefined}
                          value={row.pageNumber}
                          onChange={(e) => {
                            const n = parseInt(e.target.value, 10);
                            setBookmarkRows((prev) =>
                              prev.map((r) =>
                                r.id === row.id ? { ...r, pageNumber: Number.isFinite(n) ? n : 1 } : r,
                              ),
                            );
                          }}
                          className="w-16 shrink-0 px-2 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm text-center focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                        />
                        <button
                          type="button"
                          disabled={row.level === 0}
                          onClick={() => setLevel(row.level - 1)}
                          className="p-2 rounded-lg text-surface-500 hover:text-surface-200 hover:bg-surface-700/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                          aria-label={tr('tools.bookmarks.outdent', 'Move up one level')}
                        >
                          <ChevronLeft size={16} strokeWidth={2} />
                        </button>
                        <button
                          type="button"
                          disabled={!canIndent}
                          onClick={() => setLevel(row.level + 1)}
                          className="p-2 rounded-lg text-surface-500 hover:text-surface-200 hover:bg-surface-700/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                          aria-label={tr('tools.bookmarks.indent', 'Nest under the previous bookmark')}
                        >
                          <ChevronRight size={16} strokeWidth={2} />
                        </button>
                        <button
                          type="button"
                          disabled={bookmarkRows.length <= 1}
                          onClick={() =>
                            setBookmarkRows((prev) => prev.filter((r) => r.id !== row.id))
                          }
                          className="p-2 rounded-lg text-surface-500 hover:text-error-400 hover:bg-surface-700/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                          aria-label={tr('tools.bookmarks.remove', 'Remove bookmark')}
                        >
                          <Trash2 size={16} strokeWidth={2} />
                        </button>
                      </div>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setBookmarkRows((prev) => [
                        ...prev,
                        {
                          id: `bm-${Date.now()}`,
                          title: tr('tools.bookmarks.newTitle', 'New bookmark'),
                          pageNumber: totalPages ? Math.min(prev.length + 1, totalPages) : 1,
                          level: prev.length ? prev[prev.length - 1].level : 0,
                        },
                      ])
                    }
                    className="text-primary-400 hover:text-primary-300 text-sm font-medium flex items-center gap-1"
                  >
                    <Plus size={16} strokeWidth={2} />
                    {tr('tools.bookmarks.addRow', 'Add bookmark')}
                  </button>
                </div>
              )}

              {/* Hyperlink options */}
              {tool.id === 'add-hyperlinks' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-surface-200">{tr('tools.hyperlinks.add', 'Add hyperlinks')}</p>
                    {totalPages != null && (
                      <p className="text-xs text-surface-500">
                        {tr('tools.hyperlinks.pagesInDoc', '{count} pages').replace('{count}', String(totalPages))}
                      </p>
                    )}
                  </div>
                  <p className="text-xs text-surface-500">
                    {tr(
                      'tools.hyperlinks.hint',
                      'Drag the rectangle on the preview to position the clickable area. URLs open in the browser when the reader clicks the link.',
                    )}
                  </p>
                  {hyperlinkWarning && (
                    <div className="p-2 rounded-lg bg-warning-500/10 border border-warning-500/20">
                      <p className="text-xs text-warning-300">{hyperlinkWarning}</p>
                    </div>
                  )}
                  <div className="space-y-3">
                    {hyperlinkRows.map((row) => {
                      const selected = row.id === selectedHyperlinkId;
                      return (
                        <div
                          key={row.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            setSelectedHyperlinkId(row.id);
                            setHyperlinkPreviewPage(row.pageNumber);
                          }}
                          onKeyDown={(e) => {
                            // Only the card itself: keys typed into its inputs / buttons must keep working.
                            if (e.target !== e.currentTarget) return;
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedHyperlinkId(row.id);
                              setHyperlinkPreviewPage(row.pageNumber);
                            }
                          }}
                          className={`rounded-lg border p-3 space-y-2 transition-colors ${
                            selected
                              ? 'border-primary-500/50 bg-primary-500/10'
                              : 'border-surface-600/40 bg-surface-900/30'
                          }`}
                        >
                          <div className="flex gap-2">
                            <div className="flex-1 min-w-0">
                              <p className="text-xs text-surface-400 mb-1">{tr('tools.hyperlinks.url', 'URL')}</p>
                              <input
                                type="text"
                                value={row.url}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setHyperlinkRows((prev) =>
                                    prev.map((r) => (r.id === row.id ? { ...r, url: v } : r)),
                                  );
                                }}
                                placeholder="https://example.com"
                                className="w-full px-3 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25"
                              />
                            </div>
                            <div className="w-20 shrink-0">
                              <p className="text-xs text-surface-400 mb-1">{tr('tools.hyperlinks.page', 'Page')}</p>
                              <input
                                type="number"
                                min={1}
                                max={totalPages ?? undefined}
                                value={row.pageNumber}
                                onChange={(e) => {
                                  const n = parseInt(e.target.value, 10);
                                  const page = Number.isFinite(n) ? n : 1;
                                  // The stored value is clamped on blur so multi-digit typing stays possible;
                                  // the preview follows the (clamped) page right away so the box can be positioned.
                                  const shown = Math.min(Math.max(1, page), totalPages ?? page);
                                  setHyperlinkRows((prev) =>
                                    prev.map((r) => (r.id === row.id ? { ...r, pageNumber: page } : r)),
                                  );
                                  setSelectedHyperlinkId(row.id);
                                  setHyperlinkPreviewPage(shown);
                                }}
                                onBlur={() => {
                                  setHyperlinkRows((prev) =>
                                    prev.map((r) =>
                                      r.id === row.id
                                        ? { ...r, pageNumber: Math.min(Math.max(1, r.pageNumber), totalPages ?? r.pageNumber) }
                                        : r,
                                    ),
                                  );
                                }}
                                className="w-full px-2 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm text-center"
                              />
                            </div>
                          </div>
                          <div>
                            <p className="text-xs text-surface-400 mb-1">{tr('tools.hyperlinks.linkText', 'Label (optional)')}</p>
                            <input
                              type="text"
                              value={row.label}
                              onChange={(e) => {
                                const v = e.target.value;
                                setHyperlinkRows((prev) =>
                                  prev.map((r) => (r.id === row.id ? { ...r, label: v } : r)),
                                );
                              }}
                              placeholder={tr('tools.hyperlinks.labelPlaceholder', 'Visible text in the box')}
                              className="w-full px-3 py-2 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25"
                            />
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={hyperlinkRows.length <= 1}
                              onClick={(e) => {
                                e.stopPropagation();
                                setHyperlinkRows((prev) => {
                                  const next = prev.filter((r) => r.id !== row.id);
                                  if (selectedHyperlinkId === row.id && next.length > 0) {
                                    setSelectedHyperlinkId(next[0].id);
                                    setHyperlinkPreviewPage(next[0].pageNumber);
                                  }
                                  return next;
                                });
                              }}
                              className="text-xs text-error-400 hover:text-error-300 disabled:opacity-30"
                            >
                              {tr('tools.hyperlinks.remove', 'Remove link')}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setHyperlinkRows((prev) => {
                        const id = `hl-${Date.now()}`;
                        const next = [
                          ...prev,
                          {
                            id,
                            url: 'https://',
                            label: '',
                            pageNumber: totalPages ? Math.min(prev.length + 1, totalPages) : 1,
                            rect: { x: 0.08, y: 0.88, w: 0.4, h: 0.06 },
                          },
                        ];
                        setSelectedHyperlinkId(id);
                        setHyperlinkPreviewPage(next[next.length - 1].pageNumber);
                        return next;
                      })
                    }
                    className="text-primary-400 hover:text-primary-300 text-sm font-medium flex items-center gap-1"
                  >
                    <Plus size={16} strokeWidth={2} />
                    {tr('tools.hyperlinks.addRow', 'Add link')}
                  </button>
                  {files.length > 0 && (
                    <HyperlinkPreview
                      pdfFile={files[0]}
                      rows={hyperlinkRows}
                      selectedId={selectedHyperlinkId}
                      onSelectId={setSelectedHyperlinkId}
                      onRectChange={(id, rect) => {
                        setHyperlinkRows((prev) =>
                          prev.map((r) => (r.id === id ? { ...r, rect: clampHyperlinkRect(rect) } : r)),
                        );
                      }}
                      previewPage={hyperlinkPreviewPage}
                      onPreviewPageChange={setHyperlinkPreviewPage}
                    />
                  )}
                </div>
              )}

              {/* Attachment picker */}
              {tool.id === 'add-attachments' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-surface-200 flex items-center gap-2">
                      <Paperclip size={16} strokeWidth={2} className="text-surface-400" />
                      {tr('tools.attachments.title', 'Files to embed')}
                    </p>
                    {attachmentFiles.length > 0 && (
                      <p className="text-xs text-surface-500">
                        {tr('tools.attachments.summary', '{count} file(s), {size} in total')
                          .replace('{count}', String(attachmentFiles.length))
                          .replace('{size}', formatBytes(attachmentFiles.reduce((sum, f) => sum + f.size, 0)))}
                      </p>
                    )}
                  </div>
                  <p className="text-xs text-surface-500">
                    {tr(
                      'tools.attachments.hint',
                      'Any file type works (images, documents, spreadsheets, data). Readers show them in the attachments panel; the pages stay unchanged.',
                    )}
                  </p>
                  {attachmentFiles.length === 0 ? (
                    <p className="text-xs text-surface-500 italic">{tr('tools.attachments.empty', 'No files selected yet.')}</p>
                  ) : (
                    <ul className="space-y-2">
                      {attachmentFiles.map((f, idx) => (
                        <li
                          key={`${f.name}-${f.size}-${f.lastModified}-${idx}`}
                          className="flex items-center gap-3 p-2.5 rounded-lg bg-surface-900/40 border border-surface-700/40"
                        >
                          <FileText size={16} strokeWidth={2} className="text-surface-400 shrink-0" />
                          <span className="flex-1 min-w-0 truncate text-sm text-surface-200" title={f.name}>{f.name}</span>
                          <span className="text-xs text-surface-500 shrink-0 tabular-nums">{formatBytes(f.size)}</span>
                          <button
                            type="button"
                            onClick={() => setAttachmentFiles((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1.5 rounded-lg text-surface-500 hover:text-error-400 hover:bg-surface-700/50 transition-colors"
                            aria-label={tr('tools.attachments.remove', 'Remove attachment')}
                          >
                            <X size={14} strokeWidth={2} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <label
                    htmlFor="tool-attachment-input"
                    className="inline-flex items-center gap-1 cursor-pointer text-primary-400 hover:text-primary-300 text-sm font-medium"
                  >
                    <Plus size={16} strokeWidth={2} />
                    {attachmentFiles.length > 0
                      ? tr('tools.attachments.addMore', 'Add more files')
                      : tr('tools.attachments.pick', 'Choose files')}
                  </label>
                  <input
                    id="tool-attachment-input"
                    type="file"
                    multiple
                    className="sr-only"
                    onChange={(e) => {
                      const picked = Array.from(e.target.files ?? []);
                      if (picked.length > 0) {
                        setAttachmentFiles((prev) => [...prev, ...picked]);
                        setError(null);
                      }
                      // Allow picking the same file again after removing it.
                      e.target.value = '';
                    }}
                  />
                </div>
              )}

              {/* Bates numbering options */}
              {tool.id === 'bates-numbering' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div className="flex gap-3">
                    <div className="flex-1">
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.batesNumbering.prefix', 'Prefix')}</p>
                      <input type="text" placeholder="e.g. DOC-" className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all" />
                    </div>
                    <div className="flex-1">
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.batesNumbering.startNumber', 'Starting number')}</p>
                      <input type="number" defaultValue={1} min={1} className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all" />
                    </div>
                    <div className="flex-1">
                      <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.batesNumbering.suffix', 'Suffix')}</p>
                      <input type="text" placeholder="(optional)" className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all" />
                    </div>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.batesNumbering.digits', 'Number of digits')}</p>
                    <div className="flex gap-2">
                      {['4', '5', '6', '8'].map((d) => (
                        <button key={d} className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-all ${d === '6' ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}>{d} digits</button>
                      ))}
                    </div>
                  </div>
                  <p className="text-xs text-surface-500">{tr('tools.batesNumbering.preview', 'Preview: DOC-000001')}</p>
                </div>
              )}

              {/* Color space conversion */}
              {tool.id === 'color-space' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.colorSpace.convert', 'Convert from → to')}</p>
                  <div className="flex items-center gap-3">
                    <div className="flex-1 flex gap-2">
                      {['RGB → CMYK', 'CMYK → RGB'].map((conv) => (
                        <button key={conv} className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-all ${conv.startsWith('RGB') ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}>{conv}</button>
                      ))}
                    </div>
                  </div>
                  <p className="text-xs text-surface-500">{tr('tools.colorSpace.note', 'CMYK is required for professional printing. RGB is the standard for the web.')}</p>
                </div>
              )}

              {/* PDF statistics info */}
              {tool.id === 'pdf-statistics' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50">
                  <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.pdfStatistics.title', 'Statistics to collect')}</p>
                  <div className="grid grid-cols-2 gap-2">
                    {['Page Count', 'Word Count', 'Character Count', 'Image Count', 'Font List', 'File Size Breakdown', 'Color Profile', 'PDF Version'].map((stat) => (
                      <div key={stat} className="flex items-center gap-2 px-3 py-2 rounded-lg bg-surface-700/20 border border-surface-700/30">
                        <CircleCheck size={16} strokeWidth={2} className="text-info-400" />
                        <span className="text-sm text-surface-300">{stat}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Linearize info */}
              {tool.id === 'linearize' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50">
                  <div className="flex items-start gap-3">
                    <Zap size={20} strokeWidth={2} className="text-success-400 mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="text-sm font-medium text-surface-200">{tr('tools.linearize.title', 'Fast web view')}</p>
                      <p className="text-xs text-surface-400 mt-1">{tr('tools.linearize.description', 'Linearization restructures the PDF so it starts displaying in the browser before the full file is loaded. This is ideal for PDFs opened over the internet.')}</p>
                    </div>
                  </div>
                </div>
              )}

              {/* PDF/A conformance */}
              {tool.id === 'pdfa' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50">
                  <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.pdfA.level', 'PDF/A compliance level')}</p>
                  <div className="flex flex-wrap gap-2">
                    {['PDF/A-1b', 'PDF/A-1a', 'PDF/A-2b', 'PDF/A-2a', 'PDF/A-3b'].map((l) => (
                      <button key={l} className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${l === 'PDF/A-2b' ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}>{l}</button>
                    ))}
                  </div>
                  <p className="text-xs text-surface-500 mt-3">{tr('tools.pdfA.note', 'PDF/A-2b is the most common for archiving. PDF/A-3b supports embedded files.')}</p>
                </div>
              )}

              {/* PDF/X profile */}
              {tool.id === 'pdfx' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50">
                  <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.pdfX.profile', 'PDF/X profile')}</p>
                  <div className="flex flex-wrap gap-2">
                    {['PDF/X-1a', 'PDF/X-3', 'PDF/X-4'].map((p) => (
                      <button key={p} className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-all ${p === 'PDF/X-4' ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}>{p}</button>
                    ))}
                  </div>
                  <p className="text-xs text-surface-500 mt-3">{tr('tools.pdfX.note', 'PDF/X-4 is recommended for modern print workflows. PDF/X-1a is for compatibility with older systems.')}</p>
                </div>
              )}

              {/* Grayscale / Invert colors: pixel method, output resolution, before/after preview of page 1 */}
              {(tool.id === 'grayscale' || tool.id === 'invert-colors') && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-3">
                      {tool.id === 'grayscale' ? tr('tools.settings.grayscale.method', 'Grayscale method') : tr('tools.settings.invert-colors.mode', 'Inversion mode')}
                    </p>
                    <div className="flex gap-2">
                      {tool.id === 'grayscale'
                        ? GRAYSCALE_METHODS.map((m) => (
                            <button key={m} type="button" aria-pressed={grayscaleMethod === m} onClick={() => setGrayscaleMethod(m)} className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-all ${grayscaleMethod === m ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}>{tr(`tools.settings.grayscale.methods.${m}`, GRAYSCALE_METHOD_LABELS[m])}</button>
                          ))
                        : INVERT_MODES.map((m) => (
                            <button key={m} type="button" aria-pressed={invertMode === m} onClick={() => setInvertMode(m)} className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-all ${invertMode === m ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}>{tr(`tools.settings.invert-colors.modes.${m}`, INVERT_MODE_LABELS[m])}</button>
                          ))}
                    </div>
                    <p className="text-xs text-surface-500 mt-2">
                      {tool.id === 'grayscale' ? tr(`tools.settings.grayscale.methodHint.${grayscaleMethod}`, '') : tr(`tools.settings.invert-colors.modeHint.${invertMode}`, '')}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr(`tools.settings.${tool.id}.resolution`, 'Output resolution')}</p>
                    <div className="flex gap-2">
                      {RASTER_DPI_CHOICES.map((d) => (
                        <button key={d} type="button" aria-pressed={rasterDpi === d} onClick={() => setRasterDpi(d)} className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium transition-all ${rasterDpi === d ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}>{tr(`tools.settings.${tool.id}.dpi${d}`, RASTER_DPI_LABELS[d])}</button>
                      ))}
                    </div>
                    <p className="text-xs text-surface-500 mt-2">{tr(`tools.settings.${tool.id}.resolutionHint`, 'Higher resolution gives sharper pages but a larger file.')}</p>
                  </div>
                  <div data-preview={tool.id}>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr(`tools.settings.${tool.id}.preview`, 'Preview of page 1')}</p>
                    {rasterPreview && typeof rasterPreview === 'object' ? (
                      <div className="grid grid-cols-2 gap-3">
                        <figure className="min-w-0">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={rasterPreview.before} alt="" className="w-full rounded-lg border border-surface-700/50 bg-white" />
                          <figcaption className="text-xs text-surface-400 mt-1 text-center">{tr(`tools.settings.${tool.id}.before`, 'Original')}</figcaption>
                        </figure>
                        <figure className="min-w-0">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={rasterPreview.after} alt="" className="w-full rounded-lg border border-surface-700/50 bg-white" />
                          <figcaption className="text-xs text-surface-400 mt-1 text-center">{tr(`tools.settings.${tool.id}.after`, tool.id === 'grayscale' ? 'Grayscale' : 'Result')}</figcaption>
                        </figure>
                      </div>
                    ) : (
                      <p className="text-xs text-surface-500">
                        {rasterPreview === 'failed'
                          ? tr(`tools.settings.${tool.id}.previewFailed`, 'Preview unavailable for this file.')
                          : tr(`tools.settings.${tool.id}.previewLoading`, 'Rendering preview…')}
                      </p>
                    )}
                  </div>
                  {isProcessing && rasterProgress && (
                    <p className="text-xs text-primary-300" aria-live="polite">
                      {tr(`tools.settings.${tool.id}.progress`, 'Processing page {done} of {total}…').replace('{done}', String(rasterProgress.done)).replace('{total}', String(rasterProgress.total))}
                    </p>
                  )}
                  <p className="text-xs text-surface-500">
                    {tool.id === 'grayscale'
                      ? tr('tools.settings.grayscale.note', 'Every page becomes a grayscale image at the chosen resolution. The original text stays selectable and searchable underneath and links keep working; form fields and comments are flattened into the image.')
                      : tr('tools.settings.invert-colors.note', 'Every page becomes an image at the chosen resolution. The original text stays selectable and searchable underneath and links keep working; form fields and comments are flattened into the image.')}
                  </p>
                </div>
              )}

              {/* Fill & Sign */}
              {tool.id === 'fill-sign' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.fillSign.signature', 'Signature')}</p>
                  <div className="flex gap-2 mb-3">
                    {['Draw', 'Type', 'Upload Image'].map((type) => (
                      <button key={type} className={`flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-all ${type === 'Draw' ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}>{type}</button>
                    ))}
                  </div>
                  <div className="h-24 rounded-lg border-2 border-dashed border-surface-600/50 flex items-center justify-center text-surface-500 text-sm">
                    Draw or type your signature here (stub)
                  </div>
                </div>
              )}

              {/* Validate profile */}
              {tool.id === 'validate' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50">
                  <p className="text-sm font-medium text-surface-200 mb-3">{tr('tools.validate.profile', 'Validation profile')}</p>
                  <div className="flex flex-wrap gap-2">
                    {['PDF Structure', 'PDF/A-1b', 'PDF/A-2b', 'PDF/X-4', 'WCAG 2.1'].map((p) => (
                      <button key={p} className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${p === 'PDF Structure' ? 'bg-primary-500/20 border border-primary-500/40 text-primary-300' : 'bg-surface-700/30 border border-surface-600/30 text-surface-400 hover:bg-surface-700/50'}`}>{p}</button>
                    ))}
                  </div>
                </div>
              )}

              {/* Certificate signing */}
              {tool.id === 'certificate' && (
                <div className="p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 space-y-4">
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.certificate.file', 'Certificate File (.pfx / .p12)')}</p>
                    <label className="block cursor-pointer">
                      <div className="h-16 rounded-lg border-2 border-dashed border-surface-600/50 flex items-center justify-center text-surface-500 text-sm hover:border-primary-500/30 transition-colors">
                        {certificateFile ? certificateFile.name : tr('tools.certificate.drop', 'Click or drop your certificate file here')}
                      </div>
                      <input
                        type="file"
                        accept=".pfx,.p12"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            setCertificateFile(file);
                          }
                        }}
                        className="hidden"
                      />
                    </label>
                    {certificateFile && (
                      <button
                        type="button"
                        onClick={() => setCertificateFile(null)}
                        className="mt-2 text-xs text-error-400 hover:text-error-300 transition-colors"
                      >
                        {tr('tools.certificate.remove', 'Remove certificate')}
                      </button>
                    )}
                  </div>
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.certificate.password', 'Certificate Password')}</p>
                    <input
                      type="password"
                      value={certificatePassword}
                      onChange={(e) => setCertificatePassword(e.target.value)}
                      placeholder={tr('tools.certificate.passwordPlaceholder', 'Enter certificate password')}
                      className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                    />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.certificate.reason', 'Reason for Signing (Optional)')}</p>
                    <input
                      type="text"
                      value={certificateReason}
                      onChange={(e) => setCertificateReason(e.target.value)}
                      placeholder={tr('tools.certificate.reasonPlaceholder', 'e.g. Document approval')}
                      className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                    />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-surface-200 mb-2">{tr('tools.certificate.location', 'Location (Optional)')}</p>
                    <input
                      type="text"
                      value={certificateLocation}
                      onChange={(e) => setCertificateLocation(e.target.value)}
                      placeholder={tr('tools.certificate.locationPlaceholder', 'e.g. City, Country')}
                      className="w-full px-4 py-2.5 rounded-lg bg-surface-900/50 border border-surface-600/50 text-surface-200 placeholder-surface-500 text-sm focus:outline-none focus:border-primary-500/50 focus:ring-1 focus:ring-primary-500/25 transition-all"
                    />
                  </div>
                  <div className="pt-3 border-t border-surface-700/50">
                    <p className="text-xs text-info-400/80">
                      ℹ️ {tr('tools.certificate.note', "Your PDF is signed in your browser with the private key of your certificate (PKCS#7 detached signature, SHA-256). Viewers such as Adobe Acrobat validate it and show any later change to the document. A self-signed or untrusted certificate is shown as 'unknown trust' until the recipient trusts it; no timestamp (TSA) is added.")}
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Error message */}
          {errorBanner}

          {/* Action Button */}
          {files.length > 0 && (
            <div className="animate-fade-in">
              <button
                onClick={handleProcess}
                disabled={
                  isProcessing ||
                  (config.acceptMultiple && tool.id !== 'images-to-pdf' && files.length < 2) ||
                  (tool.id === 'images-to-pdf' && files.length < 1) ||
                  (tool.id === 'split' && !pageRange.trim()) ||
                  (tool.id === 'split-by-size' && files.length === 0) ||
                  (tool.id === 'split-by-bookmarks' && (!bookmarkInfo || !bookmarkInfo.hasBookmarks)) ||
                  ((tool.id === 'delete-pages' || tool.id === 'extract-pages') && !pageRange.trim()) ||
                  (tool.id === 'reorder' && (!totalPages || pageOrder.length === 0)) ||
                  (tool.id === 'rotate' && (!totalPages || Object.keys(pageRotations).length === 0))
                }
                className={`
                  w-full btn-primary btn-lg font-semibold justify-center
                  ${isProcessing ? 'opacity-75 cursor-wait' : ''}
                  ${(config.acceptMultiple && tool.id !== 'images-to-pdf' && files.length < 2) || (tool.id === 'images-to-pdf' && files.length < 1) || (tool.id === 'split' && !pageRange.trim()) || (tool.id === 'split-by-size' && files.length === 0) || ((tool.id === 'delete-pages' || tool.id === 'extract-pages') && !pageRange.trim()) || (tool.id === 'reorder' && (!totalPages || pageOrder.length === 0)) || (tool.id === 'rotate' && (!totalPages || Object.keys(pageRotations).length === 0)) ? 'opacity-50 cursor-not-allowed' : ''}
                `}
              >
                {isProcessing ? (
                  <>
                    <div className="spinner-sm" />
                    {tr('tools.view.processing', 'Processing...')}
                  </>
                ) : (
                  <>
                    {tool.icon}
                    {tr(`tools.view.${tool.id}.actionLabel`, config.actionLabel)}
                  </>
                )}
              </button>
              {config.acceptMultiple && tool.id !== 'images-to-pdf' && files.length < 2 && (
                <p className="text-xs text-surface-500 text-center mt-2">
                  {tr('tools.view.validation.atLeast2Files', 'Please add at least 2 files')}
                </p>
              )}
              {tool.id === 'images-to-pdf' && files.length < 1 && (
                <p className="text-xs text-surface-500 text-center mt-2">
                  {tr('tools.view.validation.atLeast1Image', 'Please add at least 1 image file')}
                </p>
              )}
              {tool.id === 'split' && !pageRange.trim() && (
                <p className="text-xs text-surface-500 text-center mt-2">
                  {tr('tools.view.validation.enterPageRanges', 'Please enter page ranges (e.g., "1-3, 5, 8-10")')}
                </p>
              )}
              {(tool.id === 'delete-pages' || tool.id === 'extract-pages') && !pageRange.trim() && (
                <p className="text-xs text-surface-500 text-center mt-2">
                  {tool.id === 'delete-pages' 
                    ? tr('tools.view.validation.selectPagesDelete', 'Please select pages to delete')
                    : tr('tools.view.validation.selectPagesExtract', 'Please select pages to extract')}
                </p>
              )}
            </div>
          )}

          {/* Tool Info Section */}
          {files.length > 0 && <ToolInfo tool={tool} />}
        </>
      )}

      {/* Signature Pad Modal */}
      {tool.id === 'sign' && isSignaturePadOpen && (
        <SignaturePad
          isOpen={isSignaturePadOpen}
          onClose={() => setIsSignaturePadOpen(false)}
          onSave={(dataUrl) => {
            setSignatureData(dataUrl);
            setIsSignaturePadOpen(false);
            // Automatically open position selector after saving signature
            if (files.length > 0) {
              setTimeout(() => {
                setIsPositionSelectorOpen(true);
              }, 100);
            }
          }}
          position={{ x: signatureX, y: signatureY }}
          pageWidth={800}
          pageHeight={1000}
          zoom={1}
        />
      )}

      {/* Signature Position Selector */}
      {tool.id === 'sign' && isPositionSelectorOpen && files.length > 0 && (
        <SignaturePositionSelector
          isOpen={isPositionSelectorOpen}
          onClose={() => setIsPositionSelectorOpen(false)}
          pdfFile={files[0]}
          signatureData={
            signatureType === 'type'
              ? typedSignaturePreviewDataUrl(typedSignature, Math.max(8, Math.min(72, signatureFontSize)))
              : signatureData
          }
          signatureType={signatureType}
          onPositionSelected={(pageNumber, x, y, widthPts, heightPts) => {
            setSignaturePage(pageNumber);
            setSignatureX(x);
            setSignatureY(y);
            if (widthPts && heightPts) {
              setSignatureWidthPts(Math.max(40, Math.min(1000, Math.round(widthPts))));
              setSignatureHeightPts(Math.max(20, Math.min(600, Math.round(heightPts))));
            }
            setIsPositionSelectorOpen(false);
          }}
        />
      )}

      {/* Redact Selector */}
      {tool.id === 'redact' && isRedactSelectorOpen && files.length > 0 && (
        <RedactSelector
          isOpen={isRedactSelectorOpen}
          onClose={() => setIsRedactSelectorOpen(false)}
          pdfFile={files[0]}
          initialRedactions={redactions}
          onRedactionsSelected={(newRedactions) => {
            setRedactions(newRedactions);
            setIsRedactSelectorOpen(false);
          }}
        />
      )}

      {/* Watermark Preview */}
      {tool.id === 'add-watermark' && isWatermarkPreviewOpen && files.length > 0 && (
        <WatermarkPreview
          isOpen={isWatermarkPreviewOpen}
          onClose={() => setIsWatermarkPreviewOpen(false)}
          pdfFile={files[0]}
          watermarks={watermarks}
          onWatermarksUpdate={setWatermarks}
        />
      )}
    </div>
  );
}
