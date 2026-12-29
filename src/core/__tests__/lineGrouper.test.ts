import { describe, expect, it } from 'vitest';
import {
  extractChineseKeyTokensFromSpans,
  extractTokensFromSpans,
  findChineseKeyAnchors,
} from '../detect/lineGrouper';
import type { RawSpan } from '../types';

describe('lineGrouper span merging & filtering', () => {
  it('merges split key labels like ["1", "=", "C"] and ["Key:", "Bb"]', () => {
    const spans: RawSpan[] = [
      { text: '1', bbox: { x: 40, y: 40, width: 8, height: 14 }, confidence: 1 },
      { text: '=', bbox: { x: 49, y: 40, width: 8, height: 14 }, confidence: 1 },
      { text: 'C', bbox: { x: 58, y: 40, width: 10, height: 14 }, confidence: 1 },
      { text: 'Key:', bbox: { x: 200, y: 40, width: 28, height: 14 }, confidence: 1 },
      { text: 'Bb', bbox: { x: 236, y: 40, width: 16, height: 14 }, confidence: 1 },
    ];

    const tokens = extractTokensFromSpans(spans, 0, 'pdf-text');
    expect(tokens.map((t) => ({ text: t.text, kind: t.kind }))).toEqual([
      { text: '1=C', kind: 'key' },
      { text: 'Key: Bb', kind: 'key' },
    ]);
  });

  it('merges split sharp/slash chords like ["A", "/", "C", "#"]', () => {
    const spans: RawSpan[] = [
      { text: 'A', bbox: { x: 100, y: 120, width: 9, height: 12 }, confidence: 1 },
      { text: '/', bbox: { x: 109, y: 120, width: 4, height: 12 }, confidence: 1 },
      { text: 'C', bbox: { x: 113, y: 120, width: 9, height: 12 }, confidence: 1 },
      { text: '#', bbox: { x: 122, y: 120, width: 7, height: 12 }, confidence: 1 },
      { text: 'Bm7', bbox: { x: 210, y: 120, width: 28, height: 12 }, confidence: 1 },
    ];

    const tokens = extractTokensFromSpans(spans, 0, 'pdf-text');
    expect(tokens.map((t) => t.text)).toEqual(['A/C#', 'Bm7']);
  });

  it('ignores ambiguous "A" inside prose lyric lines while keeping chord-line "A"', () => {
    const lyricSpans: RawSpan[] = [
      { text: 'Sing', bbox: { x: 40, y: 200, width: 30, height: 12 }, confidence: 1 },
      { text: 'A', bbox: { x: 85, y: 200, width: 10, height: 12 }, confidence: 1 },
      { text: 'simple', bbox: { x: 110, y: 200, width: 42, height: 12 }, confidence: 1 },
      { text: 'song', bbox: { x: 165, y: 200, width: 32, height: 12 }, confidence: 1 },
    ];
    expect(extractTokensFromSpans(lyricSpans, 0, 'pdf-text')).toHaveLength(0);

    const chordSpans: RawSpan[] = [
      { text: 'D', bbox: { x: 40, y: 170, width: 10, height: 12 }, confidence: 1 },
      { text: 'A', bbox: { x: 120, y: 170, width: 10, height: 12 }, confidence: 1 },
      { text: 'Bm', bbox: { x: 200, y: 170, width: 20, height: 12 }, confidence: 1 },
      { text: 'G', bbox: { x: 280, y: 170, width: 10, height: 12 }, confidence: 1 },
    ];
    expect(extractTokensFromSpans(chordSpans, 0, 'pdf-text').map((t) => t.text)).toEqual([
      'D',
      'A',
      'Bm',
      'G',
    ]);
  });

  it('drops low-confidence single-letter OCR false positives like Chinese "医" misread as "E"', () => {
    const spans: RawSpan[] = [
      { text: 'F', bbox: { x: 40, y: 100, width: 16, height: 22 }, confidence: 0.96 },
      { text: 'E', bbox: { x: 300, y: 240, width: 22, height: 24 }, confidence: 0.52 },
    ];
    expect(extractTokensFromSpans(spans, 0, 'ocr').map((t) => t.text)).toEqual(['F']);
  });

  it('keeps lower-confidence isolated "C"/"F"/"G" on a real chord line while dropping "E" on a Chinese lyric line', () => {
    const spans: RawSpan[] = [
      // Chord line: C has lower OCR confidence (0.48), should still be kept!
      { text: 'G', bbox: { x: 40, y: 100, width: 16, height: 22 }, confidence: 0.94 },
      { text: 'D/F#', bbox: { x: 120, y: 100, width: 38, height: 24 }, confidence: 0.92 },
      { text: 'C', bbox: { x: 240, y: 100, width: 16, height: 22 }, confidence: 0.48 },
      { text: 'Am', bbox: { x: 320, y: 100, width: 26, height: 22 }, confidence: 0.95 },
      // Lyric line with Chinese characters + misread "E" ("医")
      { text: '耶稣', bbox: { x: 40, y: 190, width: 42, height: 22 }, confidence: 0.6 },
      { text: '你能', bbox: { x: 100, y: 190, width: 42, height: 22 }, confidence: 0.6 },
      { text: 'E', bbox: { x: 260, y: 190, width: 20, height: 22 }, confidence: 0.85 },
      { text: '治伤', bbox: { x: 300, y: 190, width: 42, height: 22 }, confidence: 0.6 },
    ];
    expect(extractTokensFromSpans(spans, 0, 'ocr').map((t) => t.text)).toEqual([
      'G',
      'D/F#',
      'C',
      'Am',
    ]);
  });

  it('merges split chi_sim OCR spans into Chinese title key labels and detects bold title height', () => {
    const spans: RawSpan[] = [
      { text: '（', bbox: { x: 400, y: 20, width: 18, height: 42 }, confidence: 0.9 },
      { text: 'G', bbox: { x: 422, y: 20, width: 22, height: 42 }, confidence: 0.92 },
      { text: '原', bbox: { x: 446, y: 20, width: 32, height: 42 }, confidence: 0.89 },
      { text: '调', bbox: { x: 480, y: 20, width: 32, height: 42 }, confidence: 0.91 },
      { text: '）', bbox: { x: 514, y: 20, width: 18, height: 42 }, confidence: 0.9 },
      // Subtitle with separate "原调G"
      { text: '原调', bbox: { x: 180, y: 90, width: 36, height: 22 }, confidence: 0.88 },
      { text: 'G', bbox: { x: 218, y: 90, width: 14, height: 22 }, confidence: 0.9 },
    ];

    const tokens = extractChineseKeyTokensFromSpans(spans, 0, 24);
    expect(tokens.map((t) => ({ text: t.text, kind: t.kind, fontBold: t.fontBold }))).toEqual([
      { text: '（G原调）', kind: 'key', fontBold: true },
      { text: '原调G', kind: 'key', fontBold: false },
    ]);
  });

  it('extracts （G原调） substring from a merged Chinese title phrase using exact symbol boxes when available', () => {
    const title = '唯有耶稣（赞美之泉）（G原调）';
    const symbols = Array.from(title).map((ch, idx) => ({
      text: ch,
      bbox: { x: 40 + idx * 30, y: 20, width: 28, height: 48 },
    }));
    const spans: RawSpan[] = [
      {
        text: title,
        bbox: { x: 40, y: 20, width: title.length * 30, height: 48 },
        confidence: 0.85,
        symbols,
      },
    ];

    const tokens = extractChineseKeyTokensFromSpans(spans, 0, 24);
    expect(tokens).toHaveLength(1);
    expect(tokens[0].text).toBe('（G原调）');
    expect(tokens[0].kind).toBe('key');
    expect(tokens[0].fontBold).toBe(true);
    // "（G原调）" starts at char index 10 -> x = 40 + 10 * 30 = 340
    expect(tokens[0].bbox.x).toBe(340);
  });

  it('respects configurable minConfidence threshold for OCR chord detection', () => {
    const spans: RawSpan[] = [
      { text: 'G', bbox: { x: 40, y: 100, width: 16, height: 22 }, confidence: 0.25 },
      { text: 'D/F#', bbox: { x: 120, y: 100, width: 38, height: 24 }, confidence: 0.92 },
      { text: 'A/C#', bbox: { x: 240, y: 100, width: 38, height: 24 }, confidence: 0.42 },
      { text: 'A', bbox: { x: 320, y: 100, width: 16, height: 22 }, confidence: 0.95 },
    ];

    const lowConf = extractTokensFromSpans(spans, 0, 'ocr', { minConfidence: 0.2 });
    expect(lowConf.map((t) => t.text)).toEqual(['G', 'D/F#', 'A/C#', 'A']);

    const defaultConf = extractTokensFromSpans(spans, 0, 'ocr', { minConfidence: 0.35 });
    expect(defaultConf.map((t) => t.text)).toEqual(['D/F#', 'A/C#', 'A']);

    const highConf = extractTokensFromSpans(spans, 0, 'ocr', { minConfidence: 0.8 });
    expect(highConf.map((t) => t.text)).toEqual(['D/F#', 'A']);
  });

  it('also extracts embedded （G原调） from merged PDF text spans', () => {
    const spans: RawSpan[] = [
      {
        text: '唯有耶稣（赞美之泉）（G原调）',
        bbox: { x: 60, y: 20, width: 450, height: 48 },
        confidence: 1,
        fontBold: true,
        fontSize: 46,
      },
    ];
    const tokens = extractTokensFromSpans(spans, 0, 'pdf-text');
    expect(tokens.map((t) => ({ text: t.text, kind: t.kind, fontBold: t.fontBold }))).toEqual([
      { text: '（G原调）', kind: 'key', fontBold: true },
    ]);
  });

  it('finds Chinese key anchors even when chi_sim misreads （G原调） as 《6原调)', () => {
    const spans: RawSpan[] = [
      {
        text: '《6',
        bbox: { x: 810, y: 34, width: 63, height: 64 },
        confidence: 0.35,
        symbols: [
          { text: '《', bbox: { x: 810, y: 34, width: 23, height: 64 } },
          { text: '6', bbox: { x: 840, y: 42, width: 33, height: 51 } },
        ],
      },
      { text: '原', bbox: { x: 897, y: 36, width: 46, height: 65 }, confidence: 0.92 },
      { text: '调', bbox: { x: 973, y: 35, width: 42, height: 67 }, confidence: 0.93 },
      { text: ')', bbox: { x: 1025, y: 34, width: 23, height: 63 }, confidence: 0.9 },
    ];

    const anchors = findChineseKeyAnchors(spans);
    expect(anchors).toHaveLength(1);
    expect(anchors[0].bracketed).toBe(true);
    expect(anchors[0].position).toBe('suffix');
    expect(anchors[0].labelWord).toBe('原调');
    expect(anchors[0].keyBBox).toEqual({ x: 840, y: 42, width: 33, height: 51 });
    expect(anchors[0].leftLimitX).toBe(833);
    expect(anchors[0].rightLimitX).toBe(897);
    expect(anchors[0].fullBBox).toEqual({ x: 810, y: 34, width: 238, height: 68 });
  });

  it('repairs split or slashless OCR misreads like ["A/C", "H"] and "ACH" into A/C#', () => {
    const spans: RawSpan[] = [
      { text: 'A/C', bbox: { x: 100, y: 80, width: 42, height: 26 }, confidence: 0.9 },
      { text: 'H', bbox: { x: 144, y: 80, width: 16, height: 26 }, confidence: 0.85 },
      { text: 'ACH', bbox: { x: 260, y: 80, width: 58, height: 26 }, confidence: 0.45 },
      { text: 'DFH', bbox: { x: 400, y: 80, width: 58, height: 26 }, confidence: 0.5 },
    ];

    const tokens = extractTokensFromSpans(spans, 0, 'ocr', { minConfidence: 0.3 });
    expect(tokens.map((t) => t.text)).toEqual(['A/C#', 'A/C#', 'D/F#']);
  });

  it('extracts （F调） when chi_sim emits duplicate brackets and overlapping word bboxes (《〈F调))', () => {
    const spans: RawSpan[] = [
      {
        text: '《〈F',
        bbox: { x: 1066, y: 59, width: 166, height: 68 },
        confidence: 0.96,
        symbols: [
          { text: '《', bbox: { x: 1066, y: 59, width: 11, height: 68 } },
          { text: '〈', bbox: { x: 1066, y: 59, width: 23, height: 63 } },
          { text: 'F', bbox: { x: 1097, y: 59, width: 135, height: 68 } },
        ],
      },
      { text: '调', bbox: { x: 1151, y: 53, width: 51, height: 100 }, confidence: 0.98 },
      { text: ')', bbox: { x: 1201, y: 53, width: 32, height: 100 }, confidence: 0.97 },
    ];

    const tokens = extractChineseKeyTokensFromSpans(spans, 0, 32);
    expect(tokens).toHaveLength(1);
    expect(tokens[0].text).toBe('（F调）');
    expect(tokens[0].kind).toBe('key');
    expect(tokens[0].fontBold).toBe(true);
    expect(tokens[0].bbox).toEqual({ x: 1066, y: 53, width: 167, height: 100 });

    // Verify anchor clamping also trims inflated F x1 (1232 -> 1151)
    const anchors = findChineseKeyAnchors(spans);
    expect(anchors[0].keyBBox.x + anchors[0].keyBBox.width).toBe(1151);
  });

  it('repairs doubled or flanked sharp artifacts like CH#Hm7 and A/CH#', () => {
    const spans: RawSpan[] = [
      { text: 'CH#Hm7', bbox: { x: 20, y: 80, width: 88, height: 26 }, confidence: 0.95 },
      { text: 'A/CH#', bbox: { x: 140, y: 80, width: 65, height: 26 }, confidence: 0.7 },
      { text: 'D/FH#', bbox: { x: 260, y: 80, width: 65, height: 26 }, confidence: 0.7 },
      { text: 'A/CH#H', bbox: { x: 380, y: 80, width: 72, height: 26 }, confidence: 0.7 },
    ];
    const tokens = extractTokensFromSpans(spans, 0, 'ocr', { minConfidence: 0.35 });
    expect(tokens.map((t) => t.text)).toEqual(['C#m7', 'A/C#', 'D/F#', 'A/C#']);
  });

  it('repairs Tesseract sus4d and add2 OCR artifacts like F#sus4d and B4dqd2', () => {
    const spans: RawSpan[] = [
      { text: 'F#sus4d', bbox: { x: 40, y: 60, width: 100, height: 26 }, confidence: 0.96 },
      { text: 'B4dqd2', bbox: { x: 220, y: 60, width: 95, height: 26 }, confidence: 0.91 },
    ];
    const tokens = extractTokensFromSpans(spans, 0, 'ocr', { minConfidence: 0.1 });
    expect(tokens.map((t) => t.text)).toEqual(['F#sus4', 'Badd2']);
  });
});
