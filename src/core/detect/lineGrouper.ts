import { isChordSymbol, isKeyLabel, normalizeMusicalText } from '../music';
import type { BBox, DetectionSource, RawSpan, Token } from '../types';

let tokenCounter = 0;

export function createTokenId(prefix = 'tok'): string {
  tokenCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${tokenCounter}`;
}

function mergeBBoxes(boxes: BBox[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const b of boxes) {
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

/** Group spans whose vertical centers fall on the same horizontal text line. */
function groupIntoLines(spans: RawSpan[]): RawSpan[][] {
  const valid = spans
    .map((s) => ({ ...s, text: s.text.trim() }))
    .filter((s) => s.text.length > 0 && s.bbox.width > 0 && s.bbox.height > 0);

  if (valid.length === 0) return [];

  valid.sort((a, b) => {
    const cyA = a.bbox.y + a.bbox.height / 2;
    const cyB = b.bbox.y + b.bbox.height / 2;
    return cyA - cyB || a.bbox.x - b.bbox.x;
  });

  const lines: RawSpan[][] = [];

  for (const span of valid) {
    const spanCy = span.bbox.y + span.bbox.height / 2;
    let matchedLine: RawSpan[] | null = null;

    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      const ref = line[line.length - 1];
      const refCy = ref.bbox.y + ref.bbox.height / 2;
      const maxH = Math.max(ref.bbox.height, span.bbox.height);
      if (Math.abs(spanCy - refCy) <= maxH * 0.6) {
        matchedLine = line;
        break;
      }
      if (spanCy - refCy > maxH * 2) break;
    }

    if (matchedLine) {
      matchedLine.push(span);
    } else {
      lines.push([span]);
    }
  }

  for (const line of lines) {
    line.sort((a, b) => a.bbox.x - b.bbox.x);
  }

  return lines;
}

function pickFontSize(a?: number, b?: number): number | undefined {
  if (a !== undefined && b !== undefined) return Math.max(a, b);
  return a ?? b;
}

function pickBaselineY(a?: number, b?: number): number | undefined {
  if (a !== undefined && b !== undefined) return (a + b) / 2;
  return a ?? b;
}

/**
 * Merge adjacent spans that belong to the same unspaced cluster
 * (e.g. PDF splits "1=Eb" into ["1", "=", "Eb"] or "F#m7" into ["F", "#", "m7"]).
 */
function mergeAdjacentClusters(line: RawSpan[]): RawSpan[] {
  if (line.length <= 1) return line;

  const merged: RawSpan[] = [];
  let current: RawSpan = { ...line[0], bbox: { ...line[0].bbox } };

  for (let i = 1; i < line.length; i += 1) {
    const next = line[i];
    const currentRight = current.bbox.x + current.bbox.width;
    const gap = next.bbox.x - currentRight;
    const avgHeight = (current.bbox.height + next.bbox.height) / 2;

    const currNorm = normalizeMusicalText(current.text);
    const nextNorm = normalizeMusicalText(next.text);

    // Join tightly spaced spans, or slightly wider around "=", ":", "/", "#", "b"
    const isOperatorJoin =
      /[=:/#b]$/.test(currNorm) || /^[=:/#b]/.test(nextNorm);
    const maxGap = isOperatorJoin ? avgHeight * 0.9 : avgHeight * 0.32;

    const isKeyPrefixJoin =
      /^(?:[16]|key)$/i.test(currNorm) && /^[=:]/.test(nextNorm);

    if (gap <= maxGap && (gap >= -avgHeight * 0.5 || isOperatorJoin) && (isKeyPrefixJoin || !/\s/.test(current.text) || isOperatorJoin)) {
      const needsSpaceAfterColon = currNorm.endsWith(':') && gap > avgHeight * 0.25;
      current = {
        text: needsSpaceAfterColon ? `${current.text} ${next.text}` : `${current.text}${next.text}`,
        bbox: mergeBBoxes([current.bbox, next.bbox]),
        confidence: Math.min(current.confidence, next.confidence),
        fontBold: current.fontBold || next.fontBold,
        fontFamily: current.fontFamily || next.fontFamily,
        fontSize: pickFontSize(current.fontSize, next.fontSize),
        baselineY: pickBaselineY(current.baselineY, next.baselineY),
      };
    } else {
      merged.push(current);
      current = { ...next, bbox: { ...next.bbox } };
    }
  }

  merged.push(current);
  return merged;
}

/** Handle two-span key labels like ["Key:", "Bb"] or ["1=", "C"]. */
function combineKeyPairs(clusters: RawSpan[]): RawSpan[] {
  const result: RawSpan[] = [];
  let i = 0;

  while (i < clusters.length) {
    const curr = clusters[i];
    const next = clusters[i + 1];

    if (next) {
      const currNorm = normalizeMusicalText(curr.text);
      const nextNorm = normalizeMusicalText(next.text);
      const gap = next.bbox.x - (curr.bbox.x + curr.bbox.width);
      const avgH = (curr.bbox.height + next.bbox.height) / 2;

      const combined = `${currNorm} ${nextNorm}`;
      const tightCombined = `${currNorm}${nextNorm}`;
      if (gap < avgH * 2.5 && (isKeyLabel(combined) || isKeyLabel(tightCombined))) {
        const displayJoin = /[=:]$/.test(currNorm)
          ? (currNorm.includes(':') ? `${curr.text} ${next.text}` : `${curr.text}${next.text}`)
          : `${curr.text} ${next.text}`;
        result.push({
          text: displayJoin,
          bbox: mergeBBoxes([curr.bbox, next.bbox]),
          confidence: Math.min(curr.confidence, next.confidence),
          fontBold: curr.fontBold || next.fontBold,
          fontFamily: curr.fontFamily || next.fontFamily,
          fontSize: pickFontSize(curr.fontSize, next.fontSize),
          baselineY: pickBaselineY(curr.baselineY, next.baselineY),
        });
        i += 2;
        continue;
      }
    }

    result.push(curr);
    i += 1;
  }

  return result;
}

/**
 * Split a merged cluster by whitespace if it contains multiple space-separated tokens,
 * estimating sub-bounding-boxes proportionally by character width.
 */
function splitWhitespaceIfNeeded(span: RawSpan): RawSpan[] {
  if (isKeyLabel(span.text) || !/\s/.test(span.text)) {
    return [span];
  }

  const parts = span.text.split(/(\s+)/);
  const totalLen = span.text.length;
  if (totalLen === 0) return [];

  const result: RawSpan[] = [];
  let cursor = 0;

  for (const part of parts) {
    if (part.trim().length > 0) {
      const startRatio = cursor / totalLen;
      const widthRatio = part.length / totalLen;
      result.push({
        text: part,
        bbox: {
          x: span.bbox.x + span.bbox.width * startRatio,
          y: span.bbox.y,
          width: Math.max(1, span.bbox.width * widthRatio),
          height: span.bbox.height,
        },
        confidence: span.confidence,
        fontBold: span.fontBold,
        fontFamily: span.fontFamily,
        fontSize: span.fontSize,
        baselineY: span.baselineY,
      });
    }
    cursor += part.length;
  }

  return result;
}

/**
 * Classify a line's context to distinguish chord lines from lyric/prose lines.
 */
function analyzeLineContext(clusters: RawSpan[]): {
  chordCount: number;
  nonChordCount: number;
  isChordLine: boolean;
  isLyricLine: boolean;
} {
  let nonChordCount = 0;
  let chordCount = 0;
  let hasKeyLabel = false;

  for (const c of clusters) {
    const norm = normalizeMusicalText(c.text);
    if (!norm) continue;
    if (isKeyLabel(norm)) {
      hasKeyLabel = true;
      continue;
    }
    if (/^[1-7b#().\-_/|]+$/.test(norm)) continue; // Jianpu melody digits
    if (isChordSymbol(norm)) {
      chordCount += 1;
      continue;
    }
    if (/[a-z]{2,}|[\u4e00-\u9fa5]/.test(norm)) {
      nonChordCount += 1;
    } else if (norm.length >= 2) {
      nonChordCount += 1;
    }
  }

  const isChordLine = !hasKeyLabel && chordCount >= 2 && chordCount >= nonChordCount;
  const isLyricLine = !hasKeyLabel && nonChordCount >= 2 && nonChordCount > chordCount;

  return { chordCount, nonChordCount, isChordLine, isLyricLine };
}

export function extractTokensFromSpans(
  spans: RawSpan[],
  pageIndex: number,
  source: DetectionSource
): Token[] {
  const lines = groupIntoLines(spans);
  const tokens: Token[] = [];

  for (const line of lines) {
    const rawMerged = mergeAdjacentClusters(line).flatMap(splitWhitespaceIfNeeded);
    const clusters = combineKeyPairs(rawMerged);
    const lineCtx = analyzeLineContext(clusters);

    for (const cluster of clusters) {
      const clean = cluster.text.trim();
      if (!clean) continue;

      if (isKeyLabel(clean)) {
        tokens.push({
          id: createTokenId('key'),
          pageIndex,
          text: clean,
          kind: 'key',
          bbox: cluster.bbox,
          confidence: cluster.confidence,
          source,
          enabled: true,
          fontBold: cluster.fontBold,
          fontFamily: cluster.fontFamily,
          fontSize: cluster.fontSize,
          baselineY: cluster.baselineY,
        });
        continue;
      }

      if (isChordSymbol(clean)) {
        const norm = normalizeMusicalText(clean);
        const isSingleLetter = /^[A-G]$/.test(norm);

        // On lyric/prose lines, skip ambiguous single-letter hits (e.g. "A", or Chinese "医" misread as "E")
        if (lineCtx.isLyricLine && (isSingleLetter || norm === 'Am')) {
          continue;
        }

        // For OCR: allow lower confidence on real chord lines (so isolated "C"/"F"/"G" aren't dropped!),
        // but stay strict on isolated single-letter hits outside chord lines.
        if (source === 'ocr' && isSingleLetter) {
          const minConf = lineCtx.isChordLine ? 0.3 : 0.72;
          if (cluster.confidence < minConf) continue;
        }

        tokens.push({
          id: createTokenId('chd'),
          pageIndex,
          text: clean,
          kind: 'chord',
          bbox: cluster.bbox,
          confidence: cluster.confidence,
          source,
          enabled: true,
          fontBold: cluster.fontBold,
          fontFamily: cluster.fontFamily,
          fontSize: cluster.fontSize,
          baselineY: cluster.baselineY,
        });
      }
    }
  }

  return tokens;
}

/**
 * Extract Chinese key labels such as "（G原调）", "（F调）", "F调", or "原调G"
 * from split `chi_sim` OCR spans (which often emit one character per word).
 */
export function extractChineseKeyTokensFromSpans(
  spans: RawSpan[],
  pageIndex: number,
  referenceKeyHeight?: number
): Token[] {
  const lines = groupIntoLines(spans);
  const found: Token[] = [];

  for (const line of lines) {
    let i = 0;
    while (i < line.length) {
      let best: { end: number; text: string; bbox: BBox; confidence: number } | null = null;

      // Try longest contiguous window first (e.g. ["（", "G", "原", "调", "）"] -> "（G原调）")
      const maxWin = Math.min(line.length, i + 7);
      for (let end = maxWin; end > i; end -= 1) {
        const windowSpans = line.slice(i, end);

        // Ensure adjacent spans sit reasonably close together on the same line
        let contiguous = true;
        for (let k = 1; k < windowSpans.length; k += 1) {
          const prev = windowSpans[k - 1];
          const curr = windowSpans[k];
          const gap = curr.bbox.x - (prev.bbox.x + prev.bbox.width);
          const avgH = (prev.bbox.height + curr.bbox.height) / 2;
          if (gap > avgH * 1.4 || gap < -avgH * 0.6) {
            contiguous = false;
            break;
          }
        }
        if (!contiguous) continue;

        const joined = windowSpans
          .map((s) => s.text.trim())
          .join('')
          // Normalize ASCII parens mismatch sometimes emitted by chi_sim
          .replace(/^[(（]([A-Ga-g][#b♯♭]?(?:原調|原调|調|调))[)）]$/, '（$1）');

        if (!/[\u4e00-\u9fa5]/.test(joined)) continue;
        if (!isKeyLabel(joined)) continue;

        const bbox = mergeBBoxes(windowSpans.map((s) => s.bbox));
        const avgConf =
          windowSpans.reduce((sum, s) => sum + s.confidence, 0) / windowSpans.length;
        best = { end, text: joined, bbox, confidence: avgConf };
        break;
      }

      if (best) {
        // Large title key labels (e.g. bold title "（G原调）") default to bold
        const looksLikeBoldTitle =
          referenceKeyHeight !== undefined &&
          referenceKeyHeight > 0 &&
          best.bbox.height > referenceKeyHeight * 1.35;

        found.push({
          id: createTokenId('key'),
          pageIndex,
          text: best.text,
          kind: 'key',
          bbox: best.bbox,
          confidence: best.confidence,
          source: 'ocr',
          enabled: true,
          fontBold: looksLikeBoldTitle,
        });
        i = best.end;
      } else {
        i += 1;
      }
    }
  }

  return found;
}
