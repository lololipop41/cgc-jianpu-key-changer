import type { Token } from '../types';

/**
 * Rough ratio of glyph bounding-box height to CSS font em-size for typical sans-serif fonts.
 * - Cap-height-only text (e.g. "C", "G", "Am", "D7") spans ~0.72 of em-size.
 * - Text with descenders or tall punctuation (e.g. "Fmaj7", "G/B", "(Em7)") spans ~0.92 of em-size.
 * - Text with sharp/flat glyphs (e.g. "F#", "Bb") sits slightly taller at ~0.82 of em-size.
 */
const DESCENDER_PATTERN = /[gjpqy()/[\]°ø]/;
const ACCIDENTAL_OR_DIGIT_PATTERN = /[#b♯♭]/;

export function hasDescenderGlyph(text: string): boolean {
  return DESCENDER_PATTERN.test(text);
}

export function estimateEmSizeFromToken(token: Pick<Token, 'text' | 'bbox' | 'fontSize'>): number {
  if (token.fontSize && token.fontSize > 0) {
    return token.fontSize;
  }

  const h = token.bbox.height;
  if (hasDescenderGlyph(token.text)) {
    return h / 0.92;
  }
  if (ACCIDENTAL_OR_DIGIT_PATTERN.test(token.text)) {
    return h / 0.8;
  }
  return h / 0.72;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export interface UniformFontMetrics {
  /** Uniform chord em-size in canvas pixels (matches the original sheet's chord size) */
  chordFontSize: number | null;
  /** Uniform key label em-size in canvas pixels */
  keyFontSize: number | null;
}

/**
 * Compute uniform font sizes across a page so every transposed chord matches
 * the original uploaded size instead of varying with individual bounding boxes.
 */
export function computeUniformFontMetrics(tokens: Token[]): UniformFontMetrics {
  const chordTokens = tokens.filter((t) => t.enabled && t.kind === 'chord');
  const keyTokens = tokens.filter((t) => t.enabled && t.kind === 'key');

  const computeForGroup = (group: Token[]): number | null => {
    if (group.length === 0) return null;

    // Prefer exact PDF font sizes when present (most accurate match to original document)
    const pdfSizes = group
      .map((t) => t.fontSize)
      .filter((s): s is number => s !== undefined && s > 0);
    if (pdfSizes.length > 0) {
      return median(pdfSizes);
    }

    const estimated = group.map(estimateEmSizeFromToken).filter((s) => s > 0);
    return estimated.length > 0 ? median(estimated) : null;
  };

  return {
    chordFontSize: computeForGroup(chordTokens),
    keyFontSize: computeForGroup(keyTokens),
  };
}

/**
 * Pick the exact font size for a single token:
 * - Uses the page's uniform median size so all chords look identical in size.
 * - Preserves an individual token's own PDF font size only when it is intentionally
 *   much larger or smaller (e.g. a chord printed inside a title/footnote, >28% difference).
 */
export function resolveTokenFontSize(
  token: Token,
  metrics: UniformFontMetrics
): number {
  const uniform = token.kind === 'key' ? metrics.keyFontSize : metrics.chordFontSize;
  const own = estimateEmSizeFromToken(token);

  if (!uniform) return Math.max(8, own);

  // For exact PDF tokens, allow genuinely distinct intentional sizes (>28% apart)
  if (token.fontSize && token.fontSize > 0) {
    const ratio = token.fontSize / uniform;
    if (ratio < 0.72 || ratio > 1.28) {
      return Math.max(8, token.fontSize);
    }
  }

  return Math.max(8, uniform);
}

/**
 * Compute alphabetic text baseline Y so chords with and without descenders
 * align on the exact same horizontal baseline.
 */
export function resolveTokenBaselineY(token: Token): number {
  if (token.baselineY !== undefined) {
    return token.baselineY;
  }

  // OCR / manual box: if box contains descenders, baseline sits above bottom edge
  if (hasDescenderGlyph(token.text)) {
    return token.bbox.y + token.bbox.height * 0.78;
  }
  // Cap-height-only glyphs (e.g. "C", "G", "Am"): bottom of box IS the baseline
  return token.bbox.y + token.bbox.height * 0.96;
}
