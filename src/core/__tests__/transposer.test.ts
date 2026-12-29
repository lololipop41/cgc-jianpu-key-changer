import { describe, expect, it } from 'vitest';
import {
  detectPrimaryKey,
  isChordSymbol,
  isKeyLabel,
  parseKeyLabel,
  semitonesBetweenKeys,
  transposeChordSymbol,
  transposeKeyLabel,
  transposeToken,
} from '../music';
import type { Token } from '../types';

describe('key label parsing & transposition', () => {
  it('parses standard, spaced, minor, unicode, and full-width Jianpu key labels', () => {
    expect(parseKeyLabel('1=C')).toMatchObject({ prefix: '1=', note: 'C', pitchClass: 0, majorPitchClass: 0 });
    expect(parseKeyLabel('1=B')).toMatchObject({ prefix: '1=', note: 'B', pitchClass: 11, accidentalBeforeLetter: false });
    expect(parseKeyLabel('1=Bb')).toMatchObject({ prefix: '1=', note: 'Bb', pitchClass: 10, accidentalBeforeLetter: false });
    expect(parseKeyLabel('1=bB')).toMatchObject({ prefix: '1=', note: 'Bb', pitchClass: 10, accidentalBeforeLetter: true });
    expect(parseKeyLabel('B调')).toMatchObject({ prefix: '', note: 'B', pitchClass: 11, suffix: '调' });
    expect(parseKeyLabel('（Bb调）')).toMatchObject({ prefix: '（', note: 'Bb', pitchClass: 10, suffix: '调）' });
    expect(parseKeyLabel('1 = E♭')).toMatchObject({ note: 'Eb', pitchClass: 3, unicodeGlyphs: true });
    expect(parseKeyLabel('1=bE')).toMatchObject({ note: 'Eb', pitchClass: 3, accidentalBeforeLetter: true });
    expect(parseKeyLabel('1=#F')).toMatchObject({ note: 'F#', pitchClass: 6, accidentalBeforeLetter: true });
    expect(parseKeyLabel('6=A')).toMatchObject({ prefix: '6=', note: 'A', pitchClass: 9, majorPitchClass: 0 });
    expect(parseKeyLabel('Key: Bb')).toMatchObject({ prefix: 'Key: ', note: 'Bb', pitchClass: 10 });
    expect(parseKeyLabel('１＝Ｃ')).toMatchObject({ prefix: '1=', note: 'C', pitchClass: 0 });
    expect(parseKeyLabel('F调')).toMatchObject({ prefix: '', note: 'F', pitchClass: 5, suffix: '调' });
    expect(parseKeyLabel('（F调）')).toMatchObject({ prefix: '（', note: 'F', pitchClass: 5, suffix: '调）' });
    expect(parseKeyLabel('（G原调）')).toMatchObject({ prefix: '（', note: 'G', pitchClass: 7, suffix: '原调）' });
    expect(parseKeyLabel('E♭調')).toMatchObject({ prefix: '', note: 'Eb', pitchClass: 3, suffix: '調', unicodeGlyphs: true });
    expect(isKeyLabel('Verse 1')).toBe(false);
    expect(isKeyLabel('Tempo: 80')).toBe(false);
  });

  it('transposes key labels preserving prefix, accidental position, and unicode glyphs', () => {
    expect(transposeKeyLabel('1=C', { semitones: 2, targetKey: 'D', accidentalStyle: 'auto' })).toBe('1=D');
    expect(transposeKeyLabel('1=C', { semitones: 3, targetKey: 'Eb', accidentalStyle: 'auto' })).toBe('1=Eb');
    expect(transposeKeyLabel('1=E♭', { semitones: 2, targetKey: 'F', accidentalStyle: 'auto' })).toBe('1=F');
    expect(transposeKeyLabel('1=bE', { semitones: -1, targetKey: 'D', accidentalStyle: 'auto' })).toBe('1=D');
    expect(transposeKeyLabel('1=bE', { semitones: 5, targetKey: 'Ab', accidentalStyle: 'auto' })).toBe('1=bA');
    expect(transposeKeyLabel('6=A', { semitones: 2, targetKey: 'D', accidentalStyle: 'auto' })).toBe('6=B');
    expect(transposeKeyLabel('Key: G', { semitones: -2, targetKey: 'F', accidentalStyle: 'auto' })).toBe('Key: F');
    expect(transposeKeyLabel('1=C', { semitones: 1, targetKey: 'Db', accidentalStyle: 'sharp' })).toBe('1=C#');
    expect(transposeKeyLabel('1=C', { semitones: 1, targetKey: 'C#', accidentalStyle: 'flat' })).toBe('1=Db');
    expect(transposeKeyLabel('F调', { semitones: 2, targetKey: 'G', accidentalStyle: 'auto' })).toBe('G调');
    expect(transposeKeyLabel('（F调）', { semitones: 2, targetKey: 'G', accidentalStyle: 'auto' })).toBe('（G调）');
    expect(transposeKeyLabel('（F调）', { semitones: -2, targetKey: 'Eb', accidentalStyle: 'auto' })).toBe('（Eb调）');
    expect(transposeKeyLabel('（G原调）', { semitones: 2, targetKey: 'A', accidentalStyle: 'auto' })).toBe('（A原调）');
    expect(transposeKeyLabel('（原调G）', { semitones: 2, targetKey: 'A', accidentalStyle: 'auto' })).toBe('（原调A）');
  });

  it('computes shortest signed semitone interval between keys', () => {
    expect(semitonesBetweenKeys('C', 'D')).toBe(2);
    expect(semitonesBetweenKeys('C', 'B')).toBe(-1);
    expect(semitonesBetweenKeys('G', 'C')).toBe(5);
    expect(semitonesBetweenKeys('Bb', 'C')).toBe(2);
    expect(semitonesBetweenKeys('E', 'E')).toBe(0);
  });

  it('detects the earliest primary key across pages', () => {
    const tokens: Token[] = [
      {
        id: '2',
        pageIndex: 0,
        text: '1=D',
        kind: 'key',
        bbox: { x: 40, y: 500, width: 40, height: 20 },
        confidence: 1,
        source: 'pdf-text',
        enabled: true,
      },
      {
        id: '1',
        pageIndex: 0,
        text: '1=C',
        kind: 'key',
        bbox: { x: 40, y: 80, width: 40, height: 20 },
        confidence: 1,
        source: 'pdf-text',
        enabled: true,
      },
    ];
    expect(detectPrimaryKey(tokens)?.displayKey).toBe('C');
  });
});

describe('chord symbol recognition & transposition', () => {
  it('accepts valid chords and rejects non-chords', () => {
    const valid = [
      'C', 'Am', 'F#m7', 'Bbmaj7', 'G7sus4', 'Dm7b5',
      'C/E', 'A/C#', 'Gadd9', 'C6/9', '(Em7)', 'D°7', 'E+',
      'F♯m7', 'E♭maj7',
    ];
    for (const c of valid) {
      expect(isChordSymbol(c), `expected ${c} to be valid`).toBe(true);
    }

    const invalid = ['Hello', '123', 'I', 'The', 'am', 'a', 'N.C.', '1=C', '(Am', 'Fade'];
    for (const bad of invalid) {
      expect(isChordSymbol(bad), `expected ${bad} to be invalid`).toBe(false);
    }
  });

  it('transposes simple, extended, slash, and parenthesized chords accurately', () => {
    const toD = { semitones: 2, targetKey: 'D', accidentalStyle: 'auto' as const };
    expect(transposeChordSymbol('C', toD)).toBe('D');
    expect(transposeChordSymbol('G/B', toD)).toBe('A/C#');
    expect(transposeChordSymbol('Am7', toD)).toBe('Bm7');
    expect(transposeChordSymbol('Fmaj7', toD)).toBe('Gmaj7');
    expect(transposeChordSymbol('Dm7b5', toD)).toBe('Em7b5');
    expect(transposeChordSymbol('(Em7)', toD)).toBe('(F#m7)');
    expect(transposeChordSymbol('C6/9', toD)).toBe('D6/9');

    const toEb = { semitones: 3, targetKey: 'Eb', accidentalStyle: 'auto' as const };
    expect(transposeChordSymbol('C', toEb)).toBe('Eb');
    expect(transposeChordSymbol('G/B', toEb)).toBe('Bb/D');
    expect(transposeChordSymbol('F', toEb)).toBe('Ab');
    expect(transposeChordSymbol('E♭maj7', { semitones: 2, targetKey: 'F', accidentalStyle: 'auto' })).toBe('Fmaj7');
  });

  it('spells slash-chord bass notes relative to the chord root instead of producing D/Gb', () => {
    const downTwoToF = { semitones: -2, targetKey: 'F', accidentalStyle: 'auto' as const };
    expect(transposeChordSymbol('E/G#', downTwoToF)).toBe('D/F#');
    expect(transposeChordSymbol('B/D#', downTwoToF)).toBe('A/C#');
    expect(transposeChordSymbol('F#/A#', downTwoToF)).toBe('E/G#');

    const toG = { semitones: -4, targetKey: 'G', accidentalStyle: 'auto' as const };
    expect(transposeChordSymbol('Bm/D', toG)).toBe('Gm/Bb');

    // Diminished / flat 5th & augmented / sharp 5th slash bass notes
    const fToG = { semitones: 2, targetKey: 'G', accidentalStyle: 'auto' as const };
    expect(transposeChordSymbol('Gm7b5/Db', fToG)).toBe('Am7b5/Eb');
    expect(transposeChordSymbol('Caug/G#', { semitones: 2, targetKey: 'D', accidentalStyle: 'auto' })).toBe('Daug/A#');
    expect(transposeChordSymbol('Cm7b5/Gb', { semitones: 2, targetKey: 'G', accidentalStyle: 'auto' })).toBe('Dm7b5/Ab');

    // Explicit sharp/flat override still forces the user's chosen accidental
    expect(transposeChordSymbol('E/G#', { semitones: -2, targetKey: 'F', accidentalStyle: 'flat' })).toBe('D/Gb');
  });

  it('keeps overrideText locked regardless of transposition changes', () => {
    const locked = { text: 'E/G#', kind: 'chord' as const, overrideText: 'D/Custom' };
    expect(transposeToken(locked, { semitones: 0, targetKey: 'C', accidentalStyle: 'auto' })).toEqual({
      text: 'D/Custom',
      changed: true,
    });
    expect(transposeToken(locked, { semitones: 5, targetKey: 'F', accidentalStyle: 'flat' })).toEqual({
      text: 'D/Custom',
      changed: true,
    });

    // Editing the source text without overrideText continues transposing normally
    const unlocked = { text: 'D/F#', kind: 'chord' as const };
    expect(transposeToken(unlocked, { semitones: 2, targetKey: 'A', accidentalStyle: 'auto' })).toEqual({
      text: 'E/G#',
      changed: true,
    });
  });
});
