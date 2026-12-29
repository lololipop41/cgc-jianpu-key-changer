import { ChevronDown, Cloud, FileMusic, FileText, Image as ImageIcon, SlidersHorizontal, Sparkles, Upload } from 'lucide-react';
import { useRef, useState } from 'react';

interface UploadDropzoneProps {
  onFileSelected: (file: File) => void;
  onLoadSample: () => void;
  includeChineseKeys: boolean;
  onToggleChineseKeys: (next: boolean) => void;
  confidence: number;
  onChangeConfidence: (next: number) => void;
  proxyUrl: string;
  onChangeProxyUrl: (next: string) => void;
  disabled?: boolean;
  error?: string | null;
}

export function UploadDropzone({
  onFileSelected,
  onLoadSample,
  includeChineseKeys,
  onToggleChineseKeys,
  confidence,
  onChangeConfidence,
  proxyUrl,
  onChangeProxyUrl,
  disabled,
  error,
}: UploadDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [showProxySettings, setShowProxySettings] = useState(false);

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file && !disabled) {
      onFileSelected(file);
    }
  };

  return (
    <div className="mx-auto w-full max-w-2xl">
      <div
        role="button"
        tabIndex={0}
        onClick={() => !disabled && inputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
        className={`group relative cursor-pointer rounded-2xl border-2 border-dashed p-10 text-center transition-all sm:p-14 ${
          dragging
            ? 'border-blue-500 bg-blue-50/70 shadow-sm'
            : 'border-slate-300 bg-white hover:border-blue-400 hover:bg-slate-50/60'
        } ${disabled ? 'pointer-events-none opacity-60' : ''}`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-blue-600 transition-transform group-hover:scale-105">
          <Upload className="h-7 w-7" />
        </div>

        <h2 className="text-xl font-semibold tracking-tight text-slate-900">
          Upload your numbered musical notation
        </h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
          Drop a PDF, JPG, or PNG score here — key signatures (<code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-xs">1=C</code>, <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-xs">1=E♭</code>) and chord symbols are detected automatically while keeping your original layout intact.
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3 text-xs font-medium text-slate-500">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1">
            <FileText className="h-3.5 w-3.5 text-slate-600" />
            Digital PDF (instant & exact)
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1">
            <ImageIcon className="h-3.5 w-3.5 text-slate-600" />
            JPG / PNG (browser OCR)
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-emerald-700">
            <FileMusic className="h-3.5 w-3.5" />
            100% private in browser
          </span>
        </div>

        {error && (
          <div className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
            {error}
          </div>
        )}
      </div>

      <div className="mt-4 rounded-xl border border-slate-200 bg-white px-4 py-3 text-left">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
            <SlidersHorizontal className="h-3.5 w-3.5 text-blue-600" />
            <span>Detection confidence</span>
          </div>
          <span className="rounded-md bg-blue-50 px-2 py-0.5 font-mono text-xs font-semibold text-blue-700">
            {confidence}%
          </span>
        </div>
        <input
          type="range"
          min={10}
          max={95}
          step={5}
          value={confidence}
          onChange={(e) => onChangeConfidence(Number(e.target.value))}
          disabled={disabled}
          aria-label="OCR detection confidence threshold"
          className="mt-2 h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-slate-200 accent-blue-600 disabled:opacity-50"
        />
        <p className="mt-1 text-[11px] text-slate-500">
          Lower catches tricky/symbol-adjacent chords (like <span className="font-mono">G</span> next to <span className="font-mono">𝄋</span> or <span className="font-mono">A/C#</span>); higher reduces false positives. Saved automatically.
        </p>
      </div>

      <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-3 text-left transition hover:border-slate-300">
        <input
          type="checkbox"
          checked={includeChineseKeys}
          onChange={(e) => onToggleChineseKeys(e.target.checked)}
          disabled={disabled}
          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
        />
        <div className="text-xs">
          <span className="font-semibold text-slate-800">
            Auto-detect Chinese title keys (<span className="font-mono">F调</span> / <span className="font-mono">G原调</span>)
          </span>
          <p className="mt-0.5 text-slate-500">
            Optional <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">chi_sim</code> OCR pass on the header strip for JPG/PNG uploads. Downloads the Chinese pack (~10 MB) once and caches it in your browser.
          </p>
        </div>
      </label>

      <div className="mt-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-left">
        <button
          type="button"
          onClick={() => setShowProxySettings((v) => !v)}
          className="flex w-full items-center justify-between text-xs font-semibold text-slate-700 hover:text-slate-900"
        >
          <span className="inline-flex items-center gap-1.5">
            <Cloud className={`h-3.5 w-3.5 ${proxyUrl.trim() ? 'text-blue-600' : 'text-slate-400'}`} />
            Cloud OCR Proxy (optional)
            {proxyUrl.trim() && (
              <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700">
                Vision + Gemini enabled
              </span>
            )}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 text-slate-400 transition-transform ${showProxySettings ? 'rotate-180' : ''}`}
          />
        </button>

        {showProxySettings && (
          <div className="mt-2.5 space-y-1.5">
            <input
              type="url"
              value={proxyUrl}
              onChange={(e) => onChangeProxyUrl(e.target.value)}
              disabled={disabled}
              placeholder="https://jianpu-ocr-proxy.<you>.workers.dev"
              aria-label="Cloudflare Worker OCR proxy URL"
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:opacity-50"
            />
            <p className="text-[11px] text-slate-500">
              Uses <strong>Cloud Vision</strong> for chords/titles + <strong>Gemini Flash</strong> for floating <span className="font-mono">♭</span> key signatures. Leave blank or if offline to fall back automatically to browser Tesseract.
            </p>
          </div>
        )}
      </div>

      <div className="mt-3 flex flex-col items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3.5 sm:flex-row">
        <div className="text-sm text-slate-600">
          No sheet handy? Test detection, chords, modulation, and export instantly.
        </div>
        <button
          type="button"
          onClick={onLoadSample}
          disabled={disabled}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
        >
          <Sparkles className="h-4 w-4 text-amber-300" />
          Try Sample Score
        </button>
      </div>
    </div>
  );
}
