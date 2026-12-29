import type { BBox } from '../types';

export interface PatchColors {
  background: string;
  foreground: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function median(values: number[]): number {
  if (values.length === 0) return 255;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Sample surrounding border pixels to pick the natural paper background color
 * and darkest interior pixels to estimate the original ink color.
 */
export function samplePatchColors(
  ctx: CanvasRenderingContext2D,
  bbox: BBox,
  canvasWidth: number,
  canvasHeight: number
): PatchColors {
  const pad = Math.max(2, Math.round(bbox.height * 0.16));
  const x0 = clamp(Math.floor(bbox.x - pad), 0, canvasWidth - 1);
  const y0 = clamp(Math.floor(bbox.y - pad), 0, canvasHeight - 1);
  const x1 = clamp(Math.ceil(bbox.x + bbox.width + pad), 0, canvasWidth);
  const y1 = clamp(Math.ceil(bbox.y + bbox.height + pad), 0, canvasHeight);

  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);

  let imageData: ImageData;
  try {
    imageData = ctx.getImageData(x0, y0, w, h);
  } catch {
    return { background: '#ffffff', foreground: '#111827' };
  }

  const data = imageData.data;
  const bgR: number[] = [];
  const bgG: number[] = [];
  const bgB: number[] = [];

  const samplePixel = (px: number, py: number) => {
    const idx = (py * w + px) * 4;
    const a = data[idx + 3];
    if (a < 20) {
      bgR.push(255);
      bgG.push(255);
      bgB.push(255);
      return;
    }
    bgR.push(data[idx]);
    bgG.push(data[idx + 1]);
    bgB.push(data[idx + 2]);
  };

  // Sample outer perimeter ring for background color
  for (let px = 0; px < w; px += 1) {
    samplePixel(px, 0);
    if (h > 1) samplePixel(px, h - 1);
  }
  for (let py = 1; py < h - 1; py += 1) {
    samplePixel(0, py);
    if (w > 1) samplePixel(w - 1, py);
  }

  // Filter out stray dark strokes touching the border by keeping brightest 60%
  const bgSamples = bgR
    .map((r, i) => ({ r, g: bgG[i], b: bgB[i], lum: luminance(r, bgG[i], bgB[i]) }))
    .sort((a, b) => b.lum - a.lum);
  const keepCount = Math.max(1, Math.ceil(bgSamples.length * 0.6));
  const bright = bgSamples.slice(0, keepCount);

  const backgroundR = median(bright.map((p) => p.r));
  const backgroundG = median(bright.map((p) => p.g));
  const backgroundB = median(bright.map((p) => p.b));
  const bgLum = luminance(backgroundR, backgroundG, backgroundB);

  // Sample interior pixels that contrast strongly with the background for ink color
  const inkPixels: Array<{ r: number; g: number; b: number; dist: number }> = [];
  const innerX0 = clamp(Math.floor(bbox.x - x0), 0, w - 1);
  const innerY0 = clamp(Math.floor(bbox.y - y0), 0, h - 1);
  const innerX1 = clamp(Math.ceil(bbox.x + bbox.width - x0), innerX0 + 1, w);
  const innerY1 = clamp(Math.ceil(bbox.y + bbox.height - y0), innerY0 + 1, h);

  const step = Math.max(1, Math.floor(Math.max(innerX1 - innerX0, innerY1 - innerY0) / 36));
  for (let py = innerY0; py < innerY1; py += step) {
    for (let px = innerX0; px < innerX1; px += step) {
      const idx = (py * w + px) * 4;
      if (data[idx + 3] < 100) continue;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const dist = Math.abs(luminance(r, g, b) - bgLum);
      if (dist > 45) {
        inkPixels.push({ r, g, b, dist });
      }
    }
  }

  let foreground = bgLum > 128 ? '#111827' : '#f8fafc';
  if (inkPixels.length >= 3) {
    inkPixels.sort((a, b) => b.dist - a.dist);
    const strong = inkPixels.slice(0, Math.max(3, Math.ceil(inkPixels.length * 0.4)));
    foreground = rgbToHex(
      median(strong.map((p) => p.r)),
      median(strong.map((p) => p.g)),
      median(strong.map((p) => p.b))
    );
  }

  return {
    background: rgbToHex(backgroundR, backgroundG, backgroundB),
    foreground,
  };
}
