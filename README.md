# Jianpu Key Changer

Client-side web app to upload **numbered musical notation (Jianpu / 简谱)** sheets (**PDF, JPG, PNG**), detect key signatures (`1=C`, `1=E♭`, `6=A`, `Key: Bb`) and chord symbols (`G/B`, `F#m7`, `Dm7b5`, etc.), transpose keys immediately with live preview, and download as **JPG** or **PDF** without changing the original layout.

Everything runs **100% in the browser** — no backend server, no database, and no files leave your device.

## Features

- **Digital PDFs (`pdfjs-dist`):** Direct text & coordinate extraction (fast and exact).
- **JPG / PNG & scanned PDFs (`Tesseract.js`):** Lazy-loaded browser OCR with contrast/upscale preprocessing, plus automatic fallback when a PDF has no selectable text.
- **Smart patching (`Canvas`):** Samples surrounding paper background color and ink color to replace only keys and chords seamlessly at full original resolution.
- **Manual review overlay:** Click any detected box to fix misread text, change `Key`/`Chord` type, nudge position/size, disable false positives, or click **Add box** to add missed items.
- **Export:** Download full-resolution **JPG** (per page) or multi-page **PDF** (`pdf-lib`) preserving original page dimensions.
- **Modular architecture:** Pure TypeScript engine in `src/core/` with zero React dependencies, easy to embed or integrate into another system.

## Local Development

```bash
npm install
npm run dev
```

Useful scripts:

```bash
npm run typecheck   # TypeScript check
npm test            # Vitest unit tests (music theory & span grouping)
npm run build       # Production build into dist/
npm run preview     # Preview built site locally
```

## Architecture (for easy maintenance & merging)

```text
src/
├── core/                  # Pure TS engine (no React dependency)
│   ├── music/             # Key parsing, chord regex, semitone math, enharmonics
│   ├── detect/            # pdfText.ts, imageOcr.ts (swappable PageDetector), lineGrouper.ts
│   ├── render/            # Color sampling, canvas patching, JPG & PDF export
│   └── __tests__/         # Unit tests
├── components/
│   ├── ScoreKeyChanger.tsx  # Self-contained embeddable component
│   ├── PageCanvas.tsx
│   ├── TokenEditorPopover.tsx
│   ├── TokenListPanel.tsx
│   └── UploadDropzone.tsx
└── App.tsx                # Thin standalone wrapper
```

### Embedding in another system
- **React / Next.js:** Import `<ScoreKeyChanger embedded />` from `src/components/ScoreKeyChanger`.
- **Headless / custom UI:** Import `loadScoreFile`, `transposeToken`, `renderPatchedPage`, and `exportPagesAsPdf` from `src/core`.
- **Higher-accuracy OCR later:** Implement `PageDetector` (`src/core/detect/types.ts`) using Google Cloud Vision or AWS Textract behind a serverless endpoint and pass it via `loadScoreFile(file, { ocrDetector })`.

## GitHub Workflow & Free Hosting (GitHub Pages)

1. Push this repo to GitHub on `main`.
2. Keep copyrighted real sheet music inside `samples-private/` (already in `.gitignore`).
3. On GitHub, go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
4. Every push to `main` automatically runs `typecheck`, `test`, `build` (setting `VITE_BASE_PATH="/<repo-name>/"`), and deploys to GitHub Pages.
5. Develop changes on short-lived branches (`feat/...`, `fix/...`) and merge via Pull Request so `main` always stays deployable.

> **Note:** On GitHub Free, GitHub Pages requires a public repo. If you want a private repo with free hosting, connect your repo to **Vercel** or **Cloudflare Pages** (use build command `npm run build`, output directory `dist`).
