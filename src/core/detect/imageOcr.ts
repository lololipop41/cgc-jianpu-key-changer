import type { Worker } from 'tesseract.js';
import { extractTokensFromSpans } from './lineGrouper';
import type { DetectorContext, PageDetector } from './types';
import type { RawSpan, Token } from '../types';

let cachedWorkerPromise: Promise<Worker> | null = null;
let currentProgressCallback: ((p: number, status: string) => void) | null = null;

async function getOcrWorker(
  onProgress?: (p: number, status: string) => void
): Promise<Worker> {
  currentProgressCallback = onProgress ?? null;

  if (!cachedWorkerPromise) {
    cachedWorkerPromise = (async () => {
      const { createWorker, OEM, PSM } = await import('tesseract.js');
      const worker = await createWorker('eng', OEM.LSTM_ONLY, {
        logger: (m) => {
          if (currentProgressCallback) {
            currentProgressCallback(m.progress ?? 0, m.status ?? 'ocr');
          }
        },
      });

      // Sparse text mode works far better for sheet music with scattered chords & key labels.
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SPARSE_TEXT,
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });

      return worker;
    })().catch((err) => {
      cachedWorkerPromise = null;
      throw err;
    });
  }

  return cachedWorkerPromise;
}

export async function terminateOcrWorker(): Promise<void> {
  if (!cachedWorkerPromise) return;
  const worker = await cachedWorkerPromise;
  await worker.terminate();
  cachedWorkerPromise = null;
}

/**
 * Preprocess an image copy for better OCR accuracy on small chords & key labels:
 * - Upscale smaller images so glyphs are at least ~1800px wide (capped at 3600px)
 * - Convert to grayscale with gentle contrast stretching
 * Never modifies the original sourceCanvas used for export.
 */
function preprocessCanvasForOcr(source: HTMLCanvasElement): {
  canvas: HTMLCanvasElement;
  scale: number;
} {
  const minTargetWidth = 1800;
  const maxWidth = 3600;
  let scale = 1;

  if (source.width < minTargetWidth) {
    scale = Math.min(2.5, minTargetWidth / Math.max(1, source.width));
  } else if (source.width > maxWidth) {
    scale = maxWidth / source.width;
  }

  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { canvas: source, scale: 1 };

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);

  const imageData = ctx.getImageData(0, 0, w, h);
  const d = imageData.data;

  // Quick luminance min/max sampling for contrast stretch
  let minLum = 255;
  let maxLum = 0;
  const sampleStep = Math.max(4, Math.floor(d.length / 40000) * 4);
  for (let i = 0; i < d.length; i += sampleStep) {
    const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
  }

  const range = Math.max(40, maxLum - minLum);
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    // Gentle grayscale stretch preserves anti-aliased strokes on thin letters like "F"
    let v = ((lum - minLum) / range) * 255;
    if (v > 235) v = 255;
    else v = Math.max(0, Math.min(255, v));
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = 255;
  }

  ctx.putImageData(imageData, 0, 0);
  return { canvas, scale };
}

/**
 * Normalize common OCR confusions inside likely key labels or chords before grouping
 * (e.g. "l=C" or "|=C" -> "1=C", "1—C" -> "1=C", stray barlines/dots like "|F" -> "F").
 */
function cleanOcrWord(raw: string): string {
  return raw
    .trim()
    .replace(/^[lI|](?==[A-Ga-g])/, '1')
    .replace(/^1[—–-](?=[A-Ga-g])/, '1=')
    .replace(/^[|‖•·,.;:]+(?=[A-Ga-g16])/, '')
    .replace(/[|‖•·,.;:]+$/, '');
}

export class TesseractOcrDetector implements PageDetector {
  readonly id = 'ocr' as const;

  async detect(ctx: DetectorContext): Promise<Token[]> {
    ctx.onProgress?.({
      stage: 'ocr',
      progress: 0.05,
      message: 'Preparing OCR engine (first image loads language pack once)…',
    });

    const { canvas: prepCanvas, scale } = preprocessCanvasForOcr(ctx.sourceCanvas);

    const worker = await getOcrWorker((p, status) => {
      const label =
        status === 'recognizing text'
          ? `Reading page ${ctx.pageIndex + 1} (${Math.round(p * 100)}%)…`
          : `Loading OCR: ${status} (${Math.round(p * 100)}%)…`;
      ctx.onProgress?.({
        stage: 'ocr',
        progress: p,
        message: label,
      });
    });

    const result = await worker.recognize(prepCanvas, {}, { blocks: true });
    currentProgressCallback = null;

    const spans: RawSpan[] = [];
    const blocks = result.data.blocks ?? [];

    for (const block of blocks) {
      for (const paragraph of block.paragraphs) {
        for (const line of paragraph.lines) {
          for (const word of line.words) {
            const text = cleanOcrWord(word.text);
            if (!text) continue;

            const x = word.bbox.x0 / scale;
            const y = word.bbox.y0 / scale;
            const width = Math.max(1, (word.bbox.x1 - word.bbox.x0) / scale);
            const height = Math.max(1, (word.bbox.y1 - word.bbox.y0) / scale);

            spans.push({
              text,
              bbox: { x, y, width, height },
              confidence: Math.max(0, Math.min(1, (word.confidence ?? 0) / 100)),
            });
          }
        }
      }
    }

    return extractTokensFromSpans(spans, ctx.pageIndex, 'ocr');
  }
}

export const defaultOcrDetector = new TesseractOcrDetector();
