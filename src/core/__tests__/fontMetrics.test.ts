import { describe, expect, it } from 'vitest';
import {
  computeUniformFontMetrics,
  estimateEmSizeFromToken,
  resolveTokenBaselineY,
  resolveTokenFontSize,
} from '../render';
import type { Token } from '../types';

function makeToken(overrides: Partial<Token> & Pick<Token, 'id' | 'text' | 'kind'>): Token {
  return {
    pageIndex: 0,
    bbox: { x: 100, y: 100, width: 30, height: 24 },
    confidence: 1,
    source: 'ocr',
    enabled: true,
    ...overrides,
  };
}

describe('uniform chord font metrics', () => {
  it('uses exact median PDF font size for all chords matching original sheet', () => {
    const tokens: Token[] = [
      makeToken({ id: '1', text: 'C', kind: 'chord', source: 'pdf-text', fontSize: 30 }),
      makeToken({ id: '2', text: 'Fmaj7', kind: 'chord', source: 'pdf-text', fontSize: 30 }),
      makeToken({ id: '3', text: 'G/B', kind: 'chord', source: 'pdf-text', fontSize: 30.2 }),
      makeToken({ id: '4', text: 'Am7', kind: 'chord', source: 'pdf-text', fontSize: 29.8 }),
      makeToken({ id: 'k', text: '1=C', kind: 'key', source: 'pdf-text', fontSize: 38 }),
    ];

    const metrics = computeUniformFontMetrics(tokens);
    expect(metrics.chordFontSize).toBeCloseTo(30, 1);
    expect(metrics.keyFontSize).toBeCloseTo(38, 1);

    for (const chord of tokens.filter((t) => t.kind === 'chord')) {
      expect(resolveTokenFontSize(chord, metrics)).toBeCloseTo(30, 1);
    }
  });

  it('normalizes OCR chord heights with and without descenders to a uniform size', () => {
    // At 30px em-size: cap-only "C" ~21.6px tall, sharp "F#" ~24px, descender "G/B" & "Fmaj7" ~27.6px
    const tokens: Token[] = [
      makeToken({ id: '1', text: 'C', kind: 'chord', bbox: { x: 50, y: 100, width: 18, height: 21.6 } }),
      makeToken({ id: '2', text: 'F#', kind: 'chord', bbox: { x: 120, y: 98, width: 28, height: 24 } }),
      makeToken({ id: '3', text: 'G/B', kind: 'chord', bbox: { x: 190, y: 99, width: 38, height: 27.6 } }),
      makeToken({ id: '4', text: 'Fmaj7', kind: 'chord', bbox: { x: 260, y: 99, width: 58, height: 27.6 } }),
    ];

    for (const t of tokens) {
      expect(estimateEmSizeFromToken(t)).toBeCloseTo(30, 0);
    }

    const metrics = computeUniformFontMetrics(tokens);
    expect(metrics.chordFontSize).toBeCloseTo(30, 0);

    // Every chord resolves to the exact same uniform font size
    const sizes = tokens.map((t) => resolveTokenFontSize(t, metrics));
    for (const s of sizes) {
      expect(s).toBeCloseTo(sizes[0], 3);
    }
  });

  it('keeps intentionally distinct PDF sizes (>28% apart) while unifying minor jitter', () => {
    const tokens: Token[] = [
      makeToken({ id: '1', text: 'C', kind: 'chord', source: 'pdf-text', fontSize: 30 }),
      makeToken({ id: '2', text: 'G', kind: 'chord', source: 'pdf-text', fontSize: 31 }),
      makeToken({ id: '3', text: 'Am', kind: 'chord', source: 'pdf-text', fontSize: 29 }),
      makeToken({ id: '4', text: 'D', kind: 'chord', source: 'pdf-text', fontSize: 48 }), // large header chord
    ];

    const metrics = computeUniformFontMetrics(tokens);
    expect(resolveTokenFontSize(tokens[0], metrics)).toBeCloseTo(30.5, 1);
    expect(resolveTokenFontSize(tokens[1], metrics)).toBeCloseTo(30.5, 1);
    expect(resolveTokenFontSize(tokens[2], metrics)).toBeCloseTo(30.5, 1);
    expect(resolveTokenFontSize(tokens[3], metrics)).toBe(48);
  });

  it('prefers exact PDF baselineY and adjusts OCR baseline for descenders', () => {
    const pdfTok = makeToken({ id: '1', text: 'G/B', kind: 'chord', source: 'pdf-text', baselineY: 142.5 });
    expect(resolveTokenBaselineY(pdfTok)).toBe(142.5);

    const capOnly = makeToken({ id: '2', text: 'C', kind: 'chord', bbox: { x: 0, y: 100, width: 20, height: 22 } });
    const withDesc = makeToken({ id: '3', text: 'G/B', kind: 'chord', bbox: { x: 50, y: 100, width: 38, height: 27 } });
    // Both land at roughly the same baseline (~121) despite different bbox heights
    expect(resolveTokenBaselineY(capOnly)).toBeCloseTo(121.1, 0);
    expect(resolveTokenBaselineY(withDesc)).toBeCloseTo(121.1, 0);
  });

  it('snaps manual chord boxes to auto-detected uniform chord size while keeping large manual title keys', () => {
    const tokens: Token[] = [
      makeToken({ id: 'a1', text: 'C/E', kind: 'chord', source: 'ocr', bbox: { x: 100, y: 120, width: 40, height: 27.6 } }),
      makeToken({ id: 'a2', text: 'Bb/D', kind: 'chord', source: 'ocr', bbox: { x: 180, y: 120, width: 48, height: 27.6 } }),
      makeToken({ id: 'k1', text: '1=F', kind: 'key', source: 'ocr', bbox: { x: 40, y: 80, width: 42, height: 26 } }),
      // Hand-drawn chord box with slightly taller box should still snap to 30px uniform chord size
      makeToken({ id: 'm1', text: 'F', kind: 'chord', source: 'manual', bbox: { x: 40, y: 120, width: 22, height: 34 } }),
      // Hand-drawn title "（F调）" box is much larger than "1=F", so it keeps its drawn size
      makeToken({ id: 'm2', text: '（F调）', kind: 'key', source: 'manual', bbox: { x: 520, y: 20, width: 120, height: 52 } }),
    ];

    const metrics = computeUniformFontMetrics(tokens);
    expect(metrics.chordFontSize).toBeCloseTo(30, 0);
    expect(resolveTokenFontSize(tokens[3], metrics)).toBeCloseTo(30, 0);
    expect(resolveTokenFontSize(tokens[4], metrics)).toBeGreaterThan(50);
  });

  it('preserves OCR Chinese title key size independently of small 1=G key labels and honors customFontSize', () => {
    const tokens: Token[] = [
      makeToken({ id: 'k1', text: '1=G', kind: 'key', source: 'ocr', bbox: { x: 40, y: 90, width: 44, height: 22 } }),
      makeToken({ id: 'title', text: '（G原调）', kind: 'key', source: 'ocr', fontBold: true, bbox: { x: 520, y: 20, width: 190, height: 48 } }),
      makeToken({ id: 'c1', text: 'G', kind: 'chord', source: 'ocr', bbox: { x: 40, y: 130, width: 20, height: 21.6 } }),
      makeToken({ id: 'c2', text: 'Em', kind: 'chord', source: 'ocr', bbox: { x: 140, y: 130, width: 32, height: 21.6 } }),
      makeToken({ id: 'c3', text: 'A', kind: 'chord', source: 'ocr', fontSize: 38, customFontSize: true, bbox: { x: 240, y: 130, width: 20, height: 21.6 } }),
    ];

    const metrics = computeUniformFontMetrics(tokens);
    // Small 1=G stays ~30.5px (not inflated by the big Chinese title)
    expect(metrics.keyFontSize).toBeCloseTo(22 / 0.72, 0);
    // Auto-OCR Chinese title keeps its own ~51px size (48 / 0.94), NOT shrunk to 1=G
    expect(resolveTokenFontSize(tokens[1], metrics)).toBeCloseTo(48 / 0.94, 0);
    // User-customized font size always overrides the uniform chord median (30px)
    expect(metrics.chordFontSize).toBeCloseTo(30, 0);
    expect(resolveTokenFontSize(tokens[4], metrics)).toBe(38);
  });
});
