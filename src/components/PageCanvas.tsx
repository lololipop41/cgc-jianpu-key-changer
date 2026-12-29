import { useEffect, useRef, useState } from 'react';
import { renderPatchedPage } from '../core/render';
import type { BBox, NormalizedPage, Token, TranspositionOptions } from '../core/types';

interface PageCanvasProps {
  page: NormalizedPage;
  transposition: TranspositionOptions;
  showOriginal: boolean;
  showHighlights: boolean;
  selectedTokenId: string | null;
  addMode: boolean;
  onSelectToken: (tokenId: string | null) => void;
  onAddTokenAtBBox: (bbox: BBox) => void;
}

export function PageCanvas({
  page,
  transposition,
  showOriginal,
  showHighlights,
  selectedTokenId,
  addMode,
  onSelectToken,
  onAddTokenAtBBox,
}: PageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragRect, setDragRect] = useState<BBox | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (showOriginal) {
      if (canvas.width !== page.width) canvas.width = page.width;
      if (canvas.height !== page.height) canvas.height = page.height;
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(page.sourceCanvas, 0, 0);
      return;
    }

    renderPatchedPage(page, canvas, transposition, {
      scale: 1,
      showHighlights,
      selectedTokenId,
    });
  }, [page, transposition, showOriginal, showHighlights, selectedTokenId]);

  const toPageCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * page.width;
    const y = ((e.clientY - rect.top) / rect.height) * page.height;
    return {
      x: Math.max(0, Math.min(page.width, x)),
      y: Math.max(0, Math.min(page.height, y)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = toPageCoords(e);

    if (addMode) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragStart(pt);
      setDragRect({ x: pt.x, y: pt.y, width: 1, height: 1 });
      return;
    }

    // Hit-test tokens (reverse order so topmost wins)
    let hit: Token | null = null;
    for (let i = page.tokens.length - 1; i >= 0; i -= 1) {
      const t = page.tokens[i];
      const pad = Math.max(6, t.bbox.height * 0.25);
      if (
        pt.x >= t.bbox.x - pad &&
        pt.x <= t.bbox.x + t.bbox.width + pad &&
        pt.y >= t.bbox.y - pad &&
        pt.y <= t.bbox.y + t.bbox.height + pad
      ) {
        hit = t;
        break;
      }
    }

    onSelectToken(hit?.id ?? null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!addMode || !dragStart) return;
    const pt = toPageCoords(e);
    setDragRect({
      x: Math.min(dragStart.x, pt.x),
      y: Math.min(dragStart.y, pt.y),
      width: Math.abs(pt.x - dragStart.x),
      height: Math.abs(pt.y - dragStart.y),
    });
  };

  const handlePointerUp = () => {
    if (!addMode || !dragStart) return;
    const rect = dragRect;
    setDragStart(null);
    setDragRect(null);

    if (!rect || (rect.width < 10 && rect.height < 10)) {
      // Single click: drop a default-sized box matching existing chords on the page
      const chordTokens = page.tokens.filter((t) => t.enabled && t.kind === 'chord' && t.source !== 'manual');
      const basis = chordTokens.length > 0 ? chordTokens : page.tokens;
      const avgH =
        basis.length > 0
          ? basis.reduce((sum, t) => sum + t.bbox.height, 0) / basis.length
          : Math.max(24, page.height * 0.025);
      const w = avgH * 1.6;
      onAddTokenAtBBox({
        x: Math.max(0, dragStart.x - w / 2),
        y: Math.max(0, dragStart.y - avgH / 2),
        width: w,
        height: avgH,
      });
    } else {
      onAddTokenAtBBox({
        x: rect.x,
        y: rect.y,
        width: Math.max(12, rect.width),
        height: Math.max(12, rect.height),
      });
    }
  };

  const dragStyle = dragRect
    ? {
        left: `${(dragRect.x / page.width) * 100}%`,
        top: `${(dragRect.y / page.height) * 100}%`,
        width: `${(dragRect.width / page.width) * 100}%`,
        height: `${(dragRect.height / page.height) * 100}%`,
      }
    : undefined;

  return (
    <div className="relative mx-auto w-full max-w-4xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        className={`block h-auto w-full select-none ${
          addMode ? 'cursor-crosshair' : 'cursor-pointer'
        }`}
      />
      {dragRect && dragStyle && (
        <div
          style={dragStyle}
          className="pointer-events-none absolute border-2 border-dashed border-blue-600 bg-blue-500/15"
        />
      )}
    </div>
  );
}
