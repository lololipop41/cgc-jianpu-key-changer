import type { DetectionProgress, RawSpan, Token } from '../types';

export interface DetectorContext {
  pageIndex: number;
  width: number;
  height: number;
  sourceCanvas: HTMLCanvasElement;
  /** When true, runs an extra chi_sim pass on the header to auto-detect labels like （G原调） / （F调）. */
  includeChineseKeys?: boolean;
  /** Minimum OCR confidence threshold in range 0..1 (default 0.35). */
  minConfidence?: number;
  /** Optional Cloudflare Worker proxy URL for hybrid Cloud Vision + Gemini Flash detection. */
  proxyUrl?: string;
  onProgress?: (progress: Partial<DetectionProgress>) => void;
  /** Optional callback reporting which engine(s) produced the final tokens. */
  onEngineUsed?: (label: string) => void;
}

/**
 * Pluggable detector interface.
 * Swap `Tesseract.js` for Google Cloud Vision / AWS Textract later
 * simply by implementing this interface.
 */
export interface PageDetector {
  readonly id: 'pdf-text' | 'ocr';
  detect(ctx: DetectorContext): Promise<Token[]>;
}

export type SpanExtractor = (ctx: DetectorContext) => Promise<RawSpan[]>;
