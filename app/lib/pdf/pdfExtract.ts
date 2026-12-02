import type { PDFDocumentProxy } from 'pdfjs-dist';
import { getPdfjs } from './pdfjsLoader';
import { extractPageItems, type ExtractOptions, type TextDirection } from './textLayout';

/**
 * One text run of a page, positioned on the DISPLAYED page (page.getViewport({scale:1}):
 * /Rotate and the MediaBox/CropBox origin are applied), normalised to 0-1.
 *
 * Contract relied on by EditableTextLayer / UploadArea / exportPdf:
 *  - `x`: left edge of the run / page width (0 = left edge).
 *  - `y`: BASELINE of the run / page height (0 = top edge, grows downwards). The editor
 *    places the overlay box at `y - 0.8 * fontSize` and exportPdf converts back with
 *    `pageHeight - y * pageHeight`.
 *  - `width`: advance width / page width; `height` = fontSize / page height.
 *  - `fontSize`: points in displayed space (magnitude of the transformed matrix, so rotated
 *    text keeps its real size instead of ~0).
 *  - `id`: `text-<page>-<index in textContent.items>`, stable across calls.
 */
export interface ExtractedText {
  id: string;
  text: string;
  x: number; // normalized 0-1
  y: number; // normalized 0-1
  width: number; // normalized
  height: number; // normalized
  fontSize: number;
  fontName: string;
  transform: number[];
  /** Reading direction reported by pdf.js. */
  direction?: TextDirection;
  /** Real font name (subset prefix stripped) when extracted with { resolveFonts: true }. */
  realFontName?: string;
  bold?: boolean;
  italic?: boolean;
}

export interface ExtractedImage {
  id: string;
  x: number; // normalized 0-1
  y: number; // normalized 0-1
  width: number; // normalized
  height: number; // normalized
  dataUrl: string;
  originalWidth: number;
  originalHeight: number;
}

/**
 * Extract all text items from a PDF page with positioning (see ExtractedText for the
 * coordinate contract). Whitespace-only items are dropped. Returns [] when the page
 * cannot be read (callers treat that as "no text").
 */
export async function extractTextFromPage(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  opts: ExtractOptions = {}
): Promise<ExtractedText[]> {
  try {
    const page = await pdfDoc.getPage(pageNumber);
    const { width: pageWidth, height: pageHeight, items } = await extractPageItems(page, {
      ...opts,
      keepWhitespace: false,
    });

    return items.map((item) => ({
      id: `text-${pageNumber}-${item.index}`,
      text: item.str,
      x: item.x / pageWidth,
      y: item.y / pageHeight,
      width: item.width / pageWidth,
      height: item.fontSize / pageHeight,
      fontSize: item.fontSize,
      fontName: item.fontName || 'Helvetica',
      transform: item.transform,
      direction: item.direction,
      ...(item.realFontName ? { realFontName: item.realFontName, bold: item.bold, italic: item.italic } : {}),
    }));
  } catch (err) {
    console.error('Error extracting text:', err);
    return [];
  }
}

/**
 * Extract images from a PDF page
 */
export async function extractImagesFromPage(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number
): Promise<ExtractedImage[]> {
  try {
    const { OPS } = await getPdfjs();
    const page = await pdfDoc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const operatorList = await page.getOperatorList();
    
    const images: ExtractedImage[] = [];
    let imageIndex = 0;
    
    // Look for image operations in the operator list
    for (let i = 0; i < operatorList.fnArray.length; i++) {
      const fn = operatorList.fnArray[i];
      
      // paintImageXObject operation
      if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
        try {
          // This is a simplified extraction - full implementation would need more work
          const args = operatorList.argsArray[i];
          
          // Create a placeholder for now
          // Full implementation would extract actual image data
          images.push({
            id: `image-${pageNumber}-${imageIndex}`,
            x: 0.1 + (imageIndex * 0.1),
            y: 0.1 + (imageIndex * 0.1),
            width: 0.3,
            height: 0.3,
            dataUrl: '', // Would contain actual image data
            originalWidth: 100,
            originalHeight: 100,
          });
          
          imageIndex++;
        } catch (err) {
          console.error('Error extracting individual image:', err);
        }
      }
    }
    
    return images;
  } catch (err) {
    console.error('Error extracting images:', err);
    return [];
  }
}

/**
 * Render page with text layer overlay for selection
 */
export async function getPageTextLayer(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  scale: number = 1
): Promise<{
  textContent: any;
  viewport: any;
}> {
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const textContent = await page.getTextContent();
  
  return {
    textContent,
    viewport,
  };
}
