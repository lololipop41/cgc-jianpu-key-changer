import { PDFDocument } from 'pdf-lib';
import type { NormalizedPage, TranspositionOptions } from '../types';
import { createFullResPatchedCanvas } from './patcher';

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function sanitizeFilenameBase(originalName: string): string {
  return originalName.replace(/\.[^.]+$/, '').replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'score';
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/jpeg' | 'image/png',
  quality = 0.94
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error(`Failed to encode canvas as ${mimeType}`));
      },
      mimeType,
      quality
    );
  });
}

export async function exportPageAsJpg(
  page: NormalizedPage,
  transposition: TranspositionOptions,
  filenameBase: string,
  targetKeyLabel?: string,
  quality = 0.94
): Promise<void> {
  const canvas = createFullResPatchedCanvas(page, transposition);
  const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
  const keySuffix = targetKeyLabel ? `_key-${targetKeyLabel.replace(/[#]/g, 's')}` : '';
  const pageSuffix = `_p${page.index + 1}`;
  triggerDownload(blob, `${filenameBase}${keySuffix}${pageSuffix}.jpg`);
}

export async function exportAllPagesAsJpg(
  pages: NormalizedPage[],
  transposition: TranspositionOptions,
  filenameBase: string,
  targetKeyLabel?: string,
  quality = 0.94
): Promise<void> {
  for (const page of pages) {
    await exportPageAsJpg(page, transposition, filenameBase, targetKeyLabel, quality);
    // Tiny delay so browsers don't coalesce multiple downloads
    if (pages.length > 1) {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

export async function exportPagesAsPdf(
  pages: NormalizedPage[],
  transposition: TranspositionOptions,
  filenameBase: string,
  targetKeyLabel?: string
): Promise<void> {
  const pdfDoc = await PDFDocument.create();

  for (const page of pages) {
    const canvas = createFullResPatchedCanvas(page, transposition);
    // Use lossless PNG for crisp sheet music lines & text inside the exported PDF
    const pngBlob = await canvasToBlob(canvas, 'image/png', 1);
    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
    const embeddedImage = await pdfDoc.embedPng(pngBytes);

    // Preserve original PDF point dimensions when available (otherwise 72pt/in equivalent)
    const pdfScale = page.pdfScale ?? 1;
    const pageWidth = page.width / pdfScale;
    const pageHeight = page.height / pdfScale;

    const pdfPage = pdfDoc.addPage([pageWidth, pageHeight]);
    pdfPage.drawImage(embeddedImage, {
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
    });
  }

  const pdfBytes = await pdfDoc.save();
  const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
  const keySuffix = targetKeyLabel ? `_key-${targetKeyLabel.replace(/[#]/g, 's')}` : '';
  triggerDownload(blob, `${filenameBase}${keySuffix}.pdf`);
}
