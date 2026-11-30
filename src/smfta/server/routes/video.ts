import { GoogleGenAI, GenerateVideosOperation } from '@google/genai';
import { Router, Request, Response } from '../runtime/express';
import { resolveGeminiApiKey } from '../keyResolver';
import { redactSecrets } from '../engine/security';

export const videoRouter = Router();

/**
 * Video generation (Veo) via the installed @google/genai SDK (2.32.0).
 *
 * VERIFIED against the shipped SDK types (node_modules/@google/genai/dist/genai.d.ts):
 * - `ai.models.generateVideos({ model, prompt, config })` exists; the SDK's own
 *   doc example uses model 'veo-2.0-generate-001'.
 * - Generation is async: it returns a GenerateVideosOperation; the result is
 *   polled with `ai.operations.getVideosOperation({ operation })`, which only
 *   needs `operation.name` (verified in the shipped index.mjs — the wrapper
 *   calls `operation._fromAPIResponse`, so a real GenerateVideosOperation
 *   instance must be reconstructed from the stored name).
 * - The finished video URI is `response.generatedVideos[0].video.uri`.
 *
 * NOT verified live (no Veo-enabled key was available here): whether the
 * configured Gemini key actually has Veo access, billing, or quota. Veo 2 on
 * the Gemini API is a paid-capability model family in Google's docs, so a
 * key without Veo access will fail with Google's real error — this route
 * surfaces that error instead of faking a video. Only the SDK-documented
 * model ID is accepted; no other Veo model ID is invented here.
 */
export const VEO_DOCUMENTED_MODEL = 'veo-2.0-generate-001';
export const VIDEO_MODELS = [VEO_DOCUMENTED_MODEL] as const;
export type VideoModelId = (typeof VIDEO_MODELS)[number];

export const VIDEO_ASPECT_RATIOS = ['16:9', '9:16'] as const;
export type VideoAspectRatio = (typeof VIDEO_ASPECT_RATIOS)[number];

export const VIDEO_MIN_DURATION_SECONDS = 5;
export const VIDEO_MAX_DURATION_SECONDS = 8;
export const VIDEO_MAX_PROMPT_CHARS = 1000;

export interface VideoGenerateInput {
  prompt: string;
  model: VideoModelId;
  aspectRatio: VideoAspectRatio;
  durationSeconds: number;
  resolution?: '720p' | '1080p';
}

export function validateVideoGenerateInput(
  body: unknown
): { ok: true; input: VideoGenerateInput } | { ok: false; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
  if (!prompt) return { ok: false, error: 'Prompt is required.' };
  if (prompt.length > VIDEO_MAX_PROMPT_CHARS) {
    return {
      ok: false,
      error: `Prompt must be at most ${VIDEO_MAX_PROMPT_CHARS} characters.`,
    };
  }
  const model = typeof b.model === 'string' ? b.model.trim() : VEO_DOCUMENTED_MODEL;
  if (model !== VEO_DOCUMENTED_MODEL) {
    return {
      ok: false,
      error: `Unsupported video model "${model}". Only the SDK-documented model is supported: ${VEO_DOCUMENTED_MODEL}.`,
    };
  }
  const aspectRatio =
    typeof b.aspectRatio === 'string' && b.aspectRatio.trim()
      ? b.aspectRatio.trim()
      : '16:9';
  if (!(VIDEO_ASPECT_RATIOS as readonly string[]).includes(aspectRatio)) {
    return {
      ok: false,
      error: 'aspectRatio must be "16:9" or "9:16".',
    };
  }
  const durationRaw = b.durationSeconds;
  const durationSeconds =
    typeof durationRaw === 'number' && Number.isFinite(durationRaw)
      ? Math.round(durationRaw)
      : 8;
  if (
    durationSeconds < VIDEO_MIN_DURATION_SECONDS ||
    durationSeconds > VIDEO_MAX_DURATION_SECONDS
  ) {
    return {
      ok: false,
      error: `durationSeconds must be between ${VIDEO_MIN_DURATION_SECONDS} and ${VIDEO_MAX_DURATION_SECONDS}.`,
    };
  }
  const resolutionRaw =
    typeof b.resolution === 'string' ? b.resolution.trim() : '';
  if (resolutionRaw && resolutionRaw !== '720p' && resolutionRaw !== '1080p') {
    return { ok: false, error: 'resolution must be "720p" or "1080p".' };
  }
  return {
    ok: true,
    input: {
      prompt,
      model: VEO_DOCUMENTED_MODEL,
      aspectRatio: aspectRatio as VideoAspectRatio,
      durationSeconds,
      ...(resolutionRaw ? { resolution: resolutionRaw as '720p' | '1080p' } : {}),
    },
  };
}

/** Operation names look like `models/veo-2.0-generate-001/operations/<id>`. */
export const VIDEO_OPERATION_NAME_RE =
  /^models\/[a-z0-9][a-z0-9.\-]*\/operations\/[A-Za-z0-9_\-]+$/;

export function validateVideoOperationName(
  raw: unknown
): { ok: true; name: string } | { ok: false; error: string } {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name) return { ok: false, error: 'operation is required.' };
  if (!VIDEO_OPERATION_NAME_RE.test(name)) {
    return { ok: false, error: 'operation must be a Veo operation resource name.' };
  }
  return { ok: true, name };
}

/** Only Google's own video-file host may be proxied — never an arbitrary URL. */
export const VIDEO_DOWNLOAD_HOST_PREFIX =
  'https://generativelanguage.googleapis.com/';

export function validateVideoDownloadUri(
  raw: unknown
): { ok: true; uri: string } | { ok: false; error: string } {
  const uri = typeof raw === 'string' ? raw.trim() : '';
  if (!uri) return { ok: false, error: 'uri is required.' };
  if (!uri.startsWith(VIDEO_DOWNLOAD_HOST_PREFIX)) {
    return {
      ok: false,
      error: 'uri must be a generativelanguage.googleapis.com video file URL.',
    };
  }
  return { ok: true, uri };
}

function missingKeyResponse(res: Response, resolved: ReturnType<typeof resolveGeminiApiKey>) {
  return res.status(resolved.errorCode === 'KEY_DECRYPT_FAILED' ? 401 : 503).json({
    ok: false,
    code: resolved.errorCode || 'INTEGRATION_REQUIRED',
    integrationRequired: true,
    error:
      resolved.errorBn ||
      'Video generation needs a Gemini API key with Veo access. Set GEMINI_API_KEY on the server (or send X-Gemini-Key) and retry.',
  });
}

function sdkErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Video generation failed';
  return redactSecrets(raw).slice(0, 500);
}

/**
 * POST /api/video/generate — starts an async Veo generation.
 * Returns the operation name immediately; poll GET /api/video/status.
 * Never returns a fake video URL: without a key or Veo access it errors.
 */
videoRouter.post('/api/video/generate', async (req: Request, res: Response) => {
  const validated = validateVideoGenerateInput(req.body);
  if (!validated.ok) {
    return res.status(400).json({ ok: false, error: validated.error });
  }
  const { prompt, model, aspectRatio, durationSeconds, resolution } = validated.input;

  const resolved = resolveGeminiApiKey(req);
  const apiKey = resolved.apiKey;
  if (!apiKey) return missingKeyResponse(res, resolved);

  try {
    const ai = new GoogleGenAI({ apiKey });
    const operation = await ai.models.generateVideos({
      model,
      prompt,
      config: {
        aspectRatio,
        durationSeconds,
        numberOfVideos: 1,
        ...(resolution ? { resolution } : {}),
      },
    });
    if (!operation?.name) {
      return res.status(502).json({
        ok: false,
        code: 'VIDEO_NO_OPERATION',
        error: 'Google returned no operation for the video request. Please retry.',
      });
    }
    return res.json({
      ok: true,
      model,
      prompt,
      aspectRatio,
      durationSeconds,
      operation: { name: operation.name, done: Boolean(operation.done) },
      // Honest status: the video does not exist yet. Poll /api/video/status.
      statusUrl: `/api/video/status?operation=${encodeURIComponent(operation.name)}`,
      note: 'Video generation is asynchronous. Poll the status URL until done — no progress percentage is reported because Google does not expose one.',
    });
  } catch (err: unknown) {
    return res.status(502).json({
      ok: false,
      code: 'VIDEO_GENERATION_FAILED',
      error: sdkErrorMessage(err),
      hint: 'If Google reports billing, quota, or model-access errors, the Gemini API key needs Veo access on a billing-enabled project.',
    });
  }
});

/**
 * GET /api/video/status?operation=<name> — polls the Veo operation.
 * When done, returns the real Google video URI plus a same-origin download
 * URL that proxies the file with the server key (the raw URI requires the
 * Gemini API key to fetch).
 */
videoRouter.get('/api/video/status', async (req: Request, res: Response) => {
  const validated = validateVideoOperationName(req.query.operation);
  if (!validated.ok) {
    return res.status(400).json({ ok: false, error: validated.error });
  }
  const resolved = resolveGeminiApiKey(req);
  const apiKey = resolved.apiKey;
  if (!apiKey) return missingKeyResponse(res, resolved);

  try {
    const ai = new GoogleGenAI({ apiKey });
    const operation = new GenerateVideosOperation();
    operation.name = validated.name;
    const updated = await ai.operations.getVideosOperation({ operation });
    const done = Boolean(updated.done);
    const videoUri = updated.response?.generatedVideos?.[0]?.video?.uri || '';
    const opError = updated.error
      ? redactSecrets(JSON.stringify(updated.error)).slice(0, 500)
      : '';
    return res.json({
      ok: true,
      operation: { name: validated.name, done },
      done,
      ...(opError ? { error: opError } : {}),
      ...(videoUri
        ? {
            videoUri,
            downloadUrl: `/api/video/download?uri=${encodeURIComponent(videoUri)}`,
          }
        : {}),
      ...(done && !videoUri && !opError
        ? { error: 'Operation finished but Google returned no video.' }
        : {}),
    });
  } catch (err: unknown) {
    return res.status(502).json({
      ok: false,
      code: 'VIDEO_STATUS_FAILED',
      error: sdkErrorMessage(err),
    });
  }
});

/**
 * GET /api/video/download?uri=<google video uri> — streams the finished
 * video through the server so the browser never needs the API key.
 * The URI must be a generativelanguage.googleapis.com file URL (SSRF guard).
 */
videoRouter.get('/api/video/download', async (req: Request, res: Response) => {
  const validated = validateVideoDownloadUri(req.query.uri);
  if (!validated.ok) {
    return res.status(400).json({ ok: false, error: validated.error });
  }
  const resolved = resolveGeminiApiKey(req);
  const apiKey = resolved.apiKey;
  if (!apiKey) return missingKeyResponse(res, resolved);

  try {
    const upstream = await fetch(validated.uri, {
      headers: { 'x-goog-api-key': apiKey },
    });
    if (!upstream.ok) {
      return res.status(upstream.status === 404 ? 404 : 502).json({
        ok: false,
        code: 'VIDEO_DOWNLOAD_FAILED',
        error: `Google video download failed (HTTP ${upstream.status}).`,
      });
    }
    const contentType = upstream.headers.get('content-type') || 'video/mp4';
    res.setHeader('Content-Type', contentType);
    const length = upstream.headers.get('content-length');
    if (length) res.setHeader('Content-Length', length);
    res.setHeader('Content-Disposition', 'inline; filename="smfta-video.mp4"');
    if (!upstream.body) {
      return res.status(502).json({ ok: false, error: 'Empty video response from Google.' });
    }
    const reader = upstream.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) res.write(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return res.end();
  } catch (err: unknown) {
    if (!res.headersSent) {
      return res.status(502).json({
        ok: false,
        code: 'VIDEO_DOWNLOAD_FAILED',
        error: sdkErrorMessage(err),
      });
    }
    return res.end();
  }
});
