import type { DetectionProgress, NormalizedPage, Token } from '../types';
import { defaultHybridDetector } from './hybridDetector';
import { extractPdfPageTokens, pdfjsLib } from './pdfText';
import type { PageDetector } from './types';

export interface LoadScoreOptions {
  /** Override the OCR detector (defaults to HybridOcrDetector: Vision + Gemini + Tesseract fallback) */
  ocrDetector?: PageDetector;
  /** Force OCR even if a PDF contains selectable text */
  forceOcr?: boolean;
  /** Run an extra Chinese OCR (chi_sim) pass on the header to auto-detect labels like （G原调） / （F调） */
  includeChineseKeys?: boolean;
  /** Minimum OCR confidence threshold in range 0..1 (default 0.35) */
  minConfidence?: number;
  /** Optional Cloudflare Worker proxy URL for Cloud Vision + Gemini Flash hybrid detection */
  proxyUrl?: string;
  /** Max render DPI scale for PDF pages (default 2.5 -> crisp ~180 DPI) */
  pdfRenderScale?: number;
  /** Limit max canvas edge for very large PDF pages to protect memory */
  maxPdfCanvasEdge?: number;
  onProgress?: (progress: DetectionProgress) => void;
}

const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

export function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

export function isImageFile(file: File): boolean {
  return (
    IMAGE_MIME_TYPES.has(file.type.toLowerCase()) ||
    /\.(jpe?g|png|webp)$/i.test(file.name)
  );
}

async function loadImageToCanvas(file: File): Promise<HTMLCanvasElement> {
  let width: number;
  let height: number;
  let drawable: ImageBitmap | HTMLImageElement;
  let cleanup: () => void = () => {};

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: 'from-image',
      });
      width = bitmap.width;
      height = bitmap.height;
      drawable = bitmap;
      cleanup = () => bitmap.close();
    } catch {
      const loaded = await loadHtmlImage(file);
      width = loaded.img.naturalWidth;
      height = loaded.img.naturalHeight;
      drawable = loaded.img;
      cleanup = loaded.cleanup;
    }
  } else {
    const loaded = await loadHtmlImage(file);
    width = loaded.img.naturalWidth;
    height = loaded.img.naturalHeight;
    drawable = loaded.img;
    cleanup = loaded.cleanup;
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    cleanup();
    throw new Error('Could not initialize 2D canvas context for image.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(drawable, 0, 0, canvas.width, canvas.height);
  cleanup();

  return canvas;
}

function loadHtmlImage(
  file: File
): Promise<{ img: HTMLImageElement; cleanup: () => void }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, cleanup: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode uploaded image file.'));
    };
    img.src = url;
  });
}

async function loadPdfScore(
  file: File,
  options: LoadScoreOptions
): Promise<NormalizedPage[]> {
  const ocrDetector = options.ocrDetector ?? defaultHybridDetector;
  const baseScale = options.pdfRenderScale ?? 2.5;
  const maxEdge = options.maxPdfCanvasEdge ?? 3200;

  options.onProgress?.({
    stage: 'loading',
    pageIndex: 0,
    totalPages: 1,
    progress: 0.05,
    message: 'Opening PDF document…',
  });

  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdfDoc = await loadingTask.promise;
  const totalPages = pdfDoc.numPages;
  const pages: NormalizedPage[] = [];

  for (let p = 1; p <= totalPages; p += 1) {
    const pageIndex = p - 1;
    const page = await pdfDoc.getPage(p);

    const baseViewport = page.getViewport({ scale: 1 });
    const maxScaleForEdge = maxEdge / Math.max(baseViewport.width, baseViewport.height, 1);
    const renderScale = Math.max(1, Math.min(baseScale, maxScaleForEdge));
    const viewport = page.getViewport({ scale: renderScale });

    options.onProgress?.({
      stage: 'rendering',
      pageIndex,
      totalPages,
      progress: (pageIndex + 0.2) / totalPages,
      message: `Rendering PDF page ${p} of ${totalPages}…`,
    });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize canvas context for PDF rendering.');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvas,
      canvasContext: ctx,
      viewport,
    }).promise;

    let tokens: Token[] = [];
    let method: 'pdf-text' | 'ocr' = 'pdf-text';
    let detectorLabel: string | undefined;

    if (!options.forceOcr) {
      options.onProgress?.({
        stage: 'extracting',
        pageIndex,
        totalPages,
        progress: (pageIndex + 0.5) / totalPages,
        message: `Extracting text & chords from page ${p} of ${totalPages}…`,
      });

      const extracted = await extractPdfPageTokens(page, pageIndex, viewport);
      tokens = extracted.tokens;
      detectorLabel = 'PDF text mode';

      // Automatic fallback: scanned/image-only PDF pages have no selectable text
      if (extracted.textItemCount < 3 || tokens.length === 0) {
        method = 'ocr';
      }
    } else {
      method = 'ocr';
    }

    if (method === 'ocr') {
      tokens = await ocrDetector.detect({
        pageIndex,
        width: canvas.width,
        height: canvas.height,
        sourceCanvas: canvas,
        includeChineseKeys: options.includeChineseKeys,
        minConfidence: options.minConfidence,
        proxyUrl: options.proxyUrl,
        onEngineUsed: (label) => {
          detectorLabel = label;
        },
        onProgress: (info) => {
          options.onProgress?.({
            stage: 'ocr',
            pageIndex,
            totalPages,
            progress: (pageIndex + 0.5 + (info.progress ?? 0) * 0.5) / totalPages,
            message: info.message ?? `Scanning page ${p} of ${totalPages} with OCR…`,
          });
        },
      });
    }

    pages.push({
      index: pageIndex,
      width: canvas.width,
      height: canvas.height,
      sourceCanvas: canvas,
      method,
      detectorLabel,
      tokens,
      pdfScale: renderScale,
    });
  }

  options.onProgress?.({
    stage: 'done',
    pageIndex: totalPages - 1,
    totalPages,
    progress: 1,
    message: 'Detection complete.',
  });

  return pages;
}

async function loadImageScore(
  file: File,
  options: LoadScoreOptions
): Promise<NormalizedPage[]> {
  const ocrDetector = options.ocrDetector ?? defaultHybridDetector;

  options.onProgress?.({
    stage: 'loading',
    pageIndex: 0,
    totalPages: 1,
    progress: 0.08,
    message: 'Loading image…',
  });

  const canvas = await loadImageToCanvas(file);
  let detectorLabel: string | undefined;

  const tokens = await ocrDetector.detect({
    pageIndex: 0,
    width: canvas.width,
    height: canvas.height,
    sourceCanvas: canvas,
    includeChineseKeys: options.includeChineseKeys,
    minConfidence: options.minConfidence,
    proxyUrl: options.proxyUrl,
    onEngineUsed: (label) => {
      detectorLabel = label;
    },
    onProgress: (info) => {
      options.onProgress?.({
        stage: 'ocr',
        pageIndex: 0,
        totalPages: 1,
        progress: 0.1 + (info.progress ?? 0) * 0.88,
        message: info.message ?? 'Scanning image with OCR…',
      });
    },
  });

  options.onProgress?.({
    stage: 'done',
    pageIndex: 0,
    totalPages: 1,
    progress: 1,
    message: 'Detection complete.',
  });

  return [
    {
      index: 0,
      width: canvas.width,
      height: canvas.height,
      sourceCanvas: canvas,
      method: 'ocr',
      detectorLabel,
      tokens,
    },
  ];
}

/**
 * Load a PDF, JPG, or PNG sheet music file into normalized pages with detected
 * key signatures and chord symbols.
 */
export async function loadScoreFile(
  file: File,
  options: LoadScoreOptions = {}
): Promise<NormalizedPage[]> {
  if (isPdfFile(file)) {
    return loadPdfScore(file, options);
  }
  if (isImageFile(file)) {
    return loadImageScore(file, options);
  }
  throw new Error('Unsupported file format. Please upload a PDF, JPG, or PNG file.');
}
