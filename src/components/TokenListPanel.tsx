import { ArrowRight, Eye, EyeOff, Lock } from 'lucide-react';
import { transposeToken } from '../core/music';
import type { Token, TranspositionOptions } from '../core/types';

interface TokenListPanelProps {
  tokens: Token[];
  transposition: TranspositionOptions;
  selectedTokenId: string | null;
  onSelect: (tokenId: string) => void;
  onToggleEnabled: (tokenId: string) => void;
}

export function TokenListPanel({
  tokens,
  transposition,
  selectedTokenId,
  onSelect,
  onToggleEnabled,
}: TokenListPanelProps) {
  const keyTokens = tokens.filter((t) => t.kind === 'key');
  const chordTokens = tokens.filter((t) => t.kind === 'chord');
  const textTokens = tokens.filter((t) => t.kind === 'text');

  if (tokens.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-white p-5 text-center text-sm text-slate-500">
        No keys or chords detected on this page yet.
        <br />
        <span className="text-xs text-slate-400">
          <strong className="font-medium text-slate-600">Double-click</strong> anywhere on the sheet to add a box manually.
        </span>
      </div>
    );
  }

  const renderGroup = (title: string, items: Token[], accent: 'amber' | 'teal' | 'indigo') => {
    if (items.length === 0) return null;

    return (
      <div>
        <div className="mb-1.5 flex items-center justify-between px-1 text-xs font-semibold uppercase tracking-wider text-slate-500">
          <span>{title}</span>
          <span>{items.length}</span>
        </div>
        <div className="space-y-1">
          {items.map((token) => {
            const { text: nextText, changed } = transposeToken(token, transposition);
            const isSelected = token.id === selectedTokenId;
            return (
              <div
                key={token.id}
                onClick={() => onSelect(token.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(token.id);
                  }
                }}
                className={`flex cursor-pointer items-center justify-between rounded-lg border px-2.5 py-1.5 text-sm transition ${
                  isSelected
                    ? 'border-blue-400 bg-blue-50/70'
                    : token.enabled
                    ? 'border-slate-200 bg-white hover:border-slate-300'
                    : 'border-slate-100 bg-slate-50 opacity-55'
                }`}
              >
                <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      accent === 'amber'
                        ? 'bg-amber-500'
                        : accent === 'indigo'
                        ? 'bg-indigo-500'
                        : 'bg-teal-500'
                    }`}
                  />
                  <span className="truncate text-slate-600">{token.text}</span>
                  {token.enabled && (changed || token.overrideText !== undefined) && (
                    <>
                      <ArrowRight className="h-3 w-3 shrink-0 text-slate-400" />
                      <span
                        className={`truncate font-semibold ${
                          token.overrideText !== undefined ? 'text-indigo-700' : 'text-slate-900'
                        }`}
                      >
                        {nextText}
                      </span>
                      {token.overrideText !== undefined && (
                        <Lock
                          className="h-2.5 w-2.5 shrink-0 text-indigo-500"
                          aria-label="Locked override"
                        />
                      )}
                    </>
                  )}
                  {token.source === 'ocr' && token.confidence < 0.8 && (
                    <span
                      title={`OCR confidence ${Math.round(token.confidence * 100)}%`}
                      className="rounded bg-amber-100 px-1 text-[10px] font-sans font-medium text-amber-700"
                    >
                      check
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleEnabled(token.id);
                  }}
                  title={token.enabled ? 'Ignore this item' : 'Include this item'}
                  className="ml-2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  {token.enabled ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {renderGroup('Key signatures', keyTokens, 'amber')}
      {renderGroup('Chord symbols', chordTokens, 'teal')}
      {renderGroup('Free text', textTokens, 'indigo')}
    </div>
  );
}
