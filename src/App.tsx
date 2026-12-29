import { Music2 } from 'lucide-react';
import { ScoreKeyChanger } from './components/ScoreKeyChanger';

export default function App() {
  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3.5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600 text-white shadow-xs">
              <Music2 className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold leading-tight tracking-tight text-slate-900">
                Jianpu Key Changer
              </h1>
              <p className="text-xs text-slate-500">
                Transpose numbered notation & chords · Keep original layout
              </p>
            </div>
          </div>

          <span className="hidden rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 sm:inline-flex">
            Client-side · PDF / JPG / PNG
          </span>
        </div>
      </header>

      <main className="flex-1">
        <ScoreKeyChanger />
      </main>

      <footer className="border-t border-slate-200 bg-white py-4 text-center text-xs text-slate-400">
        Runs 100% in your browser with pdf.js, Tesseract.js &amp; pdf-lib · No files leave your device
      </footer>
    </div>
  );
}
