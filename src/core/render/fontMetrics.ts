import type { Token } from '../types';

/**
 * Rough ratio of glyph bounding-box height to CSS font em-size for typical sans-serif fonts.
 * - Cap-height-only text (e.g. "C", "G", "Am", "D7") spans ~0.72 of em-size.
 * - Text with descenders or tall punctuation (e.g. "Fmaj7", "G/B", "(Em7)") spans ~0.92 of em-size.
 * - Text with sharp/flat glyphs (e.g. "F#", "Bb") sits slightly taller at ~0.82 of em-size.
 */
const DESCENDER_PATTERN = /[gjpqy()/[\]°ø]/;
const ACCIDENTAL_OR_DIGIT_PATTERN = /[#b♯♭]/;
const CJK_OR_FULLWIDTH_PATTERN = /[\u3000-\u303f\u4e00-\u9fa5\uff00-\uffef]/;

export function hasDescenderGlyph(text: string): boolean {
  return DESCENDER_PATTERN.test(text);
}

export function hasCjkOrFullWidthGlyph(text: string): boolean {
  return CJK_OR_FULLWIDTH_PATTERN.test(text);
}

export function estimateEmSizeFromToken(token: Pick<Token, 'text' | 'bbox' | 'fontSize'>): number {
  if (token.fontSize && token.fontSize > 0) {
    return token.fontSize;
  }

  const h = token.bbox.height;
  if (hasCjkOrFullWidthGlyph(token.text)) {
    return h / 0.94;
  }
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
  const chordTokens = tokens.filter((t) => t.enabled && t.kind === 'chord' && !t.customFontSize);
  const keyTokens = tokens.filter((t) => t.enabled && t.kind === 'key' && !t.customFontSize);

  const computeForGroup = (group: Token[], excludeCjkIfMixed = false): number | null => {
    if (group.length === 0) return null;

    // Prefer auto-detected tokens over manual boxes so a hand-drawn box
    // snaps to the exact same size as existing detected chords/keys.
    const autoOnly = group.filter((t) => t.source !== 'manual');
    let basis = autoOnly.length > 0 ? autoOnly : group;

    // Keep large Chinese title keys (e.g. （G原调）) separate from small "1=G" keys
    if (excludeCjkIfMixed) {
      const nonCjk = basis.filter((t) => !hasCjkOrFullWidthGlyph(t.text));
      if (nonCjk.length > 0) {
        basis = nonCjk;
      }
    }

    // Prefer exact PDF font sizes when present (most accurate match to original document)
    const pdfSizes = basis
      .map((t) => t.fontSize)
      .filter((s): s is number => s !== undefined && s > 0);
    if (pdfSizes.length > 0) {
      return median(pdfSizes);
    }

    const estimated = basis.map(estimateEmSizeFromToken).filter((s) => s > 0);
    return estimated.length > 0 ? median(estimated) : null;
  };

  return {
    chordFontSize: computeForGroup(chordTokens),
    keyFontSize: computeForGroup(keyTokens, true),
  };
}

/**
 * Pick the exact font size for a single token:
 * - Uses the page's uniform median size so all chords look identical in size.
 * - Preserves an individual token's own PDF font size only when it is intentionally
 *   much larger or smaller (e.g. a chord printed inside a title/footnote, >28% difference).
 * - For manually drawn key labels (e.g. a large title "（F调）"), also preserve the
 *   drawn height when it differs noticeably (>25%) from the small "1=F" key label.
 */
export function resolveTokenFontSize(
  token: Token,
  metrics: UniformFontMetrics
): number {
  // User-customized font size always wins
  if (token.customFontSize && token.fontSize && token.fontSize > 0) {
    return Math.max(6, token.fontSize);
  }

  const own = estimateEmSizeFromToken(token);

  // Free text uses its own box height directly
  if (token.kind === 'text') {
    return Math.max(6, own);
  }

  const uniform = token.kind === 'key' ? metrics.keyFontSize : metrics.chordFontSize;
  if (!uniform) return Math.max(6, own);

  // For exact PDF tokens, allow genuinely distinct intentional sizes (>28% apart)
  if (token.fontSize && token.fontSize > 0) {
    const ratio = token.fontSize / uniform;
    if (ratio < 0.72 || ratio > 1.28) {
      return Math.max(6, token.fontSize);
    }
  }

  // Always preserve title size for Chinese key labels (e.g. "（G原调）") or any key label
  // (manual or auto-OCR) whose height differs noticeably from the small "1=G" label.
  if (token.kind === 'key') {
    const ratio = own / uniform;
    if (hasCjkOrFullWidthGlyph(token.text) && (ratio < 0.78 || ratio > 1.22)) {
      return Math.max(6, own);
    }
    if (ratio < 0.75 || ratio > 1.25) {
      return Math.max(6, own);
    }
  }

  return Math.max(6, uniform);
}

/**
 * Compute alphabetic text baseline Y so chords with and without descenders
 * align on the exact same horizontal baseline.
 */
export function resolveTokenBaselineY(token: Token): number {
  if (token.baselineY !== undefined) {
    return token.baselineY;
  }

  // Chinese / full-width title labels sit roughly vertically centered with small bottom margin
  if (hasCjkOrFullWidthGlyph(token.text)) {
    return token.bbox.y + token.bbox.height * 0.84;
  }
  // OCR / manual box: if box contains descenders, baseline sits above bottom edge
  if (hasDescenderGlyph(token.text)) {
    return token.bbox.y + token.bbox.height * 0.78;
  }
  // Cap-height-only glyphs (e.g. "C", "G", "Am"): bottom of box IS the baseline
  return token.bbox.y + token.bbox.height * 0.96;
}
