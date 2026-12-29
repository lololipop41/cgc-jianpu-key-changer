# Jianpu OCR Proxy (Cloudflare Worker)

Lightweight serverless proxy that keeps your **Google Cloud Vision** and **Gemini Flash** API keys hidden while your frontend stays free on GitHub Pages.

- **Cloud Vision** (`DOCUMENT_TEXT_DETECTION`): extracts chords, Chinese titles, and pixel-tight bounding boxes across the whole page.
- **Gemini Flash** (header crop only): catches musical layout nuances like floating `♭` above `B` (`1= bB` → `1=Bb`) and bold Chinese title keys (`（G原调）`, `（B调）`).
- **Tesseract.js fallback**: the frontend automatically falls back to browser OCR if the proxy URL is blank, offline, or rate-limited (`429`).

## Deploy in ~2 minutes

```bash
cd worker
npx wrangler login
# Option A: Service Account JSON (recommended if you downloaded a .json key)
npx wrangler secret put CLOUD_VISION_SERVICE_ACCOUNT < /path/to/service-account.json
# Option B: Plain Cloud Vision API key instead
# npx wrangler secret put CLOUD_VISION_API_KEY
npx wrangler secret put GEMINI_API_KEY
npx wrangler deploy
```

After deploying, Wrangler prints your Worker URL (e.g. `https://jianpu-ocr-proxy.<you>.workers.dev`).

## Connect to the app

1. **GitHub Actions (recommended for your live site):** add a repository variable or secret named `VITE_OCR_PROXY_URL` set to your Worker URL so GitHub Pages builds with it automatically.
2. **Manual testing in the browser:** open the app, expand **Cloud OCR Proxy (optional)** below the upload box, and paste your Worker URL (saved in `localStorage`).

## Health check

Visit `https://<your-worker>.workers.dev/health` to confirm which providers are active:

```json
{ "ok": true, "hasVision": true, "hasGemini": true, "model": "gemini-2.5-flash" }
```
