import { transposeToken } from '../music';
import type { NormalizedPage, Token, TranspositionOptions } from '../types';
import {
  computeUniformFontMetrics,
  resolveTokenBaselineY,
  resolveTokenFontSize,
} from './fontMetrics';
import { samplePatchColors } from './sampler';

export interface RenderPatchOptions {
  /** Override pixel scale (default 1 = full original resolution) */
  scale?: number;
  /** Draw subtle dashed highlights around tokens (useful in editor preview, off on export) */
  showHighlights?: boolean;
  /** Currently selected token id in editor preview */
  selectedTokenId?: string | null;
  /** Force redrawing token even if text didn't change (e.g. accidental toggle) */
  patchUnchanged?: boolean;
  /** Override font stack */
  fontFamily?: string;
}

const DEFAULT_FONT =
  '"Inter", "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif';

/**
 * Find the distance from `token.bbox.x` to the next enabled token on the same line,
 * so expanded replacement chords never paint over a neighboring chord.
 */
function findMaxWidthBeforeNeighbor(token: Token, allTokens: Token[]): number {
  const cy = token.bbox.y + token.bbox.height / 2;
  let nearestX = Infinity;

  for (const other of allTokens) {
    if (other.id === token.id || !other.enabled) continue;
    const otherCy = other.bbox.y + other.bbox.height / 2;
    const maxH = Math.max(token.bbox.height, other.bbox.height);
    if (Math.abs(otherCy - cy) <= maxH * 0.65 && other.bbox.x > token.bbox.x + token.bbox.width * 0.5) {
      if (other.bbox.x < nearestX) nearestX = other.bbox.x;
    }
  }

  if (!Number.isFinite(nearestX)) return Infinity;
  const gapMargin = Math.max(4, token.bbox.height * 0.25);
  return Math.max(token.bbox.width, nearestX - token.bbox.x - gapMargin);
}

/**
 * Draw a transposed version of `page` onto `targetCanvas`.
 * Never mutates `page.sourceCanvas`.
 */
export function renderPatchedPage(
  page: NormalizedPage,
  targetCanvas: HTMLCanvasElement,
  transposition: TranspositionOptions,
  options: RenderPatchOptions = {}
): void {
  const scale = options.scale ?? 1;
  const outWidth = Math.max(1, Math.round(page.width * scale));
  const outHeight = Math.max(1, Math.round(page.height * scale));

  if (targetCanvas.width !== outWidth) targetCanvas.width = outWidth;
  if (targetCanvas.height !== outHeight) targetCanvas.height = outHeight;

  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.clearRect(0, 0, outWidth, outHeight);
  ctx.drawImage(page.sourceCanvas, 0, 0, outWidth, outHeight);

  // Sample colors directly from the untouched source canvas at full resolution
  const sourceCtx = page.sourceCanvas.getContext('2d', { willReadFrequently: true });

  // Compute uniform chord & key font sizes once per page so every chord
  // keeps the exact original uploaded size instead of shrinking unevenly.
  const fontMetrics = computeUniformFontMetrics(page.tokens);

  for (const token of page.tokens) {
    if (!token.enabled) continue;

    const { text: newText, changed } = transposeToken(token, transposition);
    const shouldPatch =
      changed ||
      token.overrideText !== undefined ||
      Boolean(token.forcePatch) ||
      options.patchUnchanged;
    if (!shouldPatch) continue;

    const colors = sourceCtx
      ? samplePatchColors(sourceCtx, token.bbox, page.width, page.height)
      : { background: '#ffffff', foreground: '#111827' };

    const padX = Math.max(2, token.bbox.height * 0.14);
    const padY = Math.max(1, token.bbox.height * 0.1);

    const bx = (token.bbox.x - padX) * scale;
    const by = (token.bbox.y - padY) * scale;
    const bw = (token.bbox.width + padX * 2) * scale;
    const bh = (token.bbox.height + padY * 2) * scale;

    // 1. Paint sampled background to cleanly erase the original token
    ctx.fillStyle = colors.background;
    ctx.fillRect(bx, by, bw, bh);

    // 2. Keep uniform original font size and regular weight by default (matches typical
    //    Jianpu sheets); only render bold when explicitly detected or toggled on.
    const fontWeight = token.fontBold ? '700' : '400';
    const family = options.fontFamily || DEFAULT_FONT;
    let fontSize = resolveTokenFontSize(token, fontMetrics) * scale;

    ctx.font = `${fontWeight} ${fontSize}px ${family}`;
    const measured = ctx.measureText(newText).width;
    const maxWidthBeforeNeighbor = findMaxWidthBeforeNeighbor(token, page.tokens) * scale;

    if (measured > maxWidthBeforeNeighbor && measured > 0) {
      const shrink = Math.max(0.7, maxWidthBeforeNeighbor / measured);
      fontSize *= shrink;
      ctx.font = `${fontWeight} ${fontSize}px ${family}`;
    }

    // Expand erase patch smoothly to the right only when needed for wider text
    // (never overwriting the neighboring token).
    const finalWidth = ctx.measureText(newText).width;
    const desiredEraseWidth = Math.max(bw, finalWidth + padX * scale);
    const cappedEraseWidth = Number.isFinite(maxWidthBeforeNeighbor)
      ? Math.min(desiredEraseWidth, maxWidthBeforeNeighbor + padX * scale)
      : desiredEraseWidth;
    if (cappedEraseWidth > bw) {
      ctx.fillStyle = colors.background;
      ctx.fillRect(bx, by, cappedEraseWidth, bh);
    }

    ctx.fillStyle = colors.foreground;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    const drawX = token.bbox.x * scale;
    const drawY = resolveTokenBaselineY(token) * scale;
    ctx.fillText(newText, drawX, drawY);
  }

  // Optional interactive highlight overlay (editor preview only)
  if (options.showHighlights) {
    drawEditorHighlights(ctx, page.tokens, transposition, scale, options.selectedTokenId);
  }

  ctx.restore();
}

function drawEditorHighlights(
  ctx: CanvasRenderingContext2D,
  tokens: Token[],
  transposition: TranspositionOptions,
  scale: number,
  selectedTokenId?: string | null
): void {
  for (const token of tokens) {
    const isSelected = token.id === selectedTokenId;
    const pad = Math.max(2, token.bbox.height * 0.12) * scale;
    const x = token.bbox.x * scale - pad;
    const y = token.bbox.y * scale - pad;
    const w = token.bbox.width * scale + pad * 2;
    const h = token.bbox.height * scale + pad * 2;

    const { changed } = transposeToken(token, transposition);

    ctx.save();
    ctx.lineWidth = isSelected ? 2.5 : 1.5;

    if (!token.enabled) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.8)';
      ctx.fillStyle = 'rgba(148, 163, 184, 0.12)';
      ctx.setLineDash([4, 3]);
    } else if (isSelected) {
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.95)';
      ctx.fillStyle = 'rgba(59, 130, 246, 0.14)';
    } else if (token.kind === 'key') {
      ctx.strokeStyle = 'rgba(217, 119, 6, 0.9)';
      ctx.fillStyle = changed ? 'rgba(245, 158, 11, 0.14)' : 'rgba(245, 158, 11, 0.08)';
    } else if (token.kind === 'text') {
      ctx.strokeStyle = 'rgba(99, 102, 241, 0.85)';
      ctx.fillStyle = 'rgba(99, 102, 241, 0.1)';
    } else {
      ctx.strokeStyle = 'rgba(13, 148, 136, 0.8)';
      ctx.fillStyle = changed ? 'rgba(20, 184, 166, 0.12)' : 'rgba(20, 184, 166, 0.05)';
    }

    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }
}

export function createFullResPatchedCanvas(
  page: NormalizedPage,
  transposition: TranspositionOptions
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  renderPatchedPage(page, canvas, transposition, {
    scale: 1,
    showHighlights: false,
  });
  return canvas;
}
