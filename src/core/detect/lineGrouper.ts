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
 * Determine whether a line looks like lyric prose rather than a chord line.
 * Helps avoid falsely flagging words like "A" or "Am" inside lyrics.
 */
function isLikelyLyricLine(clusters: RawSpan[]): boolean {
  if (clusters.length < 3) return false;

  let nonMusicalWords = 0;
  let chordCount = 0;

  for (const c of clusters) {
    const norm = normalizeMusicalText(c.text);
    if (isKeyLabel(norm)) return false;
    if (/^[1-7b#().\-_/|]+$/.test(norm)) continue; // Jianpu melody digits
    if (isChordSymbol(norm)) {
      chordCount += 1;
      continue;
    }
    if (/[a-z]{2,}/.test(norm)) {
      nonMusicalWords += 1;
    }
  }

  return nonMusicalWords >= 2 && nonMusicalWords > chordCount;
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
    const lyricLine = isLikelyLyricLine(clusters);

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
        // On prose lyric lines, skip ambiguous single-letter "A" / "Am" words
        if (lyricLine && (norm === 'A' || norm === 'Am')) {
          continue;
        }
        // Skip low-confidence single-letter OCR hits (often Chinese glyphs like "医" misread as "E")
        if (source === 'ocr' && /^[A-G]$/.test(norm) && cluster.confidence < 0.72) {
          continue;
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
