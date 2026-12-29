import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileDown,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  ScanSearch,
  Upload,
} from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import {
  createSampleJianpuPdf,
  createTokenId,
  loadScoreFile,
} from '../core/detect';
import {
  MAJOR_KEY_OPTIONS,
  detectPrimaryKey,
  formatKeyDisplay,
  semitonesBetweenKeys,
  transposePitchClass,
  noteToPitchClass,
} from '../core/music';
import {
  exportAllPagesAsJpg,
  exportPageAsJpg,
  exportPagesAsPdf,
  sanitizeFilenameBase,
} from '../core/render';
import type {
  AccidentalStyle,
  BBox,
  DetectionProgress,
  NormalizedPage,
  Token,
  TranspositionOptions,
} from '../core/types';
import { PageCanvas } from './PageCanvas';
import { TokenListPanel } from './TokenListPanel';
import { UploadDropzone } from './UploadDropzone';

const CONFIDENCE_STORAGE_KEY = 'jianpu-ocr-confidence';
const PROXY_URL_STORAGE_KEY = 'jianpu-ocr-proxy-url';
const DEFAULT_CONFIDENCE = 35;
const DEFAULT_PROXY_URL = 'https://jianpu-ocr-proxy.jianpuocr.workers.dev';
const ENV_PROXY_URL =
  (import.meta.env.VITE_OCR_PROXY_URL as string | undefined)?.trim() || DEFAULT_PROXY_URL;

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CONFIDENCE;
  return Math.max(10, Math.min(95, Math.round(value)));
}

function loadCachedConfidence(): number {
  try {
    const raw = window.localStorage.getItem(CONFIDENCE_STORAGE_KEY);
    if (raw === null) return DEFAULT_CONFIDENCE;
    return clampConfidence(Number(raw));
  } catch {
    return DEFAULT_CONFIDENCE;
  }
}

function saveCachedConfidence(value: number): void {
  try {
    window.localStorage.setItem(CONFIDENCE_STORAGE_KEY, String(clampConfidence(value)));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

function loadCachedProxyUrl(): string {
  try {
    const raw = window.localStorage.getItem(PROXY_URL_STORAGE_KEY);
    if (raw !== null) return raw.trim();
  } catch {
    // Ignore storage errors
  }
  return ENV_PROXY_URL;
}

function saveCachedProxyUrl(url: string): void {
  try {
    const trimmed = url.trim();
    if (trimmed) {
      window.localStorage.setItem(PROXY_URL_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(PROXY_URL_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export interface ScoreKeyChangerProps {
  /** Optional callback fired whenever pages/tokens finish loading */
  onScoreLoaded?: (meta: { filename: string; pageCount: number; detectedKey: string | null }) => void;
  /** Hide the outer page header when embedding inside another app */
  embedded?: boolean;
}

export function ScoreKeyChanger({ onScoreLoaded, embedded = false }: ScoreKeyChangerProps) {
  const [pages, setPages] = useState<NormalizedPage[]>([]);
  const [filename, setFilename] = useState<string>('');
  const [activePageIndex, setActivePageIndex] = useState(0);

  const [sourceKeyOverride, setSourceKeyOverride] = useState<string | null>(null);
  const [semitones, setSemitones] = useState<number>(0);
  const [accidentalStyle, setAccidentalStyle] = useState<AccidentalStyle>('auto');

  const [showOriginal, setShowOriginal] = useState(false);
  const [showHighlights, setShowHighlights] = useState(true);
  const [includeChineseKeys, setIncludeChineseKeys] = useState(true);
  const [ocrConfidence, setOcrConfidence] = useState<number>(() => loadCachedConfidence());
  const [proxyUrl, setProxyUrl] = useState<string>(() => loadCachedProxyUrl());
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null);
  const [autoFocusTokenId, setAutoFocusTokenId] = useState<string | null>(null);

  const handleChangeConfidence = useCallback((next: number) => {
    const clamped = clampConfidence(next);
    setOcrConfidence(clamped);
    saveCachedConfidence(clamped);
  }, []);

  const handleChangeProxyUrl = useCallback((next: string) => {
    setProxyUrl(next);
    saveCachedProxyUrl(next);
  }, []);

  const [progress, setProgress] = useState<DetectionProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState<'jpg' | 'pdf' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastFile, setLastFile] = useState<File | null>(null);

  const allTokens = useMemo(() => pages.flatMap((p) => p.tokens), [pages]);
  const detectedPrimary = useMemo(() => detectPrimaryKey(allTokens), [allTokens]);

  const effectiveSourceKey = sourceKeyOverride ?? detectedPrimary?.displayKey ?? 'C';
  const effectiveSourcePc = noteToPitchClass(effectiveSourceKey) ?? 0;
  const targetPc = transposePitchClass(effectiveSourcePc, semitones);
  const targetKeyOption =
    MAJOR_KEY_OPTIONS.find((k) => k.pitchClass === targetPc) ?? MAJOR_KEY_OPTIONS[0];

  const transposition: TranspositionOptions = useMemo(
    () => ({
      semitones,
      targetKey: targetKeyOption.value,
      accidentalStyle,
    }),
    [semitones, targetKeyOption.value, accidentalStyle]
  );

  const activePage = pages[activePageIndex] ?? null;

  const handleLoadFile = useCallback(
    async (file: File, forceOcr = false, confidenceOverride?: number) => {
      setError(null);
      setBusy(true);
      setSelectedTokenId(null);
      setShowOriginal(false);
      const effectiveConfidence = clampConfidence(confidenceOverride ?? ocrConfidence);
      setProgress({
        stage: 'loading',
        pageIndex: 0,
        totalPages: 1,
        progress: 0.05,
        message: 'Reading file…',
      });

      try {
        const loaded = await loadScoreFile(file, {
          forceOcr,
          includeChineseKeys,
          minConfidence: effectiveConfidence / 100,
          proxyUrl: proxyUrl.trim() || undefined,
          onProgress: (p) => setProgress(p),
        });
        setPages(loaded);
        setFilename(file.name);
        setLastFile(file);
        setActivePageIndex(0);
        setSourceKeyOverride(null);
        setSemitones(0);

        const primary = detectPrimaryKey(loaded.flatMap((p) => p.tokens));
        onScoreLoaded?.({
          filename: file.name,
          pageCount: loaded.length,
          detectedKey: primary?.displayKey ?? null,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to process score file.';
        setError(msg);
      } finally {
        setBusy(false);
        setProgress(null);
      }
    },
    [onScoreLoaded, includeChineseKeys, ocrConfidence, proxyUrl]
  );

  const handleLoadSample = useCallback(async () => {
    const sample = await createSampleJianpuPdf();
    await handleLoadFile(sample);
  }, [handleLoadFile]);

  const handleReset = () => {
    setPages([]);
    setFilename('');
    setLastFile(null);
    setActivePageIndex(0);
    setSourceKeyOverride(null);
    setSemitones(0);
    setSelectedTokenId(null);
    setShowOriginal(false);
    setError(null);
  };

  const handleSelectTargetKey = (nextKeyValue: string) => {
    setSemitones(semitonesBetweenKeys(effectiveSourceKey, nextKeyValue));
  };

  const handleNudgeSemitones = (delta: number) => {
    setSemitones((prev) => {
      const next = prev + delta;
      // Keep shift within [-11, +11]
      if (next > 11) return next - 12;
      if (next < -11) return next + 12;
      return next;
    });
  };

  const handleUpdateToken = (updated: Token) => {
    setPages((prev) =>
      prev.map((page) =>
        page.index === activePageIndex
          ? {
              ...page,
              tokens: page.tokens.map((t) => (t.id === updated.id ? updated : t)),
            }
          : page
      )
    );
  };

  const handleToggleTokenEnabled = (tokenId: string) => {
    setPages((prev) =>
      prev.map((page) =>
        page.index === activePageIndex
          ? {
              ...page,
              tokens: page.tokens.map((t) =>
                t.id === tokenId ? { ...t, enabled: !t.enabled } : t
              ),
            }
          : page
      )
    );
  };

  const handleDeleteToken = (tokenId: string) => {
    setPages((prev) =>
      prev.map((page) =>
        page.index === activePageIndex
          ? { ...page, tokens: page.tokens.filter((t) => t.id !== tokenId) }
          : page
      )
    );
    if (selectedTokenId === tokenId) setSelectedTokenId(null);
  };

  const handleAddTokenAtBBox = (bbox: BBox) => {
    if (!activePage) return;
    const id = createTokenId('man');
    // Default manual boxes to regular-weight chord so they match auto-detected
    // chords (typing "1=F" or "F调" in the editor switches kind to "key" automatically).
    const newToken: Token = {
      id,
      pageIndex: activePage.index,
      text: effectiveSourceKey,
      kind: 'chord',
      bbox,
      confidence: 1,
      source: 'manual',
      enabled: true,
      fontBold: false,
    };
    setPages((prev) =>
      prev.map((page) =>
        page.index === activePageIndex
          ? { ...page, tokens: [...page.tokens, newToken] }
          : page
      )
    );
    setSelectedTokenId(id);
    setAutoFocusTokenId(id);
  };

  const handleExportJpg = async () => {
    if (!activePage) return;
    setExporting('jpg');
    setError(null);
    try {
      const base = sanitizeFilenameBase(filename);
      if (pages.length === 1) {
        await exportPageAsJpg(activePage, transposition, base, targetKeyOption.value);
      } else {
        await exportAllPagesAsJpg(pages, transposition, base, targetKeyOption.value);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export JPG.');
    } finally {
      setExporting(null);
    }
  };

  const handleExportPdf = async () => {
    if (pages.length === 0) return;
    setExporting('pdf');
    setError(null);
    try {
      const base = sanitizeFilenameBase(filename);
      await exportPagesAsPdf(pages, transposition, base, targetKeyOption.value);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export PDF.');
    } finally {
      setExporting(null);
    }
  };

  const totalKeys = allTokens.filter((t) => t.kind === 'key' && t.enabled).length;
  const totalChords = allTokens.filter((t) => t.kind === 'chord' && t.enabled).length;

  return (
    <div className={embedded ? 'w-full' : 'mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8'}>
      {busy && progress ? (
        <div className="mx-auto my-12 max-w-lg rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <Loader2 className="mx-auto mb-4 h-8 w-8 animate-spin text-blue-600" />
          <h3 className="text-base font-semibold text-slate-900">{progress.message}</h3>
          <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-blue-600 transition-all duration-200"
              style={{ width: `${Math.max(4, Math.round(progress.progress * 100))}%` }}
            />
          </div>
          <p className="mt-3 text-xs text-slate-500">
            All processing runs locally in your browser — nothing is uploaded to a server.
          </p>
        </div>
      ) : pages.length === 0 ? (
        <div className="py-8 sm:py-12">
          <UploadDropzone
            onFileSelected={(file) => void handleLoadFile(file)}
            onLoadSample={() => void handleLoadSample()}
            includeChineseKeys={includeChineseKeys}
            onToggleChineseKeys={setIncludeChineseKeys}
            confidence={ocrConfidence}
            onChangeConfidence={handleChangeConfidence}
            proxyUrl={proxyUrl}
            onChangeProxyUrl={handleChangeProxyUrl}
            disabled={busy}
            error={error}
          />
        </div>
      ) : (
        <div className="space-y-4">
          {/* Primary Transposition & Export Toolbar */}
          <div className="sticky top-3 z-20 rounded-2xl border border-slate-200 bg-white/95 p-3.5 shadow-sm backdrop-blur">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Source -> Target Key Controls */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-1.5 rounded-xl bg-amber-50 px-2.5 py-1.5 text-xs">
                  <span className="font-medium text-amber-800">From</span>
                  <select
                    value={effectiveSourceKey}
                    onChange={(e) => {
                      const nextFrom = e.target.value;
                      setSourceKeyOverride(nextFrom);
                      setSemitones(semitonesBetweenKeys(nextFrom, targetKeyOption.value));
                    }}
                    aria-label="Original key"
                    className="rounded-md border border-amber-200 bg-white px-1.5 py-0.5 font-mono font-semibold text-amber-900 focus:border-amber-500 focus:outline-none"
                  >
                    {MAJOR_KEY_OPTIONS.map((k) => (
                      <option key={k.value} value={k.value}>
                        1={formatKeyDisplay(k.value)}
                      </option>
                    ))}
                  </select>
                </div>

                <span className="text-slate-400">→</span>

                <div className="flex items-center gap-1.5 rounded-xl bg-blue-50 px-2.5 py-1.5 text-xs">
                  <span className="font-medium text-blue-800">To</span>
                  <button
                    type="button"
                    onClick={() => handleNudgeSemitones(-1)}
                    className="rounded-md border border-blue-200 bg-white p-1 text-blue-700 hover:bg-blue-100"
                    title="Transpose down 1 semitone"
                    aria-label="Down 1 semitone"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <select
                    value={targetKeyOption.value}
                    onChange={(e) => handleSelectTargetKey(e.target.value)}
                    aria-label="Target key"
                    className="rounded-md border border-blue-200 bg-white px-2 py-0.5 font-mono font-semibold text-blue-900 focus:border-blue-500 focus:outline-none"
                  >
                    {MAJOR_KEY_OPTIONS.map((k) => (
                      <option key={k.value} value={k.value}>
                        1={k.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => handleNudgeSemitones(1)}
                    className="rounded-md border border-blue-200 bg-white p-1 text-blue-700 hover:bg-blue-100"
                    title="Transpose up 1 semitone"
                    aria-label="Up 1 semitone"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>

                <span className="rounded-lg bg-slate-100 px-2 py-1 font-mono text-xs font-medium text-slate-600">
                  {semitones > 0 ? `+${semitones}` : semitones} st
                </span>

                {/* Sharp / Flat Preference */}
                <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-medium">
                  {(
                    [
                      { value: 'auto', label: 'Auto' },
                      { value: 'sharp', label: '♯' },
                      { value: 'flat', label: '♭' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setAccidentalStyle(opt.value)}
                      className={`rounded-md px-2 py-1 transition ${
                        accidentalStyle === opt.value
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-500 hover:text-slate-700'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Export Actions */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleExportJpg()}
                  disabled={exporting !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                >
                  {exporting === 'jpg' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  {pages.length > 1 ? 'Export JPGs' : 'Download JPG'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportPdf()}
                  disabled={exporting !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
                >
                  {exporting === 'pdf' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FileDown className="h-3.5 w-3.5" />
                  )}
                  Download PDF
                </button>
              </div>
            </div>

            {/* Secondary Tool Row */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="max-w-[200px] truncate font-medium text-slate-700" title={filename}>
                  {filename}
                </span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                  {activePage?.detectorLabel ??
                    (activePage?.method === 'pdf-text' ? 'PDF text mode' : 'OCR mode')}
                </span>
                <span className="text-slate-400">·</span>
                <span className="text-slate-500">
                  {totalKeys} key{totalKeys === 1 ? '' : 's'}, {totalChords} chord{totalChords === 1 ? '' : 's'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowHighlights((v) => !v)}
                  className={`rounded-lg border px-2.5 py-1 font-medium transition ${
                    showHighlights
                      ? 'border-slate-300 bg-slate-100 text-slate-800'
                      : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
                  }`}
                >
                  {showHighlights ? 'Hide boxes' : 'Show boxes'}
                </button>

                <button
                  type="button"
                  onClick={() => setShowOriginal((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-medium transition ${
                    showOriginal
                      ? 'border-amber-400 bg-amber-50 text-amber-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Eye className="h-3.5 w-3.5" />
                  {showOriginal ? 'Viewing Original' : 'Compare Original'}
                </button>

                {lastFile && (
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5">
                    <span className="text-[11px] font-medium text-slate-500">Conf.</span>
                    <input
                      type="range"
                      min={10}
                      max={95}
                      step={5}
                      value={ocrConfidence}
                      onChange={(e) => handleChangeConfidence(Number(e.target.value))}
                      aria-label="OCR confidence threshold"
                      className="h-1.5 w-20 cursor-pointer appearance-none rounded-lg bg-slate-200 accent-blue-600"
                    />
                    <span className="w-8 text-right font-mono text-[11px] font-semibold text-slate-700">
                      {ocrConfidence}%
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleLoadFile(lastFile, true, ocrConfidence)}
                      title="Re-scan using the new confidence level (saved in browser)"
                      className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 font-medium text-blue-700 hover:bg-blue-100"
                    >
                      <ScanSearch className="h-3.5 w-3.5" />
                      Rescan
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setSemitones(0)}
                  disabled={semitones === 0}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                  title="Reset key shift to 0"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  New file
                </button>
              </div>
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
              {error}
            </div>
          )}

          {/* Main Workspace Grid */}
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_310px]">
            <div className="space-y-3">
              {pages.length > 1 && (
                <div className="flex items-center justify-center gap-3 text-sm">
                  <button
                    type="button"
                    disabled={activePageIndex === 0}
                    onClick={() => {
                      setActivePageIndex((i) => Math.max(0, i - 1));
                      setSelectedTokenId(null);
                    }}
                    className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="font-medium text-slate-700">
                    Page {activePageIndex + 1} of {pages.length}
                  </span>
                  <button
                    type="button"
                    disabled={activePageIndex >= pages.length - 1}
                    onClick={() => {
                      setActivePageIndex((i) => Math.min(pages.length - 1, i + 1));
                      setSelectedTokenId(null);
                    }}
                    className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              {activePage && (
                <PageCanvas
                  page={activePage}
                  transposition={transposition}
                  showOriginal={showOriginal}
                  showHighlights={showHighlights}
                  selectedTokenId={selectedTokenId}
                  autoFocusTokenId={autoFocusTokenId}
                  onSelectToken={setSelectedTokenId}
                  onAddTokenAtBBox={handleAddTokenAtBBox}
                  onUpdateToken={handleUpdateToken}
                  onDeleteToken={handleDeleteToken}
                  onAutoFocusHandled={() => setAutoFocusTokenId(null)}
                />
              )}

              <p className="text-center text-xs text-slate-500">
                <strong>Double-click</strong> anywhere on the sheet to add a box. Click any box to edit free text, change font size, toggle <strong>B</strong> (bold), drag to move, drag handles to resize, or press <strong>Delete</strong>.
              </p>
            </div>

            {/* Right Sidebar: Detected Token Overview */}
            <aside className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Detected on page {activePageIndex + 1}
                  </h3>
                  <span className="text-xs text-slate-400">
                    {activePage?.tokens.filter((t) => t.enabled).length ?? 0} active
                  </span>
                </div>
                <div className="max-h-[58vh] overflow-y-auto pr-1">
                  <TokenListPanel
                    tokens={activePage?.tokens ?? []}
                    transposition={transposition}
                    selectedTokenId={selectedTokenId}
                    onSelect={setSelectedTokenId}
                    onToggleEnabled={handleToggleTokenEnabled}
                  />
                </div>
              </div>
            </aside>
          </div>
        </div>
      )}
    </div>
  );
}
