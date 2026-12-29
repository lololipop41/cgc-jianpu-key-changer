import type { AccidentalStyle, Token, TranspositionOptions } from '../types';

export interface KeyOption {
  label: string;
  value: string;
  pitchClass: number;
  prefersFlats: boolean;
}

export const MAJOR_KEY_OPTIONS: KeyOption[] = [
  { label: 'C', value: 'C', pitchClass: 0, prefersFlats: false },
  { label: 'D♭ / C♯', value: 'Db', pitchClass: 1, prefersFlats: true },
  { label: 'D', value: 'D', pitchClass: 2, prefersFlats: false },
  { label: 'E♭', value: 'Eb', pitchClass: 3, prefersFlats: true },
  { label: 'E', value: 'E', pitchClass: 4, prefersFlats: false },
  { label: 'F', value: 'F', pitchClass: 5, prefersFlats: true },
  { label: 'F♯ / G♭', value: 'F#', pitchClass: 6, prefersFlats: false },
  { label: 'G', value: 'G', pitchClass: 7, prefersFlats: false },
  { label: 'A♭', value: 'Ab', pitchClass: 8, prefersFlats: true },
  { label: 'A', value: 'A', pitchClass: 9, prefersFlats: false },
  { label: 'B♭', value: 'Bb', pitchClass: 10, prefersFlats: true },
  { label: 'B', value: 'B', pitchClass: 11, prefersFlats: false },
];

const NOTE_TO_PC: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const DIATONIC_LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
const DIATONIC_PCS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/**
 * Spell a slash-chord bass note relative to the transposed root when it forms a
 * standard chord tone (major/minor 3rd, perfect/diminished/augmented 5th).
 * Keeps e.g. `D/F#` instead of `D/Gb`, `E/G#` instead of `E/Ab`,
 * `Gm/Bb` instead of `Gm/A#`, and `Am7b5/Eb` instead of `Am7b5/D#`
 * even when the target key prefers the opposite accidental.
 */
function spellSlashBassNote(
  newRoot: string,
  newRootPc: number,
  quality: string,
  bassPc: number,
  useFlats: boolean
): string {
  const interval = ((bassPc - newRootPc) % 12 + 12) % 12;
  const rootLetter = newRoot[0]?.toUpperCase();
  const rootLetterIdx = DIATONIC_LETTERS.indexOf(rootLetter as (typeof DIATONIC_LETTERS)[number]);

  if (rootLetterIdx !== -1) {
    const isMinorOrDim = /^(?:m(?!aj)|min|dim|ø|°)/i.test(quality);
    const isDimOrFlat5 = /b5|dim|ø|°/i.test(quality);
    const isAugOrSharp5 = /#5|aug|\+/i.test(quality);
    const isSus = /^sus/i.test(quality);
    let letterStep: number | null = null;

    if (interval === 4 && !isMinorOrDim && !isSus) {
      // Major 3rd (e.g. D/F#, A/C#, E/G#, B/D#)
      letterStep = 2;
    } else if (interval === 3 && isMinorOrDim) {
      // Minor 3rd (e.g. Gm/Bb, Cm/Eb, Fm/Ab)
      letterStep = 2;
    } else if (interval === 7 && !isDimOrFlat5 && !isAugOrSharp5) {
      // Perfect 5th (e.g. B/F#, Eb/Bb, Db/Ab)
      letterStep = 4;
    } else if (interval === 6 && isDimOrFlat5) {
      // Diminished / flat 5th (e.g. Am7b5/Eb, Dm7b5/Ab, Bdim/F)
      letterStep = 4;
    } else if (interval === 8 && isAugOrSharp5) {
      // Augmented / sharp 5th (e.g. Caug/G#, G+/D#)
      letterStep = 4;
    }

    if (letterStep !== null) {
      const targetLetter = DIATONIC_LETTERS[(rootLetterIdx + letterStep) % 7];
      const naturalPc = DIATONIC_PCS[targetLetter];
      let diff = ((bassPc - naturalPc) % 12 + 12) % 12;
      if (diff > 6) diff -= 12;

      // Avoid double accidentals and awkward white-key enharmonics (B#, E#, Cb, Fb)
      if (diff === 0) return targetLetter;
      if (diff === 1 && targetLetter !== 'B' && targetLetter !== 'E') {
        return `${targetLetter}#`;
      }
      if (diff === -1 && targetLetter !== 'C' && targetLetter !== 'F') {
        return `${targetLetter}b`;
      }
    }
  }

  return pitchClassToNoteName(bassPc, useFlats);
}

/** Major keys whose standard key signature uses flats */
const FLAT_MAJOR_PCS = new Set([1, 3, 5, 8, 10]); // Db, Eb, F, Ab, Bb

/**
 * Normalize full-width punctuation/letters and musical accidental glyphs
 * into consistent ASCII forms for parsing.
 */
export function normalizeMusicalText(input: string): string {
  return input
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .replace(/♯/g, '#')
    .replace(/♭/g, 'b')
    .replace(/♮/g, '')
    .replace(/−|–|—/g, '-')
    .replace(/⁄/g, '/')
    .trim();
}

function usesUnicodeAccidentals(text: string): boolean {
  return /[♯♭]/.test(text);
}

function formatAccidental(note: string, useUnicode: boolean): string {
  if (!useUnicode) return note;
  return note.replace(/#/g, '♯').replace(/b/g, '♭');
}

export function noteToPitchClass(noteName: string): number | null {
  const normalized = normalizeMusicalText(noteName);
  const match = /^([A-G])(#{1,2}|b{1,2})?$/i.exec(normalized);
  if (!match) return null;

  const base = NOTE_TO_PC[match[1].toUpperCase()];
  if (base === undefined) return null;

  let offset = 0;
  const acc = match[2] ?? '';
  for (const ch of acc) {
    if (ch === '#') offset += 1;
    else if (ch === 'b') offset -= 1;
  }

  return ((base + offset) % 12 + 12) % 12;
}

export function prefersFlatsForKey(targetKey?: string): boolean {
  if (!targetKey) return false;
  const normalized = normalizeMusicalText(targetKey);
  if (normalized.includes('b')) return true;
  if (normalized.includes('#')) return false;
  const pc = noteToPitchClass(normalized);
  if (pc === null) return false;
  return FLAT_MAJOR_PCS.has(pc);
}

export function resolveUseFlats(
  accidentalStyle: AccidentalStyle,
  targetKey?: string
): boolean {
  if (accidentalStyle === 'flat') return true;
  if (accidentalStyle === 'sharp') return false;
  return prefersFlatsForKey(targetKey);
}

export function pitchClassToNoteName(
  pitchClass: number,
  useFlats: boolean
): string {
  const pc = ((pitchClass % 12) + 12) % 12;
  return useFlats ? FLAT_NAMES[pc] : SHARP_NAMES[pc];
}

export function transposePitchClass(pc: number, semitones: number): number {
  return (((pc + semitones) % 12) + 12) % 12;
}

/**
 * Compute shortest signed semitone distance from `fromKey` to `toKey`,
 * in range [-5, +6].
 */
export function semitonesBetweenKeys(fromKey: string, toKey: string): number {
  const fromPc = noteToPitchClass(fromKey);
  const toPc = noteToPitchClass(toKey);
  if (fromPc === null || toPc === null) return 0;

  let diff = ((toPc - fromPc) % 12 + 12) % 12;
  if (diff > 6) diff -= 12;
  return diff;
}

export interface ParsedKeyLabel {
  /** e.g. "1=", "6=", "Key: ", "KEY=" */
  prefix: string;
  /** Original note string without suffix (normalized ASCII e.g. "Eb", "F#") */
  note: string;
  pitchClass: number;
  /** Pitch class of equivalent major tonic ("1="), adjusting if prefix is "6=" */
  majorPitchClass: number;
  /** Trailing text such as "m" or "major" */
  suffix: string;
  /** True if accidental preceded the letter (Chinese Jianpu style: "1=bE", "1=#F") */
  accidentalBeforeLetter: boolean;
  /** Original glyph style used Unicode ♯/♭ */
  unicodeGlyphs: boolean;
}

const PREFIX_KEY_PATTERN =
  /^(?<prefix>(?:[16]\s*=\s*|key\s*[:=]\s*|[(\[【（]?\s*(?:原調|原调|調|调)\s*[:=]?\s*))(?<note>(?:[b#][A-Ga-g]|[A-Ga-g][b#]?))(?<suffix>(?:\s*(?:major|minor|maj|min|m))?\s*[)\]】）]?)$/i;

/**
 * Matches Chinese suffix key labels such as:
 *   "F调", "F調", "Bb调", "E♭调", "(F调)", "（F调）", "（G原调）", "G原调", "[G调]", "【Bb调】", "G(原调)"
 */
const SUFFIX_KEY_PATTERN =
  /^(?<leading>[(\[【（]?)\s*(?<note>(?:[b#][A-Ga-g]|[A-Ga-g][b#]?))\s*(?<suffix>(?:m|min|major|minor)?\s*(?:\((?:原調|原调)\)|（(?:原調|原调)）|原調|原调|調|调))\s*(?<trailing>[)\]】）]?)$/i;

/**
 * Parse a Jianpu key signature label such as:
 *   "1=C", "1 = E♭", "1=bE", "1=#F", "6=A", "Key: Bb", "Key=F#", "F调", "（F调）"
 */
export function parseKeyLabel(raw: string): ParsedKeyLabel | null {
  const unicodeGlyphs = usesUnicodeAccidentals(raw);
  const trimmed = raw.trim();
  const normalized = normalizeMusicalText(trimmed);

  let prefix = '';
  let rawNote = '';
  let suffix = '';

  const prefixMatch = PREFIX_KEY_PATTERN.exec(normalized);
  if (prefixMatch?.groups) {
    // Preserve full-width brackets if original Chinese prefix key used them (e.g. （原调G）)
    const isChinesePrefix = /(?:原調|原调|調|调)/.test(trimmed);
    if (isChinesePrefix) {
      const chinesePrefixMatch =
        /^(?<prefix>[(\[【（]?\s*(?:原調|原调|調|调)\s*[:=：＝]?\s*)(?<note>(?:[b#][A-Ga-g]|[A-Ga-g][b#]?))(?<suffix>(?:\s*(?:major|minor|maj|min|m))?\s*[)\]】）]?)$/i.exec(
          trimmed
            .replace(/[\uFF21-\uFF3A\uFF41-\uFF5A]/g, (ch) =>
              String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
            )
            .replace(/♯/g, '#')
            .replace(/♭/g, 'b')
            .replace(/♮/g, '')
        );
      if (chinesePrefixMatch?.groups) {
        prefix = chinesePrefixMatch.groups.prefix;
        rawNote = chinesePrefixMatch.groups.note;
        suffix = chinesePrefixMatch.groups.suffix;
      } else {
        prefix = prefixMatch.groups.prefix;
        rawNote = prefixMatch.groups.note;
        suffix = prefixMatch.groups.suffix;
      }
    } else {
      prefix = prefixMatch.groups.prefix;
      rawNote = prefixMatch.groups.note;
      suffix = prefixMatch.groups.suffix;
    }
  } else {
    // Run suffix pattern on trimmed text to preserve full-width brackets like （ ） and 【 】
    const suffixSource = trimmed
      .replace(/[\uFF21-\uFF3A\uFF41-\uFF5A]/g, (ch) =>
        String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
      )
      .replace(/♯/g, '#')
      .replace(/♭/g, 'b')
      .replace(/♮/g, '');
    const suffixMatch = SUFFIX_KEY_PATTERN.exec(suffixSource);
    if (!suffixMatch?.groups) return null;
    prefix = suffixMatch.groups.leading;
    rawNote = suffixMatch.groups.note;
    suffix = `${suffixMatch.groups.suffix}${suffixMatch.groups.trailing}`;
  }

  let note: string;
  let accidentalBeforeLetter = false;

  // Case-sensitive check: uppercase "B" is the note B, never lowercase flat "b"
  if (rawNote.length === 2 && /^[b#]/.test(rawNote)) {
    accidentalBeforeLetter = true;
    note = rawNote[1].toUpperCase() + rawNote[0].toLowerCase();
  } else {
    note = rawNote[0].toUpperCase() + (rawNote.slice(1) || '').toLowerCase();
  }

  const pc = noteToPitchClass(note);
  if (pc === null) return null;

  const isSixEquals = /^6\s*=/.test(prefix);
  // In Jianpu, 6=A means A minor => relative major 1=C (+3 semitones)
  const majorPitchClass = isSixEquals ? (pc + 3) % 12 : pc;

  return {
    prefix,
    note,
    pitchClass: pc,
    majorPitchClass,
    suffix,
    accidentalBeforeLetter,
    unicodeGlyphs,
  };
}

export function isKeyLabel(raw: string): boolean {
  return parseKeyLabel(raw) !== null;
}

export function transposeKeyLabel(
  raw: string,
  options: TranspositionOptions
): string {
  const parsed = parseKeyLabel(raw);
  if (!parsed) return raw;

  const useFlats = resolveUseFlats(options.accidentalStyle, options.targetKey);
  const newPc = transposePitchClass(parsed.pitchClass, options.semitones);
  let newNote = pitchClassToNoteName(newPc, useFlats);

  if (parsed.accidentalBeforeLetter && newNote.length === 2) {
    // Keep "1=bE" / "1=#F" style if original used it
    newNote = `${newNote[1]}${newNote[0]}`;
  }

  const useUnicode = options.preferUnicodeGlyphs ?? parsed.unicodeGlyphs;
  newNote = formatAccidental(newNote, useUnicode);

  // Restore original prefix spacing/unicode if it was ASCII or full-width
  return `${parsed.prefix}${newNote}${parsed.suffix}`;
}

export interface ParsedChord {
  leading: string;
  root: string;
  rootPc: number;
  quality: string;
  bass?: string;
  bassPc?: number;
  trailing: string;
  unicodeGlyphs: boolean;
}

/**
 * Permissive-yet-strict chord symbol matcher.
 * Examples matched:
 *   C, Am, F#m7, Bbmaj7, G7sus4, Dm7b5, C/E, F#m7/C#, C6/9, (Em7), C°7, A+, CΔ7
 * Non-chords rejected:
 *   Hello, 123, I, The, Am7xyz, And, 1=C
 */
const CHORD_QUALITY_BODY =
  '(?:(?:maj|min|m|M|dim|aug|sus|add|Δ|ø|°|\\+|°7|6\\/9|(?=[0-9#(]))' +
  '(?:maj|min|m|M|dim|aug|sus|add|alt|omit|no|Δ|ø|°|\\+|[0-9]|[#b][0-9]|\\((?:[#b+-]?[0-9]|add[0-9]|omit[0-9]|no[0-9]|maj[0-9]|sus[0-9]|alt|,|\\s)+\\))*)?';

const CHORD_REGEX = new RegExp(
  `^(?<leading>[(\\[]?)(?<root>[A-G](?:#|b)?)(?<quality>${CHORD_QUALITY_BODY})(?:\\/(?<bass>[A-G](?:#|b)?))?(?<trailing>[)\\]]?)$`
);

/** Common English words that look like chords only by coincidence when lowercase */
const AMBIGUOUS_WORDS_LOWER = new Set(['a', 'am', 'as', 'at']);

export function parseChordSymbol(raw: string): ParsedChord | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 20) return null;

  const unicodeGlyphs = usesUnicodeAccidentals(trimmed);
  const normalized = normalizeMusicalText(trimmed);

  // Reject things like "N.C." or key labels
  if (/^n\.?c\.?$/i.test(normalized)) return null;
  if (isKeyLabel(normalized)) return null;

  // Reject lowercase root letters (e.g. "am", "a", "fade")
  const match = CHORD_REGEX.exec(normalized);
  if (!match || !match.groups) return null;

  const { leading, root, quality, bass, trailing } = match.groups;

  // Reject mismatched brackets like "(Am" without closing or "Am)"
  if ((leading === '(' && trailing !== ')') || (leading !== '(' && trailing === ')')) {
    return null;
  }
  if ((leading === '[' && trailing !== ']') || (leading !== '[' && trailing === ']')) {
    return null;
  }

  // Quality sanity checks
  if (/^[a-z]+$/.test(quality) && !['m', 'min', 'maj', 'dim', 'aug', 'sus', 'add', 'alt'].includes(quality)) {
    return null;
  }
  // Reject "A-z" lowercase noise like "As", "At", "Be" (already blocked because 'e'/'s'/'t' fail regex)
  if (AMBIGUOUS_WORDS_LOWER.has(normalized.toLowerCase()) && normalized === normalized.toLowerCase()) {
    return null;
  }

  const rootPc = noteToPitchClass(root);
  if (rootPc === null) return null;

  let bassPc: number | undefined;
  if (bass) {
    const parsedBass = noteToPitchClass(bass);
    if (parsedBass === null) return null;
    bassPc = parsedBass;
  }

  return {
    leading,
    root,
    rootPc,
    quality,
    bass,
    bassPc,
    trailing,
    unicodeGlyphs,
  };
}

export function isChordSymbol(raw: string): boolean {
  return parseChordSymbol(raw) !== null;
}

export function transposeChordSymbol(
  raw: string,
  options: TranspositionOptions
): string {
  const parsed = parseChordSymbol(raw);
  if (!parsed) return raw;

  const useFlats = resolveUseFlats(options.accidentalStyle, options.targetKey);
  const useUnicode = options.preferUnicodeGlyphs ?? parsed.unicodeGlyphs;

  const newRootPc = transposePitchClass(parsed.rootPc, options.semitones);
  const newRootAscii = pitchClassToNoteName(newRootPc, useFlats);
  const newRoot = formatAccidental(newRootAscii, useUnicode);

  // Convert accidentals inside quality extensions (e.g. m7b5) only if unicode requested
  const newQuality = useUnicode
    ? parsed.quality.replace(/#([0-9])/g, '♯$1').replace(/b([0-9])/g, '♭$1')
    : parsed.quality;

  let newBass = '';
  if (parsed.bassPc !== undefined) {
    const newBassPc = transposePitchClass(parsed.bassPc, options.semitones);
    const newBassAscii =
      options.accidentalStyle === 'auto'
        ? spellSlashBassNote(newRootAscii, newRootPc, parsed.quality, newBassPc, useFlats)
        : pitchClassToNoteName(newBassPc, useFlats);
    newBass = '/' + formatAccidental(newBassAscii, useUnicode);
  }

  return `${parsed.leading}${newRoot}${newQuality}${newBass}${parsed.trailing}`;
}

export function transposeToken(
  token: Pick<Token, 'text' | 'kind' | 'overrideText'>,
  options: TranspositionOptions
): { text: string; changed: boolean } {
  if (token.overrideText !== undefined) {
    return { text: token.overrideText, changed: token.overrideText !== token.text };
  }
  if (token.kind === 'text') {
    return { text: token.text, changed: false };
  }
  if (options.semitones === 0 && options.accidentalStyle === 'auto') {
    return { text: token.text, changed: false };
  }

  const next =
    token.kind === 'key'
      ? transposeKeyLabel(token.text, options)
      : transposeChordSymbol(token.text, options);

  return { text: next, changed: next !== token.text };
}

/**
 * Derive the primary/initial key of a score from detected tokens.
 * Prefers the earliest `key` token on the earliest page.
 */
export function detectPrimaryKey(
  tokens: Token[]
): { keyLabel: string; majorPitchClass: number; displayKey: string } | null {
  const enabledKeys = tokens
    .filter((t) => t.enabled && t.kind === 'key')
    .sort((a, b) => a.pageIndex - b.pageIndex || a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);

  for (const token of enabledKeys) {
    const parsed = parseKeyLabel(token.text);
    if (parsed) {
      const option = MAJOR_KEY_OPTIONS.find((k) => k.pitchClass === parsed.majorPitchClass);
      return {
        keyLabel: token.text,
        majorPitchClass: parsed.majorPitchClass,
        displayKey: option?.value ?? pitchClassToNoteName(parsed.majorPitchClass, false),
      };
    }
  }

  return null;
}

export function formatKeyDisplay(value: string): string {
  return value.replace(/#/g, '♯').replace(/b/g, '♭');
}
