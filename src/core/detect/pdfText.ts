import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { extractTokensFromSpans } from './lineGrouper';
import type { RawSpan, Token } from '../types';

// Bundle the pdf.js worker via Vite so GitHub Pages subpath hosting works seamlessly.
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

export interface PdfExtractResult {
  tokens: Token[];
  textItemCount: number;
}

/**
 * Extract selectable text spans from a PDF page and convert PDF coordinates
 * (origin bottom-left, points) into canvas pixel coordinates (origin top-left).
 */
export async function extractPdfPageTokens(
  page: pdfjsLib.PDFPageProxy,
  pageIndex: number,
  viewport: pdfjsLib.PageViewport
): Promise<PdfExtractResult> {
  const textContent = await page.getTextContent({ includeMarkedContent: false });
  const styles = textContent.styles ?? {};
  const spans: RawSpan[] = [];
  let textItemCount = 0;

  for (const item of textContent.items) {
    if (!('str' in item)) continue;
    const textItem = item as TextItem;
    const str = textItem.str;
    if (!str || !str.trim()) continue;
    textItemCount += 1;

    // Multiply page viewport transform by item's text matrix [a,b,c,d,e,f]
    const tx = pdfjsLib.Util.transform(viewport.transform, textItem.transform);

    // Derive font height in canvas pixels from transform matrix
    const scaleX = Math.hypot(tx[0], tx[1]);
    const scaleY = Math.hypot(tx[2], tx[3]);
    const fontHeight = Math.max(4, scaleY || Math.abs(textItem.height * viewport.scale));

    const width = Math.max(
      2,
      Math.abs(textItem.width * viewport.scale) || str.length * fontHeight * 0.55
    );

    // pdf.js text baseline sits near bottom of glyph; top is roughly y - ascent
    const x = tx[4];
    const baselineY = tx[5];
    const ascent = fontHeight * 0.85;
    const descent = fontHeight * 0.22;
    const y = baselineY - ascent;
    const height = ascent + descent;

    const style = styles[textItem.fontName];
    const fontFamilyRaw = style?.fontFamily ?? textItem.fontName ?? '';
    const fontBold = /bold|heavy|black|medi|semibold|demi|bd\b/i.test(
      `${textItem.fontName} ${fontFamilyRaw}`
    );

    spans.push({
      text: str,
      bbox: {
        x: Math.max(0, x),
        y: Math.max(0, y),
        width: Math.max(scaleX > 0 ? 1 : width, width),
        height,
      },
      confidence: 1,
      fontBold,
      fontFamily: style?.fontFamily || undefined,
      fontSize: fontHeight,
      baselineY,
    });
  }

  return {
    tokens: extractTokensFromSpans(spans, pageIndex, 'pdf-text'),
    textItemCount,
  };
}

export { pdfjsLib };
