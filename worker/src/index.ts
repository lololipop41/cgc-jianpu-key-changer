/**
 * Cloudflare Worker proxy for Jianpu Key Changer.
 * Holds Google Cloud Vision & Gemini Flash API keys as Worker secrets so they
 * never ship in the static GitHub Pages frontend.
 *
 * Endpoints:
 *   GET  /health  -> { ok, hasVision, hasGemini }
 *   POST /detect  -> { vision?: { spans }, gemini?: { keys }, errors: string[] }
 */

export interface Env {
  CLOUD_VISION_API_KEY?: string;
  /** Optional raw JSON string of a Google Cloud Service Account key (used if CLOUD_VISION_API_KEY is unset). */
  CLOUD_VISION_SERVICE_ACCOUNT?: string;
  GEMINI_API_KEY?: string;
  ALLOWED_ORIGINS?: string;
  GEMINI_MODEL?: string;
}

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

let cachedAccessToken: { token: string; expiresAt: number } | null = null;

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlEncodeJson(obj: unknown): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const clean = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, '')
    .replace(/-----END [A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getServiceAccountAccessToken(rawJson: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedAccessToken && cachedAccessToken.expiresAt - 120 > now) {
    return cachedAccessToken.token;
  }

  const sa = JSON.parse(rawJson) as ServiceAccountKey;
  if (!sa.client_email || !sa.private_key) {
    throw new Error('Invalid service account JSON: missing client_email or private_key');
  }

  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const header = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const claim = base64UrlEncodeJson({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/cloud-vision',
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  });
  const unsigned = `${header}.${claim}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(unsigned)
  );
  const jwt = `${unsigned}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;

  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OAuth token exchange HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const tokenData = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!tokenData.access_token) {
    throw new Error('OAuth token exchange returned no access_token');
  }

  cachedAccessToken = {
    token: tokenData.access_token,
    expiresAt: now + (tokenData.expires_in ?? 3600),
  };
  return tokenData.access_token;
}

interface BBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface RawSpan {
  text: string;
  bbox: BBox;
  confidence: number;
  symbols?: Array<{ text: string; bbox: BBox }>;
}

interface GeminiKeyItem {
  text: string;
  /** Normalized 0..1000 coordinates relative to the header crop */
  box_2d: [number, number, number, number];
  isBold?: boolean;
}

interface DetectRequestBody {
  imageBase64?: string;
  imageMimeType?: string;
  headerBase64?: string;
  headerMimeType?: string;
  width?: number;
  height?: number;
  headerHeight?: number;
  includeChineseKeys?: boolean;
}

interface VisionVertex {
  x?: number;
  y?: number;
}

interface VisionSymbol {
  text?: string;
  confidence?: number;
  boundingBox?: { vertices?: VisionVertex[] };
}

interface VisionWord {
  symbols?: VisionSymbol[];
  confidence?: number;
  boundingBox?: { vertices?: VisionVertex[] };
}

function verticesToBBox(vertices: VisionVertex[] | undefined): BBox {
  if (!vertices || vertices.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const v of vertices) {
    const x = v.x ?? 0;
    const y = v.y ?? 0;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    x: Math.max(0, minX),
    y: Math.max(0, minY),
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function isOriginAllowed(origin: string | null, env: Env): boolean {
  if (!origin) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  const configured = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (configured.length === 0 || configured.includes('*')) return true;
  return configured.some((allowed) => origin === allowed);
}

function corsHeaders(origin: string | null, env: Env): Record<string, string> {
  const allowed = origin && isOriginAllowed(origin, env) ? origin : '*';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

async function runCloudVision(
  imageBase64: string,
  auth: { apiKey?: string; serviceAccountJson?: string },
  includeChineseKeys: boolean
): Promise<RawSpan[]> {
  const endpoint = auth.apiKey
    ? `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(auth.apiKey)}`
    : 'https://vision.googleapis.com/v1/images:annotate';

  const reqHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!auth.apiKey && auth.serviceAccountJson) {
    const accessToken = await getServiceAccountAccessToken(auth.serviceAccountJson);
    reqHeaders.Authorization = `Bearer ${accessToken}`;
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: reqHeaders,
    body: JSON.stringify({
      requests: [
        {
          image: { content: imageBase64 },
          features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
          imageContext: {
            languageHints: includeChineseKeys ? ['en', 'zh'] : ['en'],
          },
        },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Cloud Vision HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    responses?: Array<{
      error?: { message?: string };
      fullTextAnnotation?: {
        pages?: Array<{
          blocks?: Array<{
            paragraphs?: Array<{
              words?: VisionWord[];
            }>;
          }>;
        }>;
      };
    }>;
  };

  const first = data.responses?.[0];
  if (first?.error?.message) {
    throw new Error(`Cloud Vision error: ${first.error.message}`);
  }

  const spans: RawSpan[] = [];
  for (const page of first?.fullTextAnnotation?.pages ?? []) {
    for (const block of page.blocks ?? []) {
      for (const paragraph of block.paragraphs ?? []) {
        for (const word of paragraph.words ?? []) {
          const syms = word.symbols ?? [];
          if (syms.length === 0) continue;
          const text = syms.map((s) => s.text ?? '').join('').trim();
          if (!text) continue;
          spans.push({
            text,
            bbox: verticesToBBox(word.boundingBox?.vertices),
            confidence: Math.max(0, Math.min(1, word.confidence ?? 0.9)),
            symbols: syms.map((s) => ({
              text: s.text ?? '',
              bbox: verticesToBBox(s.boundingBox?.vertices),
            })),
          });
        }
      }
    }
  }

  return spans;
}

async function runGeminiHeaderKeys(
  headerBase64: string,
  mimeType: string,
  apiKey: string,
  model: string
): Promise<GeminiKeyItem[]> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const prompt = [
    'You are inspecting the header strip of a Jianpu (numbered musical notation / 简谱) sheet.',
    'Find ONLY musical key signature labels, such as:',
    '- Numeric key labels like "1=C", "1=Bb", "1=Eb", "1=F#", "6=A". IMPORTANT: if a flat (♭/b) or sharp (♯/#) floats ABOVE the letter (e.g. a small b above B after "1="), combine it into the inline label like "1=Bb" or "1=Eb".',
    '- Chinese title key labels like "（G原调）", "（F调）", "（Bb调）", "（B调）", including their surrounding parentheses.',
    '- Do NOT include tempo markings ("= 72"), time signatures ("4/4"), chords, lyrics, years ("2011"), or song titles without a key label.',
    'Return a JSON object matching {"keys":[{"text":"1=Bb","box_2d":[ymin,xmin,ymax,xmax],"isBold":false}]} where box_2d uses normalized coordinates from 0 to 1000 relative to THIS header image.',
    'Set isBold to true only if the key label is clearly bold (such as a bold Chinese title key).',
  ].join('\n');

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: mimeType,
                data: headerBase64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string }>;
      };
    }>;
  };

  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  if (!rawText) return [];

  const parsed = JSON.parse(rawText) as { keys?: GeminiKeyItem[] };
  if (!Array.isArray(parsed?.keys)) return [];

  return parsed.keys.filter(
    (k): k is GeminiKeyItem =>
      Boolean(k) &&
      typeof k.text === 'string' &&
      k.text.trim().length > 0 &&
      Array.isArray(k.box_2d) &&
      k.box_2d.length === 4 &&
      k.box_2d.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('Origin');
    const headers = corsHeaders(origin, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    if (!isOriginAllowed(origin, env)) {
      return Response.json({ error: 'Origin not allowed' }, { status: 403, headers });
    }

    const url = new URL(request.url);

    if (url.pathname === '/health' && request.method === 'GET') {
      return Response.json(
        {
          ok: true,
          hasVision: Boolean(env.CLOUD_VISION_API_KEY || env.CLOUD_VISION_SERVICE_ACCOUNT),
          visionAuth: env.CLOUD_VISION_API_KEY
            ? 'api-key'
            : env.CLOUD_VISION_SERVICE_ACCOUNT
            ? 'service-account'
            : 'none',
          hasGemini: Boolean(env.GEMINI_API_KEY),
          model: env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
        },
        { headers }
      );
    }

    if (url.pathname === '/detect' && request.method === 'POST') {
      let body: DetectRequestBody;
      try {
        body = (await request.json()) as DetectRequestBody;
      } catch {
        return Response.json({ error: 'Invalid JSON body' }, { status: 400, headers });
      }

      const errors: string[] = [];
      let visionSpans: RawSpan[] | undefined;
      let geminiKeys: GeminiKeyItem[] | undefined;

      const jobs: Array<Promise<void>> = [];

      if (body.imageBase64 && (env.CLOUD_VISION_API_KEY || env.CLOUD_VISION_SERVICE_ACCOUNT)) {
        jobs.push(
          runCloudVision(
            body.imageBase64,
            {
              apiKey: env.CLOUD_VISION_API_KEY,
              serviceAccountJson: env.CLOUD_VISION_SERVICE_ACCOUNT,
            },
            Boolean(body.includeChineseKeys)
          )
            .then((spans) => {
              visionSpans = spans;
            })
            .catch((err: unknown) => {
              errors.push(err instanceof Error ? err.message : 'Cloud Vision failed');
            })
        );
      }

      if (body.headerBase64 && env.GEMINI_API_KEY) {
        jobs.push(
          runGeminiHeaderKeys(
            body.headerBase64,
            body.headerMimeType || 'image/jpeg',
            env.GEMINI_API_KEY,
            env.GEMINI_MODEL || 'gemini-3.5-flash-lite'
          )
            .then((keys) => {
              geminiKeys = keys;
            })
            .catch((err: unknown) => {
              errors.push(err instanceof Error ? err.message : 'Gemini failed');
            })
        );
      }

      await Promise.all(jobs);

      return Response.json(
        {
          vision: visionSpans ? { spans: visionSpans } : undefined,
          gemini: geminiKeys ? { keys: geminiKeys } : undefined,
          errors,
        },
        { headers }
      );
    }

    return Response.json({ error: 'Not found' }, { status: 404, headers });
  },
};
