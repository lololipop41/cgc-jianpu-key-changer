import { describe, expect, it } from 'vitest';
import { extractTokensFromSpans } from '../detect/lineGrouper';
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
});
