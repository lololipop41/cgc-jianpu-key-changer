import { Check, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isChordSymbol, isKeyLabel, transposeToken } from '../core/music';
import type { Token, TokenKind, TranspositionOptions } from '../core/types';

interface TokenEditorPopoverProps {
  token: Token;
  transposition: TranspositionOptions;
  onUpdate: (updated: Token) => void;
  onDelete: (tokenId: string) => void;
  onClose: () => void;
}

export function TokenEditorPopover({
  token,
  transposition,
  onUpdate,
  onDelete,
  onClose,
}: TokenEditorPopoverProps) {
  const [text, setText] = useState(token.text);
  const [kind, setKind] = useState<TokenKind>(token.kind);
  const [enabled, setEnabled] = useState(token.enabled);
  const [fontBold, setFontBold] = useState(Boolean(token.fontBold));

  useEffect(() => {
    setText(token.text);
    setKind(token.kind);
    setEnabled(token.enabled);
    setFontBold(Boolean(token.fontBold));
  }, [token]);

  const preview = transposeToken({ text, kind }, transposition);

  const commit = (overrides?: Partial<Token>) => {
    const trimmed = (overrides?.text ?? text).trim();
    if (!trimmed) return;
    onUpdate({
      ...token,
      text: trimmed,
      kind: overrides?.kind ?? kind,
      enabled: overrides?.enabled ?? enabled,
      fontBold: overrides?.fontBold ?? fontBold,
    });
  };

  const handleTextChange = (next: string) => {
    setText(next);
    const trimmed = next.trim();
    if (isKeyLabel(trimmed)) {
      if (kind !== 'key') setKind('key');
    } else if (isChordSymbol(trimmed)) {
      if (kind !== 'chord') setKind('chord');
    } else if (kind !== 'text') {
      setKind('text');
    }
  };

  const nudgeBox = (dx: number, dy: number, dw = 0, dh = 0) => {
    onUpdate({
      ...token,
      text: text.trim() || token.text,
      kind,
      enabled,
      fontBold,
      bbox: {
        x: Math.max(0, token.bbox.x + dx),
        y: Math.max(0, token.bbox.y + dy),
        width: Math.max(6, token.bbox.width + dw),
        height: Math.max(6, token.bbox.height + dh),
      },
    });
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span
            className={`inline-block h-2.5 w-2.5 rounded-full ${
              kind === 'key' ? 'bg-amber-500' : 'bg-teal-500'
            }`}
          />
          <h3 className="text-sm font-semibold text-slate-900">Edit detected item</h3>
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-500">
            {token.source}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          aria-label="Close editor"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="space-y-3">
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600">
            Original text in score
          </label>
          <input
            type="text"
            value={text}
            onChange={(e) => handleTextChange(e.target.value)}
            onBlur={() => commit()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                commit();
              }
            }}
            placeholder="e.g. F, C/E, 1=F, or F调"
            className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
          />
          <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500">
            <span>Transposed output:</span>
            <span className="rounded bg-slate-100 px-2 py-0.5 font-mono font-semibold text-slate-800">
              {enabled ? preview.text : '(unchanged)'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="grid flex-1 grid-cols-3 rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-medium">
            <button
              type="button"
              onClick={() => {
                setKind('key');
                commit({ kind: 'key' });
              }}
              className={`rounded-md py-1.5 transition ${
                kind === 'key'
                  ? 'bg-white text-amber-700 shadow-xs'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              Key
            </button>
            <button
              type="button"
              onClick={() => {
                setKind('chord');
                commit({ kind: 'chord' });
              }}
              className={`rounded-md py-1.5 transition ${
                kind === 'chord'
                  ? 'bg-white text-teal-700 shadow-xs'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              Chord
            </button>
            <button
              type="button"
              onClick={() => {
                setKind('text');
                commit({ kind: 'text', forcePatch: true });
              }}
              className={`rounded-md py-1.5 transition ${
                kind === 'text'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              Text
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              const next = !fontBold;
              setFontBold(next);
              commit({ fontBold: next });
            }}
            title="Toggle bold text for this item"
            className={`rounded-lg border px-2.5 py-1.5 text-xs transition ${
              fontBold
                ? 'border-slate-800 bg-slate-800 font-bold text-white'
                : 'border-slate-200 bg-white font-normal text-slate-600 hover:bg-slate-50'
            }`}
          >
            {fontBold ? 'Bold' : 'Regular'}
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !enabled;
              setEnabled(next);
              commit({ enabled: next });
            }}
            className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              enabled
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : 'border-slate-200 bg-slate-50 text-slate-500'
            }`}
          >
            {enabled ? 'Active' : 'Ignored'}
          </button>
        </div>

        {/* Fine position / size adjustment */}
        <div className="rounded-lg bg-slate-50 p-2.5">
          <div className="mb-1.5 text-[11px] font-medium text-slate-500">
            Fine-tune box position & size
          </div>
          <div className="grid grid-cols-4 gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => nudgeBox(-4, 0)}
              className="rounded border border-slate-200 bg-white py-1 font-medium text-slate-600 hover:bg-slate-100"
            >
              ← X
            </button>
            <button
              type="button"
              onClick={() => nudgeBox(4, 0)}
              className="rounded border border-slate-200 bg-white py-1 font-medium text-slate-600 hover:bg-slate-100"
            >
              X →
            </button>
            <button
              type="button"
              onClick={() => nudgeBox(0, -3)}
              className="rounded border border-slate-200 bg-white py-1 font-medium text-slate-600 hover:bg-slate-100"
            >
              ↑ Y
            </button>
            <button
              type="button"
              onClick={() => nudgeBox(0, 3)}
              className="rounded border border-slate-200 bg-white py-1 font-medium text-slate-600 hover:bg-slate-100"
            >
              Y ↓
            </button>
            <button
              type="button"
              onClick={() => nudgeBox(0, 0, -6, 0)}
              className="rounded border border-slate-200 bg-white py-1 font-medium text-slate-600 hover:bg-slate-100"
            >
              W −
            </button>
            <button
              type="button"
              onClick={() => nudgeBox(0, 0, 6, 0)}
              className="rounded border border-slate-200 bg-white py-1 font-medium text-slate-600 hover:bg-slate-100"
            >
              W +
            </button>
            <button
              type="button"
              onClick={() => nudgeBox(0, 0, 0, -4)}
              className="rounded border border-slate-200 bg-white py-1 font-medium text-slate-600 hover:bg-slate-100"
            >
              H −
            </button>
            <button
              type="button"
              onClick={() => nudgeBox(0, 0, 0, 4)}
              className="rounded border border-slate-200 bg-white py-1 font-medium text-slate-600 hover:bg-slate-100"
            >
              H +
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={() => onDelete(token.id)}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove
          </button>
          <button
            type="button"
            onClick={() => commit()}
            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
          >
            <Check className="h-3.5 w-3.5" />
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}
