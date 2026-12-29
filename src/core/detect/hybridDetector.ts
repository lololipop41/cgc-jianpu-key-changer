import { isKeyLabel } from '../music';
import type { BBox, RawSpan, Token } from '../types';
import { defaultOcrDetector } from './imageOcr';
import { createTokenId, extractTokensFromSpans } from './lineGrouper';
import type { DetectorContext, PageDetector } from './types';

export interface GeminiKeyResult {
  text: string;
  /** Normalized 0..1000 coordinates relative to the header crop: [ymin, xmin, ymax, xmax] */
  box_2d: [number, number, number, number];
  isBold?: boolean;
}

export interface HybridProxyResponse {
  vision?: { spans: RawSpan[] };
  gemini?: { keys: GeminiKeyResult[] };
  errors?: string[];
}

function boxesOverlap(a: BBox, b: BBox, minRatio = 0.2): boolean {
  const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (overlapX <= 0 || overlapY <= 0) return false;
  const inter = overlapX * overlapY;
  const minArea = Math.min(a.width * a.height, b.width * b.height);
  return minArea > 0 && inter / minArea > minRatio;
}

function canvasToJpegBase64(
  source: HTMLCanvasElement,
  maxEdge: number,
  cropHeight?: number
): { base64: string; mimeType: string; scale: number } {
  const srcH = cropHeight ?? source.height;
  const srcW = source.width;
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH, 1));
  const dw = Math.max(1, Math.round(srcW * scale));
  const dh = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dw, dh);
    ctx.drawImage(source, 0, 0, srcW, srcH, 0, 0, dw, dh);
  }

  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return { base64, mimeType: 'image/jpeg', scale };
}

/**
 * Convert Gemini Flash header key results into Token objects in full-page coordinates
 * and merge them onto base tokens (Cloud Vision or Tesseract):
 * - If a Gemini key overlaps an existing `key` token (e.g. Gemini reads `1=Bb` with a
 *   floating flat while Vision/Tesseract read `1=B`), upgrade the text to Gemini's value
 *   while keeping Vision/Tesseract's pixel-tight bounding box!
 * - If it overlaps a non-key false positive inside a Chinese title, replace it.
 * - Otherwise add Gemini's key token using the scaled header coordinates.
 */
export function mergeGeminiKeysIntoTokens(
  baseTokens: Token[],
  geminiKeys: GeminiKeyResult[],
  pageIndex: number,
  pageWidth: number,
  headerHeight: number
): Token[] {
  const merged = baseTokens.map((t) => ({ ...t, bbox: { ...t.bbox } }));

  for (const item of geminiKeys) {
    const cleanText = item.text.trim();
    if (!cleanText || !isKeyLabel(cleanText)) continue;

    const [yMin, xMin, yMax, xMax] = item.box_2d;
    if (yMax <= yMin || xMax <= xMin) continue;

    const geminiBBox: BBox = {
      x: Math.max(0, (xMin / 1000) * pageWidth),
      y: Math.max(0, (yMin / 1000) * headerHeight),
      width: Math.max(4, ((xMax - xMin) / 1000) * pageWidth),
      height: Math.max(4, ((yMax - yMin) / 1000) * headerHeight),
    };

    const existingKeyIdx = merged.findIndex(
      (t) => t.kind === 'key' && boxesOverlap(t.bbox, geminiBBox, 0.2)
    );

    if (existingKeyIdx !== -1) {
      const existing = merged[existingKeyIdx];
      // Upgrade text (e.g. "1=B" -> "1=Bb" when flat floats above B) while keeping tight bbox
      merged[existingKeyIdx] = {
        ...existing,
        text: cleanText,
        confidence: Math.max(existing.confidence, 0.96),
        fontBold: existing.fontBold ?? Boolean(item.isBold),
      };
      continue;
    }

    // Remove shorter non-key fragments swallowed by a Chinese title key (e.g. lone "G" in "（G原调）")
    const isChineseKey = /[\u4e00-\u9fa5]/.test(cleanText);
    if (isChineseKey) {
      for (let i = merged.length - 1; i >= 0; i -= 1) {
        if (merged[i].kind !== 'key' && boxesOverlap(merged[i].bbox, geminiBBox, 0.25)) {
          merged.splice(i, 1);
        }
      }
    }

    merged.push({
      id: createTokenId('key'),
      pageIndex,
      text: cleanText,
      kind: 'key',
      bbox: geminiBBox,
      confidence: 0.96,
      source: 'ocr',
      enabled: true,
      fontBold: Boolean(item.isBold),
    });
  }

  return merged;
}

/**
 * 3-tier hybrid detector:
 * 1. Google Cloud Vision (via Cloudflare Worker proxy) for tight chords & Chinese title boxes
 * 2. Gemini Flash (header-only crop via proxy) for musical key signatures (e.g. floating ♭ in `1= bB`)
 * 3. Tesseract.js automatic fallback when proxy is unconfigured, offline, or rate-limited (429)
 */
export class HybridOcrDetector implements PageDetector {
  readonly id = 'ocr' as const;

  constructor(private readonly fallback: PageDetector = defaultOcrDetector) {}

  async detect(ctx: DetectorContext): Promise<Token[]> {
    const rawProxy = ctx.proxyUrl?.trim() ?? '';
    if (!rawProxy) {
      ctx.onEngineUsed?.('Tesseract');
      return this.fallback.detect(ctx);
    }

    const proxyBase = rawProxy.replace(/\/+$/, '');
    const headerHeight = Math.max(1, Math.round(ctx.height * 0.28));

    ctx.onProgress?.({
      stage: 'ocr',
      progress: 0.15,
      message: 'Sending score to Cloud Vision + Gemini Flash…',
    });

    let proxyRes: HybridProxyResponse | null = null;
    try {
      const fullImg = canvasToJpegBase64(ctx.sourceCanvas, 2400);
      const headerImg = canvasToJpegBase64(ctx.sourceCanvas, 1600, headerHeight);

      const response = await fetch(`${proxyBase}/detect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: fullImg.base64,
          imageMimeType: fullImg.mimeType,
          headerBase64: headerImg.base64,
          headerMimeType: headerImg.mimeType,
          width: ctx.width,
          height: ctx.height,
          headerHeight,
          includeChineseKeys: Boolean(ctx.includeChineseKeys),
        }),
      });

      if (!response.ok) {
        throw new Error(`Proxy HTTP ${response.status}`);
      }

      proxyRes = (await response.json()) as HybridProxyResponse;

      // Rescale Cloud Vision span bboxes back to full sourceCanvas pixel space
      if (proxyRes.vision?.spans && fullImg.scale !== 1 && fullImg.scale > 0) {
        const inv = 1 / fullImg.scale;
        proxyRes.vision.spans = proxyRes.vision.spans.map((s) => ({
          ...s,
          bbox: {
            x: s.bbox.x * inv,
            y: s.bbox.y * inv,
            width: s.bbox.width * inv,
            height: s.bbox.height * inv,
          },
          symbols: s.symbols?.map((sym) => ({
            ...sym,
            bbox: {
              x: sym.bbox.x * inv,
              y: sym.bbox.y * inv,
              width: sym.bbox.width * inv,
              height: sym.bbox.height * inv,
            },
          })),
        }));
      }
    } catch {
      // Seamless automatic fallback to offline Tesseract.js
      ctx.onProgress?.({
        stage: 'ocr',
        progress: 0.2,
        message: 'Cloud OCR unavailable — falling back to browser Tesseract…',
      });
      ctx.onEngineUsed?.('Tesseract (fallback)');
      return this.fallback.detect(ctx);
    }

    const visionSpans = proxyRes.vision?.spans;
    const geminiKeys = proxyRes.gemini?.keys;
    const hasVision = Array.isArray(visionSpans) && visionSpans.length > 0;
    const hasGemini = Array.isArray(geminiKeys) && geminiKeys.length > 0;

    if (proxyRes.errors?.length) {
      console.warn('[HybridOCR] Proxy errors:', proxyRes.errors);
    }

    let baseTokens: Token[];
    let label: string;

    if (hasVision) {
      baseTokens = extractTokensFromSpans(visionSpans, ctx.pageIndex, 'ocr', {
        minConfidence: ctx.minConfidence ?? 0.35,
      });
      label = hasGemini ? 'Vision + Gemini' : 'Cloud Vision';
    } else {
      ctx.onProgress?.({
        stage: 'ocr',
        progress: 0.25,
        message: 'Cloud Vision returned no text — falling back to browser Tesseract…',
      });
      baseTokens = await this.fallback.detect(ctx);
      label = hasGemini ? 'Tesseract + Gemini' : 'Tesseract (fallback)';
    }

    const finalTokens = hasGemini
      ? mergeGeminiKeysIntoTokens(baseTokens, geminiKeys, ctx.pageIndex, ctx.width, headerHeight)
      : baseTokens;

    ctx.onEngineUsed?.(label);
    return finalTokens;
  }
}

export const defaultHybridDetector = new HybridOcrDetector();
