import { describe, expect, it, vi } from 'vitest';
import {
  HybridOcrDetector,
  mergeGeminiKeysIntoTokens,
  type GeminiKeyResult,
} from '../detect/hybridDetector';
import type { PageDetector } from '../detect/types';
import type { Token } from '../types';

function makeToken(overrides: Partial<Token> & Pick<Token, 'id' | 'text' | 'kind'>): Token {
  return {
    pageIndex: 0,
    bbox: { x: 100, y: 100, width: 50, height: 24 },
    confidence: 0.9,
    source: 'ocr',
    enabled: true,
    ...overrides,
  };
}

describe('hybridDetector Gemini key merging & Tesseract fallback', () => {
  it('upgrades overlapping Cloud Vision key text (e.g. 1=B -> 1=Bb) while keeping tight bbox', () => {
    const baseTokens: Token[] = [
      makeToken({
        id: 'k1',
        text: '1=B',
        kind: 'key',
        bbox: { x: 80, y: 120, width: 70, height: 28 },
        confidence: 0.91,
      }),
      makeToken({
        id: 'c1',
        text: 'F#sus4',
        kind: 'chord',
        bbox: { x: 300, y: 260, width: 65, height: 24 },
      }),
    ];

    const geminiKeys: GeminiKeyResult[] = [
      // Header is 300px tall on a 1000px wide page -> y=120..148 maps to 400..493
      { text: '1=Bb', box_2d: [380, 75, 510, 155], isBold: false },
    ];

    const merged = mergeGeminiKeysIntoTokens(baseTokens, geminiKeys, 0, 1000, 300);
    expect(merged).toHaveLength(2);
    expect(merged[0].text).toBe('1=Bb');
    expect(merged[0].bbox).toEqual({ x: 80, y: 120, width: 70, height: 28 });
    expect(merged[1].text).toBe('F#sus4');
  });

  it('adds missed Chinese title key from Gemini and removes swallowed non-key fragment', () => {
    const baseTokens: Token[] = [
      makeToken({
        id: 'noise',
        text: 'G',
        kind: 'chord',
        bbox: { x: 760, y: 40, width: 22, height: 42 },
      }),
    ];

    const geminiKeys: GeminiKeyResult[] = [
      { text: '（G原调）', box_2d: [100, 720, 300, 920], isBold: true },
    ];

    const merged = mergeGeminiKeysIntoTokens(baseTokens, geminiKeys, 0, 1000, 300);
    expect(merged).toHaveLength(1);
    expect(merged[0].text).toBe('（G原调）');
    expect(merged[0].kind).toBe('key');
    expect(merged[0].fontBold).toBe(true);
    expect(merged[0].bbox).toEqual({ x: 720, y: 30, width: 200, height: 60 });
  });

  it('falls back to Tesseract immediately when no proxy URL is configured', async () => {
    const fallbackTokens = [
      makeToken({ id: 't1', text: 'C', kind: 'chord' }),
    ];
    const fallback: PageDetector = {
      id: 'ocr',
      detect: vi.fn(async () => fallbackTokens),
    };

    const detector = new HybridOcrDetector(fallback);
    let usedLabel = '';
    const tokens = await detector.detect({
      pageIndex: 0,
      width: 800,
      height: 1000,
      sourceCanvas: {} as HTMLCanvasElement,
      proxyUrl: '',
      onEngineUsed: (label) => {
        usedLabel = label;
      },
    });

    expect(tokens).toEqual(fallbackTokens);
    expect(usedLabel).toBe('Tesseract');
    expect(fallback.detect).toHaveBeenCalledTimes(1);
  });
});
