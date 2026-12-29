import type { Worker } from 'tesseract.js';
import {
  extractChineseKeyTokensFromSpans,
  extractTokensFromSpans,
} from './lineGrouper';
import type { DetectorContext, PageDetector } from './types';
import type { BBox, RawSpan, Token } from '../types';

let cachedEngWorkerPromise: Promise<Worker> | null = null;
let cachedChiWorkerPromise: Promise<Worker> | null = null;
let currentProgressCallback: ((p: number, status: string) => void) | null = null;

async function getOcrWorker(
  lang: 'eng' | 'chi_sim',
  onProgress?: (p: number, status: string) => void
): Promise<Worker> {
  currentProgressCallback = onProgress ?? null;
  const existing = lang === 'chi_sim' ? cachedChiWorkerPromise : cachedEngWorkerPromise;

  if (!existing) {
    const promise = (async () => {
      const { createWorker, OEM, PSM } = await import('tesseract.js');
      const worker = await createWorker(lang, OEM.LSTM_ONLY, {
        logger: (m) => {
          if (currentProgressCallback) {
            currentProgressCallback(m.progress ?? 0, m.status ?? 'ocr');
          }
        },
      });

      // Sparse text works well for English chords; AUTO works much better for mixed Chinese titles.
      await worker.setParameters({
        tessedit_pageseg_mode: lang === 'chi_sim' ? PSM.AUTO : PSM.SPARSE_TEXT,
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });

      return worker;
    })().catch((err) => {
      if (lang === 'chi_sim') cachedChiWorkerPromise = null;
      else cachedEngWorkerPromise = null;
      throw err;
    });

    if (lang === 'chi_sim') cachedChiWorkerPromise = promise;
    else cachedEngWorkerPromise = promise;
    return promise;
  }

  return existing;
}

export async function terminateOcrWorker(): Promise<void> {
  if (cachedEngWorkerPromise) {
    const worker = await cachedEngWorkerPromise;
    await worker.terminate();
    cachedEngWorkerPromise = null;
  }
  if (cachedChiWorkerPromise) {
    const worker = await cachedChiWorkerPromise;
    await worker.terminate();
    cachedChiWorkerPromise = null;
  }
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
    .replace(/^[|‖•·,.;:§%$~‘’“”"'*`©®¥&]+(?=[A-Ga-g16])/, '')
    .replace(/[|‖•·,.;:]+$/, '');
}

const CHORD_WHITELIST = 'ABCDEFGabcdefg#b♯♭mMsudigajonlt0123456789/()[]-+°ø';

function boxesOverlap(a: BBox, b: BBox): boolean {
  const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (overlapX <= 0 || overlapY <= 0) return false;
  const inter = overlapX * overlapY;
  const minArea = Math.min(a.width * a.height, b.width * b.height);
  return minArea > 0 && inter / minArea > 0.25;
}

interface ChordBand {
  y0: number;
  y1: number;
  avgH: number;
}

/**
 * Group detected chords into horizontal Y-bands (rows with >= 2 chords).
 * Cropping each chord band cleanly removes barlines, Segno symbols, melody digits,
 * and lyrics so a second SINGLE_LINE OCR pass catches missed chords like "C", "C/D", "A/C#".
 */
function findChordBands(tokens: Token[], scale: number, prepHeight: number): ChordBand[] {
  const chords = tokens
    .filter((t) => t.kind === 'chord')
    .sort((a, b) => a.bbox.y + a.bbox.height / 2 - (b.bbox.y + b.bbox.height / 2));

  const groups: Token[][] = [];
  for (const ch of chords) {
    const cy = ch.bbox.y + ch.bbox.height / 2;
    const match = groups.find((g) => {
      const ref = g[g.length - 1];
      const refCy = ref.bbox.y + ref.bbox.height / 2;
      return Math.abs(cy - refCy) <= Math.max(ref.bbox.height, ch.bbox.height) * 0.7;
    });
    if (match) match.push(ch);
    else groups.push([ch]);
  }

  return groups
    .filter((g) => g.length >= 2)
    .map((g) => {
      const minY = Math.min(...g.map((t) => t.bbox.y)) * scale;
      const maxY = Math.max(...g.map((t) => t.bbox.y + t.bbox.height)) * scale;
      const avgH = (g.reduce((s, t) => s + t.bbox.height, 0) / g.length) * scale;
      const padTop = Math.max(6, avgH * 0.45);
      const padBottom = Math.max(6, avgH * 0.45);
      return {
        y0: Math.max(0, Math.floor(minY - padTop)),
        y1: Math.min(prepHeight, Math.ceil(maxY + padBottom)),
        avgH,
      };
    });
}

function cropHorizontalBand(
  source: HTMLCanvasElement,
  y0: number,
  y1: number
): HTMLCanvasElement {
  const band = document.createElement('canvas');
  band.width = source.width;
  band.height = Math.max(1, y1 - y0);
  const ctx = band.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, band.width, band.height);
    ctx.drawImage(source, 0, y0, source.width, band.height, 0, 0, band.width, band.height);
  }
  return band;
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

    const { PSM } = await import('tesseract.js');
    const includeChinese = Boolean(ctx.includeChineseKeys);
    const minConfidence = Math.max(0.05, Math.min(0.95, ctx.minConfidence ?? 0.35));
    const pass1Weight = includeChinese ? 0.48 : 0.68;
    const worker = await getOcrWorker('eng', (p, status) => {
      const label =
        status === 'recognizing text'
          ? `Reading page ${ctx.pageIndex + 1} (${Math.round(p * 100)}%)…`
          : `Loading OCR: ${status} (${Math.round(p * 100)}%)…`;
      ctx.onProgress?.({
        stage: 'ocr',
        progress: 0.05 + p * pass1Weight,
        message: label,
      });
    });

    // Pass 1: Sparse text across the whole sheet
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SPARSE_TEXT,
      tessedit_char_whitelist: '',
      preserve_interword_spaces: '1',
      user_defined_dpi: '300',
    });

    const result = await worker.recognize(prepCanvas, {}, { blocks: true });
    currentProgressCallback = null;

    const spans: RawSpan[] = [];
    for (const block of result.data.blocks ?? []) {
      for (const paragraph of block.paragraphs) {
        for (const line of paragraph.lines) {
          for (const word of line.words) {
            const text = cleanOcrWord(word.text);
            if (!text) continue;

            spans.push({
              text,
              bbox: {
                x: word.bbox.x0 / scale,
                y: word.bbox.y0 / scale,
                width: Math.max(1, (word.bbox.x1 - word.bbox.x0) / scale),
                height: Math.max(1, (word.bbox.y1 - word.bbox.y0) / scale),
              },
              confidence: Math.max(0, Math.min(1, (word.confidence ?? 0) / 100)),
            });
          }
        }
      }
    }

    const pass1Tokens = extractTokensFromSpans(spans, ctx.pageIndex, 'ocr', {
      minConfidence,
    });
    const mergedTokens: Token[] = [...pass1Tokens];

    // Pass 2: Focused single-line OCR pass on each horizontal chord row to catch
    // isolated chords like "C", "F", "G" (even near Segno symbols) or slash chords like "A/C#".
    const bands = findChordBands(pass1Tokens, scale, prepCanvas.height);
    if (bands.length > 0) {
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
        tessedit_char_whitelist: CHORD_WHITELIST,
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });

      const pass2Start = 0.05 + pass1Weight;
      const pass2Span = includeChinese ? 0.2 : 0.25;

      for (let i = 0; i < bands.length; i += 1) {
        const band = bands[i];
        ctx.onProgress?.({
          stage: 'ocr',
          progress: pass2Start + ((i + 1) / bands.length) * pass2Span,
          message: `Double-checking chord row ${i + 1} of ${bands.length}…`,
        });

        const stripCanvas = cropHorizontalBand(prepCanvas, band.y0, band.y1);
        const stripRes = await worker.recognize(stripCanvas, {}, { blocks: true });

        const stripSpans: RawSpan[] = [];
        for (const block of stripRes.data.blocks ?? []) {
          for (const paragraph of block.paragraphs) {
            for (const line of paragraph.lines) {
              for (const word of line.words) {
                const text = cleanOcrWord(word.text);
                if (!text) continue;

                const candidateBBox: BBox = {
                  x: word.bbox.x0 / scale,
                  y: (band.y0 + word.bbox.y0) / scale,
                  width: Math.max(1, (word.bbox.x1 - word.bbox.x0) / scale),
                  height: Math.max(1, (word.bbox.y1 - word.bbox.y0) / scale),
                };

                // Skip stray tiny specks far smaller than real chords on this row
                if (candidateBBox.height < (band.avgH / scale) * 0.5) continue;

                stripSpans.push({
                  text,
                  bbox: candidateBBox,
                  confidence: Math.max(0, Math.min(1, (word.confidence ?? 0) / 100)),
                });
              }
            }
          }
        }

        // Group/merge adjacent fragments in Pass 2 so split slash chords like ["A/C", "#"] recover!
        const stripTokens = extractTokensFromSpans(stripSpans, ctx.pageIndex, 'ocr', {
          minConfidence,
        });

        for (const candidate of stripTokens) {
          if (candidate.kind !== 'chord') continue;
          // Skip if Pass 1 already detected a token at this position
          if (mergedTokens.some((t) => boxesOverlap(t.bbox, candidate.bbox))) continue;
          mergedTokens.push(candidate);
        }
      }

      // Restore default sparse parameters for subsequent uploads
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SPARSE_TEXT,
        tessedit_char_whitelist: '',
        preserve_interword_spaces: '1',
      });
    }

    // Pass 3 (Optional): Chinese OCR (chi_sim) on the top 32% header strip
    // to automatically detect Chinese key labels like （G原调）, （F调）, and 原调G.
    if (includeChinese) {
      const pass3Start = 0.73;
      const chiWorker = await getOcrWorker('chi_sim', (p, status) => {
        const label =
          status === 'recognizing text'
            ? `Scanning Chinese title keys (${Math.round(p * 100)}%)…`
            : `Loading Chinese OCR pack (once): ${status} (${Math.round(p * 100)}%)…`;
        ctx.onProgress?.({
          stage: 'ocr',
          progress: pass3Start + p * 0.25,
          message: label,
        });
      });

      await chiWorker.setParameters({
        tessedit_pageseg_mode: PSM.AUTO,
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });

      const headerHeight = Math.max(1, Math.round(prepCanvas.height * 0.32));
      const headerCanvas = cropHorizontalBand(prepCanvas, 0, headerHeight);
      const chiRes = await chiWorker.recognize(headerCanvas, {}, { blocks: true });
      currentProgressCallback = null;

      const chiSpans: RawSpan[] = [];
      for (const block of chiRes.data.blocks ?? []) {
        for (const paragraph of block.paragraphs) {
          for (const line of paragraph.lines) {
            for (const word of line.words) {
              const raw = word.text.trim();
              if (!raw) continue;
              const symbols = word.symbols?.map((sym) => ({
                text: sym.text,
                bbox: {
                  x: sym.bbox.x0 / scale,
                  y: sym.bbox.y0 / scale,
                  width: Math.max(1, (sym.bbox.x1 - sym.bbox.x0) / scale),
                  height: Math.max(1, (sym.bbox.y1 - sym.bbox.y0) / scale),
                },
              }));
              chiSpans.push({
                text: raw,
                bbox: {
                  x: word.bbox.x0 / scale,
                  y: word.bbox.y0 / scale,
                  width: Math.max(1, (word.bbox.x1 - word.bbox.x0) / scale),
                  height: Math.max(1, (word.bbox.y1 - word.bbox.y0) / scale),
                },
                confidence: Math.max(0, Math.min(1, (word.confidence ?? 0) / 100)),
                symbols,
              });
            }
          }
        }
      }

      // Compute a reference body height (preferring a small key label, falling back to median chord height)
      const refKey = mergedTokens.find((t) => t.kind === 'key');
      const sortedHeights = mergedTokens.map((t) => t.bbox.height).sort((a, b) => a - b);
      const medianHeight =
        sortedHeights.length > 0 ? sortedHeights[Math.floor(sortedHeights.length / 2)] : undefined;
      const chiKeys = extractChineseKeyTokensFromSpans(
        chiSpans,
        ctx.pageIndex,
        refKey?.bbox.height ?? medianHeight,
        { minConfidence }
      );

      // Replace any shorter overlapping Pass 1 hit (e.g. a lone "G" inside "（G原调）")
      // so the full title key label is changed together in title size and format.
      for (const keyTok of chiKeys) {
        const overlappingIndices: number[] = [];
        for (let i = 0; i < mergedTokens.length; i += 1) {
          if (boxesOverlap(mergedTokens[i].bbox, keyTok.bbox)) {
            overlappingIndices.push(i);
          }
        }

        const shouldReplace =
          overlappingIndices.length > 0 &&
          overlappingIndices.every((idx) => {
            const existing = mergedTokens[idx];
            return (
              existing.kind !== 'key' ||
              !/[\u4e00-\u9fa5]/.test(existing.text)
            );
          });

        if (overlappingIndices.length === 0) {
          mergedTokens.push(keyTok);
        } else if (shouldReplace) {
          for (let j = overlappingIndices.length - 1; j >= 0; j -= 1) {
            mergedTokens.splice(overlappingIndices[j], 1);
          }
          mergedTokens.push(keyTok);
        }
      }
    }

    return mergedTokens;
  }
}

export const defaultOcrDetector = new TesseractOcrDetector();
