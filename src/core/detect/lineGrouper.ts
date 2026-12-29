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

export interface ExtractTokensOptions {
  /** Minimum OCR confidence threshold in range 0..1 (default 0.35) */
  minConfidence?: number;
}

/**
 * Character width weight for proportional sub-bbox estimation when exact symbol boxes
 * are unavailable (CJK/full-width chars are roughly square; ASCII is narrower).
 */
function charWidthWeight(ch: string): number {
  return /[\u3000-\u303f\u4e00-\u9fa5\uff00-\uffef]/.test(ch) ? 1.0 : 0.58;
}

function estimateCharBoxes(span: RawSpan): Array<{ ch: string; bbox: BBox; confidence: number }> {
  const chars = Array.from(span.text);
  if (chars.length === 0) return [];

  // Use exact OCR symbol boxes when they match the span characters
  if (span.symbols && span.symbols.length === chars.length) {
    return chars.map((ch, idx) => ({
      ch,
      bbox: span.symbols![idx].bbox,
      confidence: span.confidence,
    }));
  }

  // Fallback: proportional width split across span.bbox
  const weights = chars.map(charWidthWeight);
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1;
  let cursor = 0;
  return chars.map((ch, idx) => {
    const startRatio = cursor / totalWeight;
    const widthRatio = weights[idx] / totalWeight;
    cursor += weights[idx];
    return {
      ch,
      bbox: {
        x: span.bbox.x + span.bbox.width * startRatio,
        y: span.bbox.y,
        width: Math.max(1, span.bbox.width * widthRatio),
        height: span.bbox.height,
      },
      confidence: span.confidence,
    };
  });
}

function normalizeFullWidthLettersForRegex(text: string): string {
  return text
    .replace(/[\uFF21-\uFF3A\uFF41-\uFF5A]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
    )
    .replace(/♯/g, '#')
    .replace(/♭/g, 'b');
}

const CHINESE_KEY_SUBSTRING_REGEX =
  /(?:[（(\[【《〈「『<]+\s*[b#]?[A-Ga-g][b#]?\s*(?:m|min|major|minor)?\s*(?:原調|原调|調|调)\s*[）)\]】》〉」』>]+|[（(\[【《〈「『<]+\s*(?:原調|原调|調|调)\s*[:=：＝]?\s*[b#]?[A-Ga-g][b#]?\s*[）)\]】》〉」』>]+|(?<![A-Za-z])[b#]?[A-Ga-g][b#]?\s*(?:\((?:原調|原调)\)|（(?:原調|原调)）|原調|原调|調|调)|(?:原調|原调|調|调)\s*[:=：＝]?\s*[b#]?[A-Ga-g][b#]?(?![A-Za-z]))/gi;

function normalizeChineseKeyMatch(raw: string): string {
  // Collapse OCR duplicate/misread Chinese brackets like "《〈F调)" -> "（F调）"
  const trimmed = raw.trim();
  const bracketedSuffix =
    /^[（(\[【《〈「『<]+\s*([A-Ga-g][#b♯♭]?(?:m|min|major|minor)?\s*(?:原調|原调|調|调))\s*[）)\]】》〉」』>]+$/.exec(
      trimmed
    );
  if (bracketedSuffix) {
    return `（${bracketedSuffix[1].trim()}）`;
  }
  const bracketedPrefix =
    /^[（(\[【《〈「『<]+\s*((?:原調|原调|調|调)\s*[:=：＝]?\s*[A-Ga-g][#b♯♭]?)\s*[）)\]】》〉」』>]+$/.exec(
      trimmed
    );
  if (bracketedPrefix) {
    return `（${bracketedPrefix[1].trim()}）`;
  }
  return trimmed;
}

function extractChineseKeyMatchesFromSpanSequence(
  spans: RawSpan[],
  pageIndex: number,
  source: DetectionSource,
  referenceKeyHeight?: number,
  minConfidence = 0.2
): Token[] {
  if (spans.length === 0) return [];

  // Split a line into contiguous chunks.
  // Note: chi_sim occasionally emits overlapping word bboxes (e.g. "《〈F" extending past "调"),
  // so allow negative gaps rather than splitting a real title key label in half.
  const chunks: RawSpan[][] = [[spans[0]]];
  for (let i = 1; i < spans.length; i += 1) {
    const prev = spans[i - 1];
    const curr = spans[i];
    const gap = curr.bbox.x - (prev.bbox.x + prev.bbox.width);
    const avgH = (prev.bbox.height + curr.bbox.height) / 2;
    if (gap > avgH * 2.2) {
      chunks.push([curr]);
    } else {
      chunks[chunks.length - 1].push(curr);
    }
  }

  const found: Token[] = [];

  for (const chunk of chunks) {
    const charEntries: Array<{ ch: string; bbox: BBox; confidence: number; fontBold?: boolean; fontSize?: number; baselineY?: number }> = [];
    for (const span of chunk) {
      const boxes = estimateCharBoxes(span);
      for (const b of boxes) {
        charEntries.push({
          ...b,
          fontBold: span.fontBold,
          fontSize: span.fontSize,
          baselineY: span.baselineY,
        });
      }
    }

    const rawText = charEntries.map((c) => c.ch).join('');
    if (!/(?:原調|原调|調|调)/.test(rawText)) continue;

    // Preserve 1:1 char length while normalizing full-width Latin letters and accidentals
    const normText = charEntries
      .map((c) => normalizeFullWidthLettersForRegex(c.ch))
      .join('');

    CHINESE_KEY_SUBSTRING_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CHINESE_KEY_SUBSTRING_REGEX.exec(normText)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      const slice = charEntries.slice(start, end);
      if (slice.length === 0) continue;

      const matchedRaw = normalizeChineseKeyMatch(slice.map((c) => c.ch).join(''));
      if (!isKeyLabel(matchedRaw)) continue;

      const avgConf = slice.reduce((sum, c) => sum + c.confidence, 0) / slice.length;
      if (source === 'ocr' && avgConf < minConfidence) continue;

      const bbox = mergeBBoxes(slice.map((c) => c.bbox));
      const explicitBold = slice.some((c) => c.fontBold);
      const looksLikeBoldTitle =
        explicitBold ||
        (referenceKeyHeight !== undefined &&
          referenceKeyHeight > 0 &&
          bbox.height > referenceKeyHeight * 1.25);

      const fontSize = slice.reduce<number | undefined>((acc, c) => pickFontSize(acc, c.fontSize), undefined);
      const baselineY = slice.find((c) => c.baselineY !== undefined)?.baselineY;

      found.push({
        id: createTokenId('key'),
        pageIndex,
        text: matchedRaw,
        kind: 'key',
        bbox,
        confidence: avgConf,
        source,
        enabled: true,
        fontBold: looksLikeBoldTitle,
        fontSize,
        baselineY,
      });
    }
  }

  return found;
}

export function extractTokensFromSpans(
  spans: RawSpan[],
  pageIndex: number,
  source: DetectionSource,
  options: ExtractTokensOptions = {}
): Token[] {
  const minConfidence = options.minConfidence ?? 0.35;
  const lines = groupIntoLines(spans);
  const tokens: Token[] = [];

  for (const line of lines) {
    const rawMerged = mergeAdjacentClusters(line).flatMap(splitWhitespaceIfNeeded);
    const clusters = combineKeyPairs(rawMerged);
    const lineCtx = analyzeLineContext(clusters);

    for (const cluster of clusters) {
      let clean = cluster.text.trim();
      if (!clean) continue;

      // Also repair merged OCR slash-chord misreads like ["A/C", "H"] -> "A/CH" -> "A/C#"
      // and flanked/doubled sharp artifacts like "CH#Hm7" -> "C#m7" or "A/CH#" -> "A/C#"
      if (source === 'ocr') {
        clean = clean
          .replace(/^([A-G])[H#]*#[H#]*/, '$1#')
          .replace(/^([A-G](?:#|b)?\/[A-G])[H#]*#[H#]*/, '$1#')
          .replace(/^([A-G](?:#|b)?\/[A-G])[Hh4+¥*†‡](?=$|[)\]])/, '$1#')
          .replace(/^([A-G])H(?=(?:m|maj|min|dim|aug|sus|add|[0-9]|\/))/, '$1#')
          .replace(/^(A)(C)(?:[H#]*#[H#]*|[Hh])$/, '$1/$2#')
          .replace(/^(D)(F)(?:[H#]*#[H#]*|[Hh])$/, '$1/$2#')
          .replace(/^(E)(G)(?:[H#]*#[H#]*|[Hh])$/, '$1/$2#')
          .replace(/^(B)(D)(?:[H#]*#[H#]*|[Hh])$/, '$1/$2#')
          .replace(/^([A-G](?:#|b)?(?:sus[24]))[dD](?=$|\/)/, '$1')
          .replace(/^([A-G](?:#|b)?)[a4]d[dq]d([29])(?=$|\/)/, '$1add$2');
      }

      if (isKeyLabel(clean)) {
        if (source === 'ocr' && cluster.confidence < minConfidence) continue;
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

      // Catch embedded Chinese title key labels such as "唯有耶稣（赞美之泉）（G原调）"
      // (important for both digital PDFs and mixed OCR spans).
      if (/[\u4e00-\u9fa5]/.test(clean) && /(?:原調|原调|調|调)/.test(clean)) {
        const embeddedKeys = extractChineseKeyMatchesFromSpanSequence(
          [cluster],
          pageIndex,
          source,
          undefined,
          minConfidence
        );
        if (embeddedKeys.length > 0) {
          tokens.push(...embeddedKeys);
          continue;
        }
      }

      if (isChordSymbol(clean)) {
        const norm = normalizeMusicalText(clean);
        const isSingleLetter = /^[A-G]$/.test(norm);

        // On lyric/prose lines, skip ambiguous single-letter hits (e.g. "A", or Chinese "医" misread as "E")
        if (lineCtx.isLyricLine && (isSingleLetter || norm === 'Am')) {
          continue;
        }

        if (source === 'ocr') {
          if (isSingleLetter) {
            // Respect the user's confidence roller on chord lines; stay stricter outside chord lines
            const singleMinConf = lineCtx.isChordLine
              ? minConfidence
              : Math.max(minConfidence, Math.min(0.72, minConfidence + 0.25));
            if (cluster.confidence < singleMinConf) continue;
          } else if (cluster.confidence < minConfidence) {
            continue;
          }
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

export interface ChineseKeyAnchor {
  /** Tight bounding box covering the whole label including brackets (e.g. （G原调）) */
  fullBBox: BBox;
  /** Tight bounding box of the key letter glyph(s) (e.g. G or Bb) */
  keyBBox: BBox;
  /** Hard horizontal clamp limits so neighboring bracket/Chinese strokes don't leak into the crop */
  leftLimitX: number;
  rightLimitX: number;
  /** True when the anchor sits inside any bracket (including misread 《 》 〈 〉) */
  bracketed: boolean;
  /** 'suffix' for （G原调） / G调, 'prefix' for （原调G） / 原调:G */
  position: 'suffix' | 'prefix';
  /** e.g. "原调" or "调" */
  labelWord: string;
  /** Average confidence of the Chinese anchor characters (0..1) */
  confidence: number;
}

const OPEN_BRACKET_RE = /^[（(《〈\[【「『<]$/;
const CLOSE_BRACKET_RE = /^[）)》〉\]】」』>]$/;

/**
 * Find occurrences of Chinese key label words (`原调`, `原調`, `调`, `調`) in `chi_sim` spans
 * along with the exact bounding box of the adjacent key glyph(s), even when `chi_sim`
 * misread the key letter (e.g. `G` -> `6`) or the brackets (e.g. `（` -> `《`).
 */
export function findChineseKeyAnchors(spans: RawSpan[]): ChineseKeyAnchor[] {
  const lines = groupIntoLines(spans);
  const anchors: ChineseKeyAnchor[] = [];

  for (const line of lines) {
    const charEntries: Array<{ ch: string; bbox: BBox; confidence: number }> = [];
    for (const span of line) {
      for (const b of estimateCharBoxes(span)) {
        charEntries.push(b);
      }
    }
    if (charEntries.length < 2) continue;

    const lineText = charEntries.map((c) => c.ch).join('');
    const anchorRe = /(原調|原调|調|调)/g;
    let match: RegExpExecArray | null;

    while ((match = anchorRe.exec(lineText)) !== null) {
      const aStart = match.index;
      const aEnd = aStart + match[0].length;
      const anchorSlice = charEntries.slice(aStart, aEnd);
      const anchorHeight =
        anchorSlice.reduce((sum, c) => sum + c.bbox.height, 0) / anchorSlice.length;
      const anchorConf =
        anchorSlice.reduce((sum, c) => sum + c.confidence, 0) / anchorSlice.length;
      const anchorLeft = anchorSlice[0].bbox.x;
      const anchorRight = anchorSlice[anchorSlice.length - 1].bbox.x + anchorSlice[anchorSlice.length - 1].bbox.width;

      // Try suffix form first: [open?] [key 1..3 chars] 原调/调 [close?]
      let kEnd = aStart;
      while (kEnd > 0 && /\s/.test(charEntries[kEnd - 1].ch)) kEnd -= 1;

      let kStart = kEnd;
      let count = 0;
      while (kStart > 0 && count < 3) {
        const ch = charEntries[kStart - 1].ch;
        if (OPEN_BRACKET_RE.test(ch) || CLOSE_BRACKET_RE.test(ch) || /[\u4e00-\u9fa5]/.test(ch)) {
          break;
        }
        const prevRight = charEntries[kStart - 1].bbox.x + charEntries[kStart - 1].bbox.width;
        const currLeft = kStart < charEntries.length ? charEntries[kStart].bbox.x : anchorLeft;
        if (currLeft - prevRight > anchorHeight * 1.4) break;
        kStart -= 1;
        count += 1;
      }

      if (kStart < kEnd) {
        const keySlice = charEntries.slice(kStart, kEnd).filter((c) => c.ch.trim().length > 0);
        const keyRight = keySlice[keySlice.length - 1].bbox.x + keySlice[keySlice.length - 1].bbox.width;
        const keyLeft = keySlice[0].bbox.x;
        if (keySlice.length > 0 && anchorLeft - keyRight <= anchorHeight * 1.5) {
          let openIdx: number | null = null;
          let probe = kStart - 1;
          while (probe >= 0 && /\s/.test(charEntries[probe].ch)) probe -= 1;
          if (probe >= 0 && OPEN_BRACKET_RE.test(charEntries[probe].ch)) {
            const bRight = charEntries[probe].bbox.x + charEntries[probe].bbox.width;
            if (keyLeft - bRight <= anchorHeight * 1.2) {
              openIdx = probe;
            }
          }

          let closeIdx: number | null = null;
          probe = aEnd;
          while (probe < charEntries.length && /\s/.test(charEntries[probe].ch)) probe += 1;
          if (probe < charEntries.length && CLOSE_BRACKET_RE.test(charEntries[probe].ch)) {
            if (charEntries[probe].bbox.x - anchorRight <= anchorHeight * 1.2) {
              closeIdx = probe;
            }
          }

          const fullStart = openIdx ?? kStart;
          const fullEnd = closeIdx !== null ? closeIdx + 1 : aEnd;
          const leftLimitX =
            openIdx !== null
              ? charEntries[openIdx].bbox.x + charEntries[openIdx].bbox.width
              : kStart > 0
              ? charEntries[kStart - 1].bbox.x + charEntries[kStart - 1].bbox.width
              : 0;

          const rawKeyBBox = mergeBBoxes(keySlice.map((c) => c.bbox));
          const clampedRight = Math.min(rawKeyBBox.x + rawKeyBBox.width, anchorLeft);
          const keyBBox: BBox = {
            x: rawKeyBBox.x,
            y: rawKeyBBox.y,
            width: Math.max(1, clampedRight - rawKeyBBox.x),
            height: rawKeyBBox.height,
          };

          anchors.push({
            fullBBox: mergeBBoxes(charEntries.slice(fullStart, fullEnd).map((c) => c.bbox)),
            keyBBox,
            leftLimitX,
            rightLimitX: anchorLeft,
            bracketed: openIdx !== null || closeIdx !== null,
            position: 'suffix',
            labelWord: match[0],
            confidence: anchorConf,
          });
          continue;
        }
      }

      // Fallback: prefix form [open?] 原调/调 [: =]? [key 1..3 chars] [close?]
      let pStart = aEnd;
      while (pStart < charEntries.length && /[\s:=：＝]/.test(charEntries[pStart].ch)) pStart += 1;
      let pEnd = pStart;
      let pCount = 0;
      while (pEnd < charEntries.length && pCount < 3) {
        const ch = charEntries[pEnd].ch;
        if (OPEN_BRACKET_RE.test(ch) || CLOSE_BRACKET_RE.test(ch) || /[\u4e00-\u9fa5]/.test(ch)) {
          break;
        }
        pEnd += 1;
        pCount += 1;
      }

      if (pStart < pEnd) {
        const keySlice = charEntries.slice(pStart, pEnd).filter((c) => c.ch.trim().length > 0);
        if (keySlice.length > 0 && keySlice[0].bbox.x - anchorRight <= anchorHeight * 1.5) {
          let openIdx: number | null = null;
          let probe = aStart - 1;
          while (probe >= 0 && /\s/.test(charEntries[probe].ch)) probe -= 1;
          if (probe >= 0 && OPEN_BRACKET_RE.test(charEntries[probe].ch)) {
            openIdx = probe;
          }
          let closeIdx: number | null = null;
          probe = pEnd;
          while (probe < charEntries.length && /\s/.test(charEntries[probe].ch)) probe += 1;
          if (probe < charEntries.length && CLOSE_BRACKET_RE.test(charEntries[probe].ch)) {
            closeIdx = probe;
          }
          const fullStart = openIdx ?? aStart;
          const fullEnd = closeIdx !== null ? closeIdx + 1 : pEnd;
          const rightLimitX =
            closeIdx !== null ? charEntries[closeIdx].bbox.x : Infinity;

          anchors.push({
            fullBBox: mergeBBoxes(charEntries.slice(fullStart, fullEnd).map((c) => c.bbox)),
            keyBBox: mergeBBoxes(keySlice.map((c) => c.bbox)),
            leftLimitX: anchorRight,
            rightLimitX,
            bracketed: openIdx !== null || closeIdx !== null,
            position: 'prefix',
            labelWord: match[0],
            confidence: anchorConf,
          });
        }
      }
    }
  }

  return anchors;
}

/**
 * Extract Chinese key labels such as "（G原调）", "（F调）", "F调", or "原调G"
 * from `chi_sim` OCR spans (handles both split per-character words and merged title phrases).
 */
export function extractChineseKeyTokensFromSpans(
  spans: RawSpan[],
  pageIndex: number,
  referenceKeyHeight?: number,
  options: ExtractTokensOptions = {}
): Token[] {
  // chi_sim often scores mixed Latin+Chinese slightly lower than pure English
  const effectiveMinConf =
    options.minConfidence !== undefined
      ? Math.max(0.05, options.minConfidence - 0.15)
      : 0.15;

  const lines = groupIntoLines(spans);
  const found: Token[] = [];

  for (const line of lines) {
    const lineTokens = extractChineseKeyMatchesFromSpanSequence(
      line,
      pageIndex,
      'ocr',
      referenceKeyHeight,
      effectiveMinConf
    );
    found.push(...lineTokens);
  }

  return found;
}
