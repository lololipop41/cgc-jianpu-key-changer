import { Check, Eye, EyeOff, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isChordSymbol, isKeyLabel, transposeToken } from '../core/music';
import { renderPatchedPage } from '../core/render';
import type { BBox, NormalizedPage, Token, TokenKind, TranspositionOptions } from '../core/types';

type ResizeHandle = 'nw' | 'ne' | 'sw' | 'se' | 'e' | 's';

type InteractionState =
  | { mode: 'draw'; startX: number; startY: number }
  | { mode: 'move'; tokenId: string; startX: number; startY: number; origBBox: BBox }
  | {
      mode: 'resize';
      tokenId: string;
      handle: ResizeHandle;
      startX: number;
      startY: number;
      origBBox: BBox;
    };

interface PageCanvasProps {
  page: NormalizedPage;
  transposition: TranspositionOptions;
  showOriginal: boolean;
  showHighlights: boolean;
  selectedTokenId: string | null;
  addMode: boolean;
  autoFocusTokenId?: string | null;
  onSelectToken: (tokenId: string | null) => void;
  onAddTokenAtBBox: (bbox: BBox) => void;
  onUpdateToken: (updated: Token) => void;
  onDeleteToken: (tokenId: string) => void;
  onAutoFocusHandled?: () => void;
}

export function PageCanvas({
  page,
  transposition,
  showOriginal,
  showHighlights,
  selectedTokenId,
  addMode,
  autoFocusTokenId,
  onSelectToken,
  onAddTokenAtBBox,
  onUpdateToken,
  onDeleteToken,
  onAutoFocusHandled,
}: PageCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [interaction, setInteraction] = useState<InteractionState | null>(null);
  const [dragRect, setDragRect] = useState<BBox | null>(null);

  const selectedToken = page.tokens.find((t) => t.id === selectedTokenId) ?? null;
  const [inlineText, setInlineText] = useState('');

  useEffect(() => {
    setInlineText(selectedToken?.text ?? '');
  }, [selectedToken?.id, selectedToken?.text]);

  useEffect(() => {
    if (selectedTokenId && selectedTokenId === autoFocusTokenId) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
      onAutoFocusHandled?.();
    }
  }, [selectedTokenId, autoFocusTokenId, onAutoFocusHandled]);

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

  // Arrow-key nudge & Delete/Escape shortcuts for selected box
  useEffect(() => {
    if (!selectedToken) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        if (e.key === 'Escape') {
          target.blur();
          onSelectToken(null);
        }
        return;
      }

      const step = e.shiftKey ? 5 : 1;
      if (e.key === 'Escape') {
        onSelectToken(null);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        onDeleteToken(selectedToken.id);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onUpdateToken({ ...selectedToken, bbox: { ...selectedToken.bbox, x: Math.max(0, selectedToken.bbox.x - step) } });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onUpdateToken({ ...selectedToken, bbox: { ...selectedToken.bbox, x: Math.min(page.width - selectedToken.bbox.width, selectedToken.bbox.x + step) } });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        onUpdateToken({ ...selectedToken, bbox: { ...selectedToken.bbox, y: Math.max(0, selectedToken.bbox.y - step) } });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        onUpdateToken({ ...selectedToken, bbox: { ...selectedToken.bbox, y: Math.min(page.height - selectedToken.bbox.height, selectedToken.bbox.y + step) } });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedToken, page.width, page.height, onSelectToken, onUpdateToken, onDeleteToken]);

  const toPageCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * page.width;
    const y = ((clientY - rect.top) / rect.height) * page.height;
    return {
      x: Math.max(0, Math.min(page.width, x)),
      y: Math.max(0, Math.min(page.height, y)),
    };
  };

  const getDefaultChordBox = (centerX: number, centerY: number): BBox => {
    const chordTokens = page.tokens.filter(
      (t) => t.enabled && t.kind === 'chord' && t.source !== 'manual'
    );
    const basis = chordTokens.length > 0 ? chordTokens : page.tokens;
    const avgH =
      basis.length > 0
        ? basis.reduce((sum, t) => sum + t.bbox.height, 0) / basis.length
        : Math.max(24, page.height * 0.025);
    const w = avgH * 1.6;
    return {
      x: Math.max(0, Math.min(page.width - w, centerX - w / 2)),
      y: Math.max(0, Math.min(page.height - avgH, centerY - avgH / 2)),
      width: w,
      height: avgH,
    };
  };

  const hitTestToken = (pt: { x: number; y: number }): Token | null => {
    for (let i = page.tokens.length - 1; i >= 0; i -= 1) {
      const t = page.tokens[i];
      const pad = Math.max(6, t.bbox.height * 0.25);
      if (
        pt.x >= t.bbox.x - pad &&
        pt.x <= t.bbox.x + t.bbox.width + pad &&
        pt.y >= t.bbox.y - pad &&
        pt.y <= t.bbox.y + t.bbox.height + pad
      ) {
        return t;
      }
    }
    return null;
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = toPageCoords(e.clientX, e.clientY);

    if (addMode) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setInteraction({ mode: 'draw', startX: pt.x, startY: pt.y });
      setDragRect({ x: pt.x, y: pt.y, width: 1, height: 1 });
      return;
    }

    const hit = hitTestToken(pt);
    onSelectToken(hit?.id ?? null);
  };

  const handleCanvasDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = toPageCoords(e.clientX, e.clientY);
    const hit = hitTestToken(pt);
    if (hit) {
      onSelectToken(hit.id);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
      return;
    }
    // Double-click anywhere empty on the sheet to immediately drop a new chord box
    onAddTokenAtBBox(getDefaultChordBox(pt.x, pt.y));
  };

  const startMove = (e: React.PointerEvent, token: Token) => {
    e.stopPropagation();
    const pt = toPageCoords(e.clientX, e.clientY);
    containerRef.current?.setPointerCapture(e.pointerId);
    setInteraction({
      mode: 'move',
      tokenId: token.id,
      startX: pt.x,
      startY: pt.y,
      origBBox: { ...token.bbox },
    });
  };

  const startResize = (e: React.PointerEvent, token: Token, handle: ResizeHandle) => {
    e.stopPropagation();
    const pt = toPageCoords(e.clientX, e.clientY);
    containerRef.current?.setPointerCapture(e.pointerId);
    setInteraction({
      mode: 'resize',
      tokenId: token.id,
      handle,
      startX: pt.x,
      startY: pt.y,
      origBBox: { ...token.bbox },
    });
  };

  const handleContainerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interaction) return;
    const pt = toPageCoords(e.clientX, e.clientY);

    if (interaction.mode === 'draw') {
      setDragRect({
        x: Math.min(interaction.startX, pt.x),
        y: Math.min(interaction.startY, pt.y),
        width: Math.abs(pt.x - interaction.startX),
        height: Math.abs(pt.y - interaction.startY),
      });
      return;
    }

    const token = page.tokens.find((t) => t.id === interaction.tokenId);
    if (!token) return;

    const dx = pt.x - interaction.startX;
    const dy = pt.y - interaction.startY;
    const orig = interaction.origBBox;

    if (interaction.mode === 'move') {
      onUpdateToken({
        ...token,
        bbox: {
          ...orig,
          x: Math.max(0, Math.min(page.width - orig.width, orig.x + dx)),
          y: Math.max(0, Math.min(page.height - orig.height, orig.y + dy)),
        },
      });
      return;
    }

    if (interaction.mode === 'resize') {
      const minSize = 10;
      let { x, y, width, height } = orig;
      const h = interaction.handle;

      if (h.includes('e')) {
        width = Math.max(minSize, Math.min(page.width - x, orig.width + dx));
      }
      if (h.includes('s')) {
        height = Math.max(minSize, Math.min(page.height - y, orig.height + dy));
      }
      if (h.includes('w')) {
        const nextX = Math.max(0, Math.min(orig.x + orig.width - minSize, orig.x + dx));
        width = orig.x + orig.width - nextX;
        x = nextX;
      }
      if (h.includes('n')) {
        const nextY = Math.max(0, Math.min(orig.y + orig.height - minSize, orig.y + dy));
        height = orig.y + orig.height - nextY;
        y = nextY;
      }

      onUpdateToken({
        ...token,
        bbox: { x, y, width, height },
      });
    }
  };

  const handleContainerPointerUp = () => {
    if (!interaction) return;

    if (interaction.mode === 'draw') {
      const rect = dragRect;
      setDragRect(null);
      if (!rect || (rect.width < 10 && rect.height < 10)) {
        onAddTokenAtBBox(getDefaultChordBox(interaction.startX, interaction.startY));
      } else {
        onAddTokenAtBBox({
          x: rect.x,
          y: rect.y,
          width: Math.max(12, rect.width),
          height: Math.max(12, rect.height),
        });
      }
    }

    setInteraction(null);
  };

  const commitInlineText = (nextText?: string) => {
    if (!selectedToken) return;
    const trimmed = (nextText ?? inlineText).trim();
    if (!trimmed) return;
    let nextKind: TokenKind = selectedToken.kind;
    if (isKeyLabel(trimmed)) nextKind = 'key';
    else if (isChordSymbol(trimmed)) nextKind = 'chord';

    if (trimmed !== selectedToken.text || nextKind !== selectedToken.kind) {
      onUpdateToken({
        ...selectedToken,
        text: trimmed,
        kind: nextKind,
      });
    }
  };

  const selectedStyle = selectedToken
    ? {
        left: `${(selectedToken.bbox.x / page.width) * 100}%`,
        top: `${(selectedToken.bbox.y / page.height) * 100}%`,
        width: `${(selectedToken.bbox.width / page.width) * 100}%`,
        height: `${(selectedToken.bbox.height / page.height) * 100}%`,
      }
    : undefined;

  const toolbarNearTop = selectedToken ? selectedToken.bbox.y / page.height < 0.14 : false;
  const toolbarNearRight = selectedToken ? selectedToken.bbox.x / page.width > 0.65 : false;

  const preview = selectedToken
    ? transposeToken({ text: inlineText || selectedToken.text, kind: selectedToken.kind }, transposition)
    : null;

  const dragStyle = dragRect
    ? {
        left: `${(dragRect.x / page.width) * 100}%`,
        top: `${(dragRect.y / page.height) * 100}%`,
        width: `${(dragRect.width / page.width) * 100}%`,
        height: `${(dragRect.height / page.height) * 100}%`,
      }
    : undefined;

  return (
    <div
      ref={containerRef}
      onPointerMove={handleContainerPointerMove}
      onPointerUp={handleContainerPointerUp}
      onPointerCancel={handleContainerPointerUp}
      className="relative mx-auto w-full max-w-4xl overflow-visible rounded-xl border border-slate-200 bg-white shadow-sm"
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handleCanvasPointerDown}
        onDoubleClick={handleCanvasDoubleClick}
        className={`block h-auto w-full select-none rounded-xl ${
          addMode ? 'cursor-crosshair' : 'cursor-default'
        }`}
      />

      {/* Draw-new-box marquee */}
      {dragRect && dragStyle && (
        <div
          style={dragStyle}
          className="pointer-events-none absolute border-2 border-dashed border-blue-600 bg-blue-500/15"
        />
      )}

      {/* Direct on-canvas drag/resize overlay & floating mini-toolbar */}
      {selectedToken && selectedStyle && !showOriginal && !addMode && (
        <div style={selectedStyle} className="absolute z-10">
          {/* Draggable body to move box */}
          <div
            onPointerDown={(e) => startMove(e, selectedToken)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              inputRef.current?.focus();
              inputRef.current?.select();
            }}
            title="Drag to move · Arrow keys to nudge"
            className="h-full w-full cursor-move rounded-[2px] border-2 border-blue-600 bg-blue-500/10"
          />

          {/* Resize handles */}
          {(
            [
              { h: 'nw', cls: '-left-1.5 -top-1.5 cursor-nwse-resize' },
              { h: 'ne', cls: '-right-1.5 -top-1.5 cursor-nesw-resize' },
              { h: 'sw', cls: '-bottom-1.5 -left-1.5 cursor-nesw-resize' },
              { h: 'se', cls: '-bottom-1.5 -right-1.5 cursor-nwse-resize' },
              { h: 'e', cls: '-right-1.5 top-1/2 -translate-y-1/2 cursor-ew-resize' },
              { h: 's', cls: '-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize' },
            ] as const
          ).map(({ h, cls }) => (
            <div
              key={h}
              onPointerDown={(e) => startResize(e, selectedToken, h)}
              title="Drag to resize"
              className={`absolute h-2.5 w-2.5 rounded-full border border-blue-700 bg-white shadow-xs ${cls}`}
            />
          ))}

          {/* Floating mini-editor directly attached to the selected box */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className={`absolute z-20 flex flex-nowrap items-center gap-1 rounded-xl border border-slate-200 bg-white/95 p-1.5 shadow-lg backdrop-blur ${
              toolbarNearTop ? 'top-full mt-2.5' : 'bottom-full mb-2.5'
            } ${toolbarNearRight ? 'right-0' : 'left-0'}`}
          >
            <input
              ref={inputRef}
              type="text"
              value={inlineText}
              onChange={(e) => {
                const next = e.target.value;
                setInlineText(next);
                const trimmed = next.trim();
                if (isKeyLabel(trimmed) || isChordSymbol(trimmed)) {
                  commitInlineText(trimmed);
                }
              }}
              onBlur={() => commitInlineText()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  commitInlineText();
                  e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  e.stopPropagation();
                  onSelectToken(null);
                }
              }}
              aria-label="Edit text"
              placeholder="C / 1=G / G原调"
              className="w-24 rounded-md border border-slate-300 px-2 py-1 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            />

            {preview && selectedToken.enabled && preview.changed && (
              <span className="hidden rounded bg-slate-100 px-1.5 py-1 font-mono text-[11px] font-medium text-slate-600 sm:inline">
                → {preview.text}
              </span>
            )}

            <button
              type="button"
              onClick={() =>
                onUpdateToken({
                  ...selectedToken,
                  kind: selectedToken.kind === 'key' ? 'chord' : 'key',
                })
              }
              title="Switch between Chord and Key label"
              className={`rounded-md px-1.5 py-1 text-[11px] font-semibold transition ${
                selectedToken.kind === 'key'
                  ? 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                  : 'bg-teal-100 text-teal-800 hover:bg-teal-200'
              }`}
            >
              {selectedToken.kind === 'key' ? 'Key' : 'Chord'}
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdateToken({
                  ...selectedToken,
                  fontBold: !selectedToken.fontBold,
                })
              }
              title="Toggle Bold / Regular"
              className={`rounded-md px-2 py-1 text-xs transition ${
                selectedToken.fontBold
                  ? 'bg-slate-800 font-bold text-white'
                  : 'bg-slate-100 font-normal text-slate-600 hover:bg-slate-200'
              }`}
            >
              B
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdateToken({
                  ...selectedToken,
                  enabled: !selectedToken.enabled,
                })
              }
              title={selectedToken.enabled ? 'Ignore this box' : 'Enable this box'}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              {selectedToken.enabled ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => onDeleteToken(selectedToken.id)}
              title="Delete box (Delete)"
              className="rounded-md p-1 text-red-500 hover:bg-red-50 hover:text-red-700"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => {
                commitInlineText();
                onSelectToken(null);
              }}
              title="Done"
              className="rounded-md bg-blue-600 p-1 text-white hover:bg-blue-700"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
