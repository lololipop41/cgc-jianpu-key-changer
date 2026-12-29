export type TokenKind = 'key' | 'chord' | 'text';

export type DetectionSource = 'pdf-text' | 'ocr' | 'manual';

export type AccidentalStyle = 'auto' | 'sharp' | 'flat';

export type AccidentalGlyph = 'ascii' | 'unicode';

export interface BBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Token {
  id: string;
  pageIndex: number;
  text: string;
  kind: TokenKind;
  bbox: BBox;
  /** Confidence in range 0..1 */
  confidence: number;
  source: DetectionSource;
  enabled: boolean;
  /** Optional style hints extracted from PDF or image */
  fontBold?: boolean;
  fontFamily?: string;
  /** Exact em-size in canvas pixels (available for PDF text tokens or user override) */
  fontSize?: number;
  /** When true, always honor `fontSize` instead of snapping to the uniform page median */
  customFontSize?: boolean;
  /** When true, always erase and redraw even if text did not change on transposition */
  forcePatch?: boolean;
  /** Optional fixed output text after transposition; unaffected by key changes until cleared */
  overrideText?: string;
  /** Exact text baseline Y coordinate in canvas pixels (available for PDF text tokens) */
  baselineY?: number;
}

export interface NormalizedPage {
  index: number;
  width: number;
  height: number;
  /** Untouched full-resolution source bitmap for preview & export */
  sourceCanvas: HTMLCanvasElement;
  method: 'pdf-text' | 'ocr';
  /** Optional human-readable engine label (e.g. "Vision + Gemini", "Tesseract") */
  detectorLabel?: string;
  tokens: Token[];
  /** Scale used when rendering a PDF page to canvas (px per PDF pt) */
  pdfScale?: number;
}

export interface TranspositionOptions {
  /** Signed semitone shift (e.g. +2 for C -> D, -1 for C -> B) */
  semitones: number;
  /** Target key name used when accidentalStyle === 'auto' (e.g. 'Eb', 'D', 'F#') */
  targetKey?: string;
  accidentalStyle: AccidentalStyle;
  /** Whether to render Unicode ♯/♭ or ASCII #/b when original lacks hint */
  preferUnicodeGlyphs?: boolean;
}

export interface DetectionProgress {
  stage: 'loading' | 'rendering' | 'extracting' | 'ocr' | 'done';
  pageIndex: number;
  totalPages: number;
  /** 0..1 overall progress */
  progress: number;
  message: string;
}

export interface RawSpan {
  text: string;
  bbox: BBox;
  confidence: number;
  fontBold?: boolean;
  fontFamily?: string;
  fontSize?: number;
  baselineY?: number;
  /** Optional per-character/symbol boxes (from OCR) for exact substring extraction */
  symbols?: Array<{ text: string; bbox: BBox }>;
}
