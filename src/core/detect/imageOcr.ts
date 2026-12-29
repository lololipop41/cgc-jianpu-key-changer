import type { Worker } from 'tesseract.js';
import { isChordSymbol, isKeyLabel, noteToPitchClass } from '../music';
import {
  createTokenId,
  extractChineseKeyTokensFromSpans,
  extractTokensFromSpans,
  findChineseKeyAnchors,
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
    .replace(/[|‖•·,.;:/]+$/, '')
    // Collapse OCR sharp artifacts where "#" is flanked/replaced by "H" (e.g. "CH#Hm7" -> "C#m7", "A/CH#" -> "A/C#")
    .replace(/^([A-G])[H#]*#[H#]*/, '$1#')
    .replace(/^([A-G](?:#|b)?\/[A-G])[H#]*#[H#]*/, '$1#')
    // Common sans-serif OCR confusion: "#" misread as "H", "h", "4", "+", "¥", "*"
    .replace(/^([A-G](?:#|b)?\/[A-G])[Hh4+¥*†‡](?=$|[)\]])/, '$1#')
    .replace(/^([A-G])H(?=(?:m|maj|min|dim|aug|sus|add|[0-9]|\/))/, '$1#')
    // Missing slash on common sharp slash chords (e.g. PSM.AUTO / SINGLE_WORD reading "A/C#" as "ACH")
    .replace(/^(A)(C)(?:[H#]*#[H#]*|[Hh])$/, '$1/$2#')
    .replace(/^(D)(F)(?:[H#]*#[H#]*|[Hh])$/, '$1/$2#')
    .replace(/^(E)(G)(?:[H#]*#[H#]*|[Hh])$/, '$1/$2#')
    .replace(/^(B)(D)(?:[H#]*#[H#]*|[Hh])$/, '$1/$2#')
    .replace(/^([CDFG])H$/, '$1#')
    // Common Tesseract trailing/mid-word artifacts on sus4 & add2/add9 chords
    // (e.g. "F#sus4d" -> "F#sus4", "B4dqd2" -> "Badd2")
    .replace(/^([A-G](?:#|b)?(?:sus[24]))[dD](?=$|\/)/, '$1')
    .replace(/^([A-G](?:#|b)?)[a4]d[dq]d([29])(?=$|\/)/, '$1add$2');
}

/**
 * Extra conservative repairs applied ONLY inside verified horizontal chord bands
 * (never on prose or lyric lines) to catch tight bold font confusions like:
 * - "cn" / "Cn" -> "C11" ("11" merged into "n")
 * - "Cc" -> "C" (bold uppercase "C" echoed with lowercase "c")
 */
function repairChordBandOcrText(raw: string): string {
  const cleaned = cleanOcrWord(raw);
  const elevenMatch = /^([A-Ga-g][#b]?)n$/.exec(cleaned);
  if (elevenMatch) {
    return `${elevenMatch[1][0].toUpperCase()}${elevenMatch[1].slice(1)}11`;
  }
  const echoMatch = /^([A-G])\1$/i.exec(cleaned);
  if (echoMatch && cleaned[0] === cleaned[0].toUpperCase()) {
    return echoMatch[1].toUpperCase();
  }
  return cleaned;
}

interface OcrSymbol {
  text: string;
  confidence?: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

interface OcrWordLike {
  text: string;
  confidence?: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  symbols?: OcrSymbol[];
}

function unionSymbolBBox(symbols: OcrSymbol[], scale: number, yOffset = 0): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of symbols) {
    if (s.bbox.x0 < minX) minX = s.bbox.x0;
    if (s.bbox.y0 < minY) minY = s.bbox.y0;
    if (s.bbox.x1 > maxX) maxX = s.bbox.x1;
    if (s.bbox.y1 > maxY) maxY = s.bbox.y1;
  }
  return {
    x: minX / scale,
    y: (yOffset + minY) / scale,
    width: Math.max(1, (maxX - minX) / scale),
    height: Math.max(1, (maxY - minY) / scale),
  };
}

/**
 * Clean an OCR word while trimming leading ornament/Segno prefixes (e.g. `𝄋` + `G` read as `"XG"`)
 * and trailing barlines (`"D|"`) using exact `word.symbols` bounding boxes so the Segno or
 * barline is never erased during transposition.
 */
function wordToCleanSpan(word: OcrWordLike, scale: number, yOffset = 0): RawSpan | null {
  const symbols = word.symbols;
  const fallbackBBox: BBox = {
    x: word.bbox.x0 / scale,
    y: (yOffset + word.bbox.y0) / scale,
    width: Math.max(1, (word.bbox.x1 - word.bbox.x0) / scale),
    height: Math.max(1, (word.bbox.y1 - word.bbox.y0) / scale),
  };
  const conf = Math.max(0, Math.min(1, (word.confidence ?? 0) / 100));

  if (!symbols || symbols.length === 0) {
    const cleaned = cleanOcrWord(word.text);
    return cleaned ? { text: cleaned, bbox: fallbackBBox, confidence: conf } : null;
  }

  let start = 0;
  let end = symbols.length;

  // Strip leading junk symbols (including Segno misreads like "X"/"x"/"S"/"%" glued onto a chord)
  while (start < end - 1) {
    const ch = symbols[start].text;
    const restText = symbols
      .slice(start + 1, end)
      .map((s) => s.text)
      .join('');
    const restClean = cleanOcrWord(restText);
    const gap = symbols[start + 1].bbox.x0 - symbols[start].bbox.x1;
    const symH = Math.max(1, symbols[start + 1].bbox.y1 - symbols[start + 1].bbox.y0);

    const isOrnamentPrefix = /^[|‖•·,.;:§%$~‘’“”"'*`©®¥&]$/.test(ch);
    const isSegnoGlued =
      /^[XxSs§%8&]$/.test(ch) &&
      (isChordSymbol(restClean) || gap >= symH * 0.45) &&
      isChordSymbol(restClean);

    if (isOrnamentPrefix || isSegnoGlued) {
      start += 1;
      continue;
    }
    break;
  }

  // Strip trailing barlines / punctuation
  while (end > start + 1 && /^[|‖•·,.;:]$/.test(symbols[end - 1].text)) {
    end -= 1;
  }

  const kept = symbols.slice(start, end);
  const rawJoined = kept.map((s) => s.text).join('');
  const cleaned = cleanOcrWord(rawJoined);
  if (!cleaned) return null;

  const trimmed = start > 0 || end < symbols.length;
  const bbox = trimmed ? unionSymbolBBox(kept, scale, yOffset) : fallbackBBox;

  // Tesseract's word-level LSTM score heavily penalizes non-English strings like "C", "Em",
  // "A/C#", and "D/F#" even when every individual character scored 92-99% confidence.
  // Use the average symbol confidence whenever the cleaned string is a valid chord/key or was repaired/trimmed.
  const symConfs = kept
    .map((s) => s.confidence)
    .filter((c): c is number => typeof c === 'number' && c >= 0);
  const avgSymConf =
    symConfs.length > 0
      ? Math.max(0, Math.min(1, symConfs.reduce((a, b) => a + b, 0) / symConfs.length / 100))
      : conf;
  const repaired = cleaned !== rawJoined;
  const looksMusical = isChordSymbol(cleaned) || isKeyLabel(cleaned);
  const effectiveConf =
    trimmed || repaired || looksMusical ? Math.max(conf, avgSymConf) : conf;

  return {
    text: cleaned,
    bbox,
    confidence: effectiveConf,
  };
}

/**
 * Crop a tight glyph region with generous white margin so Tesseract `SINGLE_CHAR` /
 * `SINGLE_WORD` reads bold title key letters (e.g. `G` in `（G原调）`) accurately.
 */
function cropPaddedRegion(
  source: HTMLCanvasElement,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  whiteMargin = 20,
  upscale = 1
): HTMLCanvasElement {
  const sx0 = Math.max(0, Math.floor(x0));
  const sy0 = Math.max(0, Math.floor(y0));
  const sx1 = Math.min(source.width, Math.ceil(x1));
  const sy1 = Math.min(source.height, Math.ceil(y1));
  const cw = Math.max(1, sx1 - sx0);
  const ch = Math.max(1, sy1 - sy0);
  const dw = Math.max(1, Math.round(cw * upscale));
  const dh = Math.max(1, Math.round(ch * upscale));

  const out = document.createElement('canvas');
  out.width = dw + whiteMargin * 2;
  out.height = dh + whiteMargin * 2;
  const ctx = out.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(source, sx0, sy0, cw, ch, whiteMargin, whiteMargin, dw, dh);
  }
  return out;
}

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
function medianNum(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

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
      // Use median top/bottom/height so one slur-clipped chord doesn't stretch the band into melody digits
      const medY0 = medianNum(g.map((t) => t.bbox.y)) * scale;
      const medY1 = medianNum(g.map((t) => t.bbox.y + t.bbox.height)) * scale;
      const medH = Math.max(12, medY1 - medY0);
      const padTop = Math.max(6, medH * 0.35);
      const padBottom = Math.max(6, medH * 0.35);
      return {
        y0: Math.max(0, Math.floor(medY0 - padTop)),
        y1: Math.min(prepHeight, Math.ceil(medY1 + padBottom)),
        avgH: medH,
      };
    });
}

interface InkBlob {
  /** Coordinates in prepCanvas pixel space */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Scan a horizontal chord-band strip for dark ink clusters (e.g. a chord like `A/C#`
 * sitting in a gap between `G/D` and `A` that Pass 1 missed or misread).
 */
function findInkBlobsInBand(
  stripCanvas: HTMLCanvasElement,
  band: ChordBand
): InkBlob[] {
  const ctx = stripCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  const w = stripCanvas.width;
  const h = stripCanvas.height;
  const data = ctx.getImageData(0, 0, w, h).data;

  // Count dark pixels per column (prepCanvas is already contrast-stretched grayscale)
  const colCounts = new Uint16Array(w);
  for (let x = 0; x < w; x += 1) {
    let dark = 0;
    for (let y = 0; y < h; y += 1) {
      const lum = data[(y * w + x) * 4];
      if (lum < 170) dark += 1;
    }
    colCounts[x] = dark;
  }

  // Group contiguous ink columns, merging small intra-chord gaps (like inside "A/C#")
  const maxIntraGap = Math.max(8, Math.round(band.avgH * 0.55));
  const intervals: Array<{ x0: number; x1: number }> = [];
  let inBlob = false;
  let startX = 0;
  let lastInkX = 0;

  for (let x = 0; x < w; x += 1) {
    if (colCounts[x] >= 2) {
      if (!inBlob) {
        inBlob = true;
        startX = x;
      }
      lastInkX = x;
    } else if (inBlob && x - lastInkX > maxIntraGap) {
      intervals.push({ x0: startX, x1: lastInkX + 1 });
      inBlob = false;
    }
  }
  if (inBlob) {
    intervals.push({ x0: startX, x1: lastInkX + 1 });
  }

  const blobs: InkBlob[] = [];
  const minW = Math.max(6, band.avgH * 0.22);
  const maxW = band.avgH * 5.2;

  for (const iv of intervals) {
    const bw = iv.x1 - iv.x0;
    if (bw < minW || bw > maxW) continue;

    // Measure tight vertical ink bounds within this horizontal cluster
    let topY = h;
    let botY = 0;
    for (let y = 0; y < h; y += 1) {
      let rowDark = 0;
      for (let x = iv.x0; x < iv.x1; x += 1) {
        if (data[(y * w + x) * 4] < 170) rowDark += 1;
      }
      if (rowDark >= 2) {
        if (y < topY) topY = y;
        if (y > botY) botY = y;
      }
    }

    const bh = botY - topY + 1;
    if (botY <= topY || bh < band.avgH * 0.45) continue;

    blobs.push({
      x0: iv.x0,
      y0: band.y0 + topY,
      x1: iv.x1,
      y1: band.y0 + botY + 1,
    });
  }

  return blobs;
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
            const span = wordToCleanSpan(word, scale);
            if (span) spans.push(span);
          }
        }
      }
    }

    const pass1Tokens = extractTokensFromSpans(spans, ctx.pageIndex, 'ocr', {
      minConfidence,
    });
    const mergedTokens: Token[] = [...pass1Tokens];

    // Pass 2: Focused gap scanner on each detected chord row.
    // Finds dark ink clusters that do not overlap any Pass 1 token (e.g. a missed "A/C#", "C", or "G"),
    // crops each cluster individually with white padding, and reads it with SINGLE_LINE (no whitelist,
    // which performs far better on isolated chords than a whitelisted full-width strip).
    const bands = findChordBands(pass1Tokens, scale, prepCanvas.height);
    if (bands.length > 0) {
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
        tessedit_char_whitelist: '',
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
        const blobs = findInkBlobsInBand(stripCanvas, band);

        for (const blob of blobs) {
          const blobBBox: BBox = {
            x: blob.x0 / scale,
            y: blob.y0 / scale,
            width: Math.max(1, (blob.x1 - blob.x0) / scale),
            height: Math.max(1, (blob.y1 - blob.y0) / scale),
          };
          if (mergedTokens.some((t) => boxesOverlap(t.bbox, blobBBox))) continue;

          const pad = Math.max(4, Math.round(band.avgH * 0.16));
          // Upscaling smaller chord crops ~1.8x-2x lifts Tesseract's confidence sharply
          // (e.g. A/C# goes from ~37% at 1x to ~90% at 2x).
          const cropUpscale = band.avgH < 64 ? 2 : 1.25;
          const blobCanvas = cropPaddedRegion(
            prepCanvas,
            blob.x0 - pad,
            blob.y0 - pad,
            blob.x1 + pad,
            blob.y1 + pad,
            24,
            cropUpscale
          );

          const blobRes = await worker.recognize(blobCanvas, {}, { blocks: true });
          const blobWords =
            blobRes.data.blocks?.flatMap((b) =>
              b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words))
            ) ?? [];

          // Prefer cleaned word-level symbol trimming (handles Segno-adjacent blobs too)
          let matchedText: string | null = null;
          let matchedConf = 0;
          const combinedRaw = repairChordBandOcrText((blobRes.data.text ?? '').replace(/\s+/g, ''));

          if (combinedRaw && isChordSymbol(combinedRaw)) {
            matchedText = combinedRaw;
            const symConfs = blobWords.flatMap(
              (w) =>
                w.symbols
                  ?.map((s) => s.confidence)
                  .filter((c): c is number => typeof c === 'number' && c >= 0) ?? []
            );
            const wordConf = Math.max(0, Math.min(1, (blobRes.data.confidence ?? 0) / 100));
            const avgSymConf =
              symConfs.length > 0
                ? Math.max(0, Math.min(1, symConfs.reduce((a, b) => a + b, 0) / symConfs.length / 100))
                : wordConf;
            matchedConf = Math.max(wordConf, avgSymConf);
          } else {
            for (const w of blobWords) {
              const span = wordToCleanSpan(w, scale);
              const candidate = span ? repairChordBandOcrText(span.text) : '';
              if (span && isChordSymbol(candidate)) {
                matchedText = candidate;
                matchedConf = span.confidence;
                break;
              }
            }
          }

          // Narrow single-letter fallback (catches isolated bold "C", "G", "F", "A")
          if (!matchedText && blob.x1 - blob.x0 <= band.avgH * 1.15) {
            await worker.setParameters({
              tessedit_pageseg_mode: PSM.SINGLE_CHAR,
              tessedit_char_whitelist: 'ABCDEFG',
              preserve_interword_spaces: '0',
              user_defined_dpi: '300',
            });
            const chRes = await worker.recognize(blobCanvas, {}, { blocks: true });
            const ch = (chRes.data.text ?? '').replace(/[^A-G]/g, '').trim();
            if (ch.length === 1 && isChordSymbol(ch)) {
              matchedText = ch;
              matchedConf = Math.max(0, Math.min(1, (chRes.data.confidence ?? 0) / 100));
            }
            // Restore SINGLE_LINE for the next blob in this chord band
            await worker.setParameters({
              tessedit_pageseg_mode: PSM.SINGLE_LINE,
              tessedit_char_whitelist: '',
              preserve_interword_spaces: '1',
              user_defined_dpi: '300',
            });
          }

          if (!matchedText || matchedConf < minConfidence) continue;

          mergedTokens.push({
            id: createTokenId('chd'),
            pageIndex: ctx.pageIndex,
            text: matchedText,
            kind: 'chord',
            bbox: blobBBox,
            confidence: matchedConf,
            source: 'ocr',
            enabled: true,
          });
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
              const symConfs = word.symbols
                ?.map((sym) => sym.confidence)
                .filter((c): c is number => typeof c === 'number' && c >= 0) ?? [];
              const wordConf = Math.max(0, Math.min(1, (word.confidence ?? 0) / 100));
              const avgSymConf =
                symConfs.length > 0
                  ? Math.max(0, Math.min(1, symConfs.reduce((a, b) => a + b, 0) / symConfs.length / 100))
                  : wordConf;
              chiSpans.push({
                text: raw,
                bbox: {
                  x: word.bbox.x0 / scale,
                  y: word.bbox.y0 / scale,
                  width: Math.max(1, (word.bbox.x1 - word.bbox.x0) / scale),
                  height: Math.max(1, (word.bbox.y1 - word.bbox.y0) / scale),
                },
                confidence: Math.max(wordConf, avgSymConf),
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
      const refHeight = refKey?.bbox.height ?? medianHeight;

      const chiKeys = extractChineseKeyTokensFromSpans(
        chiSpans,
        ctx.pageIndex,
        refHeight,
        { minConfidence }
      );

      // Smart fallback: when chi_sim locates `原调` / `调` (e.g. `《6原调)` where bold `G`
      // was misread as `6` and `（` as `《`), crop just the key glyph(s) and verify with `eng` OCR.
      const anchors = findChineseKeyAnchors(chiSpans);
      const unverifiedAnchors = anchors.filter(
        (anchor) =>
          anchor.confidence >= Math.max(0.2, minConfidence - 0.15) &&
          !chiKeys.some((k) => boxesOverlap(k.bbox, anchor.fullBBox))
      );

      if (unverifiedAnchors.length > 0) {
        const engWorker = await getOcrWorker('eng');
        for (const anchor of unverifiedAnchors) {
          const pad = Math.max(4, anchor.keyBBox.height * 0.14);
          const cropX0 = Math.max(
            anchor.leftLimitX * scale + 2,
            (anchor.keyBBox.x - pad) * scale
          );
          const cropX1 = Number.isFinite(anchor.rightLimitX)
            ? Math.min(anchor.rightLimitX * scale - 2, (anchor.keyBBox.x + anchor.keyBBox.width + pad) * scale)
            : (anchor.keyBBox.x + anchor.keyBBox.width + pad) * scale;
          const cropY0 = (anchor.keyBBox.y - pad) * scale;
          const cropY1 = (anchor.keyBBox.y + anchor.keyBBox.height + pad) * scale;
          if (cropX1 <= cropX0 + 4 || cropY1 <= cropY0 + 4) continue;

          const keyCanvas = cropPaddedRegion(prepCanvas, cropX0, cropY0, cropX1, cropY1, 20);
          const isSingleCharWidth =
            anchor.keyBBox.width <= anchor.keyBBox.height * 1.05;

          await engWorker.setParameters({
            tessedit_pageseg_mode: isSingleCharWidth ? PSM.SINGLE_CHAR : PSM.SINGLE_WORD,
            tessedit_char_whitelist: isSingleCharWidth ? 'ABCDEFG' : 'ABCDEFG#b♯♭',
            preserve_interword_spaces: '0',
            user_defined_dpi: '300',
          });

          const keyRes = await engWorker.recognize(keyCanvas, {}, { blocks: true });
          const keyText = (keyRes.data.text ?? '').replace(/[^A-Ga-g#b♯♭]/g, '').trim();
          const keySymConfs =
            keyRes.data.blocks?.flatMap((b) =>
              b.paragraphs.flatMap((p) =>
                p.lines.flatMap((l) =>
                  l.words.flatMap(
                    (w) =>
                      w.symbols
                        ?.map((s) => s.confidence)
                        .filter((c): c is number => typeof c === 'number' && c >= 0) ?? []
                  )
                )
              )
            ) ?? [];
          const keyWordConf = Math.max(0, Math.min(1, (keyRes.data.confidence ?? 0) / 100));
          const keySymConf =
            keySymConfs.length > 0
              ? Math.max(0, Math.min(1, keySymConfs.reduce((a, b) => a + b, 0) / keySymConfs.length / 100))
              : keyWordConf;
          const keyConf = Math.max(keyWordConf, keySymConf);

          if (keyText && noteToPitchClass(keyText) !== null && keyConf >= Math.min(0.35, minConfidence)) {
            const normalizedKey = keyText[0].toUpperCase() + keyText.slice(1);
            const body =
              anchor.position === 'prefix'
                ? `${anchor.labelWord}${normalizedKey}`
                : `${normalizedKey}${anchor.labelWord}`;
            const labelText = anchor.bracketed ? `（${body}）` : body;
            const looksLikeBoldTitle =
              refHeight !== undefined &&
              refHeight > 0 &&
              anchor.fullBBox.height > refHeight * 1.25;

            chiKeys.push({
              id: createTokenId('key'),
              pageIndex: ctx.pageIndex,
              text: labelText,
              kind: 'key',
              bbox: anchor.fullBBox,
              confidence: Math.min(anchor.confidence, keyConf),
              source: 'ocr',
              enabled: true,
              fontBold: looksLikeBoldTitle,
            });
          }
        }

        // Restore default sparse parameters for subsequent scans
        await engWorker.setParameters({
          tessedit_pageseg_mode: PSM.SPARSE_TEXT,
          tessedit_char_whitelist: '',
          preserve_interword_spaces: '1',
        });
      }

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

/**
 * Quickly OCR a small region around a user double-click so a newly added box
 * automatically fills with whatever chord, key label, or text sits under the cursor.
 */
export async function recognizeRegionText(
  sourceCanvas: HTMLCanvasElement,
  bbox: BBox
): Promise<{ text: string; kind: 'key' | 'chord' | 'text'; bbox?: BBox } | null> {
  const padX = Math.max(16, bbox.width * 0.25);
  const padY = Math.max(8, bbox.height * 0.35);
  const cropUpscale = bbox.height < 64 ? 2 : 1.25;
  const whiteMargin = 24;

  const sx0 = Math.max(0, Math.floor(bbox.x - padX));
  const sy0 = Math.max(0, Math.floor(bbox.y - padY));
  const sx1 = Math.min(sourceCanvas.width, Math.ceil(bbox.x + bbox.width + padX));
  const sy1 = Math.min(sourceCanvas.height, Math.ceil(bbox.y + bbox.height + padY));

  const regionCanvas = cropPaddedRegion(
    sourceCanvas,
    sx0,
    sy0,
    sx1,
    sy1,
    whiteMargin,
    cropUpscale
  );

  const mapBox = (b: { x0: number; y0: number; x1: number; y1: number }): BBox => ({
    x: Math.max(0, sx0 + (b.x0 - whiteMargin) / cropUpscale),
    y: Math.max(0, sy0 + (b.y0 - whiteMargin) / cropUpscale),
    width: Math.max(4, (b.x1 - b.x0) / cropUpscale),
    height: Math.max(4, (b.y1 - b.y0) / cropUpscale),
  });

  const { PSM } = await import('tesseract.js');
  const worker = await getOcrWorker('eng');
  await worker.setParameters({
    tessedit_pageseg_mode: PSM.SINGLE_LINE,
    tessedit_char_whitelist: '',
    preserve_interword_spaces: '1',
    user_defined_dpi: '300',
  });

  const res = await worker.recognize(regionCanvas, {}, { blocks: true });
  const rawJoined = (res.data.text ?? '').replace(/\s+/g, ' ').trim();
  if (!rawJoined) return null;

  const words =
    res.data.blocks?.flatMap((b) =>
      b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words))
    ) ?? [];

  const unionWordsBox = (): BBox | undefined => {
    if (words.length === 0) return undefined;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const w of words) {
      if (w.bbox.x0 < x0) x0 = w.bbox.x0;
      if (w.bbox.y0 < y0) y0 = w.bbox.y0;
      if (w.bbox.x1 > x1) x1 = w.bbox.x1;
      if (w.bbox.y1 > y1) y1 = w.bbox.y1;
    }
    return mapBox({ x0, y0, x1, y1 });
  };

  const compact = rawJoined.replace(/\s+/g, '');
  const repaired = repairChordBandOcrText(compact);

  if (isKeyLabel(rawJoined)) {
    return { text: rawJoined, kind: 'key', bbox: unionWordsBox() };
  }
  if (isKeyLabel(repaired)) {
    return { text: repaired, kind: 'key', bbox: unionWordsBox() };
  }
  if (isChordSymbol(repaired)) {
    return { text: repaired, kind: 'chord', bbox: unionWordsBox() };
  }

  // Fallback to individual cleaned word if extra neighbor noise slipped in
  for (const w of words) {
    const cleaned = repairChordBandOcrText(w.text);
    if (isKeyLabel(cleaned)) return { text: cleaned, kind: 'key', bbox: mapBox(w.bbox) };
    if (isChordSymbol(cleaned)) return { text: cleaned, kind: 'chord', bbox: mapBox(w.bbox) };
  }

  return { text: rawJoined, kind: 'text', bbox: unionWordsBox() };
}
