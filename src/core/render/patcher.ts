import { transposeToken } from '../music';
import type { NormalizedPage, Token, TranspositionOptions } from '../types';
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

  for (const token of page.tokens) {
    if (!token.enabled) continue;

    const { text: newText, changed } = transposeToken(token, transposition);
    const shouldPatch = changed || options.patchUnchanged;
    if (!shouldPatch) continue;

    const colors = sourceCtx
      ? samplePatchColors(sourceCtx, token.bbox, page.width, page.height)
      : { background: '#ffffff', foreground: '#111827' };

    const padX = Math.max(2, token.bbox.height * 0.14);
    const padY = Math.max(1, token.bbox.height * 0.08);

    const bx = (token.bbox.x - padX) * scale;
    const by = (token.bbox.y - padY) * scale;
    const bw = (token.bbox.width + padX * 2) * scale;
    const bh = (token.bbox.height + padY * 2) * scale;

    // 1. Paint sampled background to cleanly erase the original token
    ctx.fillStyle = colors.background;
    ctx.fillRect(bx, by, bw, bh);

    // 2. Render updated text, shrinking slightly if replacement is wider than available slot
    const fontWeight = token.fontBold || token.kind === 'key' ? '700' : '600';
    const family = options.fontFamily || DEFAULT_FONT;
    let fontSize = Math.max(8, token.bbox.height * 0.88 * scale);

    ctx.font = `${fontWeight} ${fontSize}px ${family}`;
    const measured = ctx.measureText(newText).width;

    // Allow modest expansion (~22%) for chords like C -> F#m7 before scaling down
    const maxAllowedWidth = Math.max(token.bbox.width * 1.22, token.bbox.width + token.bbox.height * 0.8) * scale;
    if (measured > maxAllowedWidth && measured > 0) {
      const shrink = Math.max(0.68, maxAllowedWidth / measured);
      fontSize *= shrink;
      ctx.font = `${fontWeight} ${fontSize}px ${family}`;
    }

    // If new text is wider than the erased box, expand fill smoothly slightly on the right
    const finalWidth = ctx.measureText(newText).width;
    const eraseWidth = Math.max(bw, finalWidth + padX * scale);
    if (eraseWidth > bw) {
      ctx.fillStyle = colors.background;
      ctx.fillRect(bx, by, eraseWidth, bh);
    }

    ctx.fillStyle = colors.foreground;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const drawX = token.bbox.x * scale;
    const drawY = (token.bbox.y + token.bbox.height * 0.52) * scale;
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
