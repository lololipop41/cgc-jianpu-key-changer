import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

/**
 * Generate a clean, original sample numbered musical notation (Jianpu) PDF
 * purely in memory so users can try detection, transposition, editing, and
 * JPG/PDF export with a single click.
 */
export async function createSampleJianpuPdf(): Promise<File> {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([595, 842]); // A4 portrait (pt)
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const ink = rgb(0.1, 0.12, 0.16);
  const muted = rgb(0.35, 0.4, 0.48);
  const chordColor = rgb(0.06, 0.32, 0.42);

  // Subtle paper border
  page.drawRectangle({
    x: 34,
    y: 34,
    width: 527,
    height: 774,
    borderColor: rgb(0.84, 0.87, 0.91),
    borderWidth: 1,
    color: rgb(0.995, 0.995, 0.985),
  });

  // Title
  page.drawText('Morning Light (Sample Jianpu Score)', {
    x: 138,
    y: 760,
    size: 20,
    font: bold,
    color: ink,
  });

  // Key & Meter & Tempo metadata
  page.drawText('1=C', { x: 64, y: 716, size: 15, font: bold, color: ink });
  page.drawText('4/4', { x: 112, y: 716, size: 13, font: regular, color: muted });
  page.drawText('Tempo: 76 BPM', { x: 156, y: 716, size: 12, font: regular, color: muted });
  page.drawText('Original Key: C Major', { x: 406, y: 716, size: 11, font: regular, color: muted });

  const drawSystem = (
    topY: number,
    chords: Array<{ x: number; text: string }>,
    melody: string,
    lyrics: string
  ) => {
    for (const c of chords) {
      page.drawText(c.text, {
        x: c.x,
        y: topY,
        size: 12,
        font: bold,
        color: chordColor,
      });
    }

    page.drawText(melody, {
      x: 64,
      y: topY - 24,
      size: 15,
      font: regular,
      color: ink,
    });

    page.drawText(lyrics, {
      x: 64,
      y: topY - 46,
      size: 11,
      font: regular,
      color: muted,
    });
  };

  // Verse 1
  page.drawText('[Verse]', { x: 64, y: 660, size: 11, font: bold, color: muted });
  drawSystem(
    632,
    [
      { x: 76, text: 'C' },
      { x: 192, text: 'G/B' },
      { x: 310, text: 'Am7' },
      { x: 422, text: 'Em' },
    ],
    '|  1   2   3   5   |   5   -   3   2   |   1   -   6   1   |   5   -   -   0  |',
    '    Soft  dawn breaks   high   on the     qui - et   hills      now'
  );

  drawSystem(
    538,
    [
      { x: 76, text: 'F' },
      { x: 192, text: 'C/E' },
      { x: 310, text: 'Dm7' },
      { x: 422, text: 'G7sus4' },
    ],
    '|  4   3   2   1   |   3   -   5   -   |   2   -   4   3   |   2   -   -   0  |',
    '    Warm winds car - ry    a      gen - tle   song       home'
  );

  // Chorus
  page.drawText('[Chorus]', { x: 64, y: 444, size: 11, font: bold, color: muted });
  drawSystem(
    416,
    [
      { x: 76, text: 'Fmaj7' },
      { x: 192, text: 'G' },
      { x: 310, text: 'Em7' },
      { x: 422, text: 'Am' },
    ],
    '|  6   5   4   3   |   5   -   1   -   |   3   2   1   7   |   6   -   -   0  |',
    '    Shine out bright   with   new      hope    to - day        rise'
  );

  drawSystem(
    322,
    [
      { x: 76, text: 'Dm7' },
      { x: 192, text: 'G7' },
      { x: 310, text: 'Cmaj7' },
      { x: 422, text: 'C' },
    ],
    '|  2   3   4   5   |   5   4   3   2   |   1   -   -   -   |   1   -   -   0  |',
    '    Sing  a   sim - ple  mel - o - dy    of     peace'
  );

  // Modulation line to demonstrate mid-song key change detection
  page.drawText('[Bridge — Modulation]', {
    x: 64,
    y: 222,
    size: 11,
    font: bold,
    color: muted,
  });
  page.drawText('1=D', { x: 64, y: 192, size: 14, font: bold, color: ink });
  drawSystem(
    164,
    [
      { x: 76, text: 'D' },
      { x: 192, text: 'A/C#' },
      { x: 310, text: 'Bm7' },
      { x: 422, text: 'Gadd9' },
    ],
    '|  1   3   5   1   |   5   -   3   -   |   6   5   4   3   |   2   -   -   0  |',
    '    Lift  our voi - ces   high - er     in     this new        key'
  );

  page.drawText('Generated in-browser sample for testing PDF text extraction & transposition.', {
    x: 112,
    y: 62,
    size: 9,
    font: regular,
    color: rgb(0.55, 0.59, 0.65),
  });

  const bytes = await pdfDoc.save();
  return new File([new Uint8Array(bytes)], 'sample-morning-light-jianpu.pdf', {
    type: 'application/pdf',
  });
}
