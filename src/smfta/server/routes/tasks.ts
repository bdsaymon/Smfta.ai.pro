/**
 * Scheduled-task execution endpoint.
 *
 * The server is stateless per instance (see repo AGENTS.md): it cannot own
 * task definitions. Tasks are stored in the browser (see
 * src/utils/scheduledTasks.ts) and the client runner calls this endpoint
 * with one task at a time when the app is open.
 *
 * - GET  /api/tasks/run  — wake-up ping (what a Vercel cron hits). It
 *   honestly reports `ran: 0`: a cron ping alone cannot execute a task,
 *   because the task definitions live in the browser.
 * - POST /api/tasks/run  — runs one supplied task's prompt through the
 *   existing non-streaming engine call and returns the reply. The client
 *   stores the result on the task and in the "Scheduled Tasks" chat.
 */
import { performance } from 'node:perf_hooks';
import { Router, Request, Response } from '../runtime/express';
import {
  PROVIDER_ENDPOINTS,
  resolveEffectiveProvider,
} from '../providers';
import {
  buildAdHocProviderConfig,
  callXrahatKeylessJson,
  parseCustomHeadersSafe,
  sanitizeErrorMsg,
} from '../aiClient';
import {
  decryptKeyPayloadIfSupported,
  extractApiKeyList,
} from '../keyResolver';
import { parseCustomParamsSafe } from '../engine/adapters';
import { validateCustomHeaders, verifyConnectionTargetSafe } from '../engine/config';
import { getSharedHardenedEngine } from '../engine/router';
import { redactSecrets } from '../engine/security';

export const tasksRouter = Router();

const MAX_PROMPT_CHARS = 4000;
const MAX_OUTPUT_TOKENS = 4096;
const RUN_DEADLINE_MS = 60_000;

/**
 * Runs a single scheduled prompt through the non-streaming engine.
 * Pure enough to unit-test through the route: no task storage here.
 */
tasksRouter.get('/tasks/run', (_req: Request, res: Response) => {
  return res.json({
    ok: true,
    ran: 0,
    note: 'Wake-up ping only. Scheduled tasks are stored in the browser and run while the app is open; this endpoint cannot execute a task without one supplied in a POST body.',
  });
});

tasksRouter.post('/tasks/run', async (req: Request, res: Response) => {
  const startPerf = performance.now();
  const latencyMs = () => Math.max(1, Math.round(performance.now() - startPerf));
  const body = (req.body || {}) as Record<string, unknown>;

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt) {
    return res.status(400).json({
      ok: false,
      error: 'PROMPT_REQUIRED',
      latencyMs: latencyMs(),
      message: 'A task prompt is required.',
    });
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    return res.status(400).json({
      ok: false,
      error: 'PROMPT_TOO_LONG',
      latencyMs: latencyMs(),
      message: `Prompt must be ${MAX_PROMPT_CHARS} characters or fewer.`,
    });
  }

  const provider = String(body.provider || 'xrahat');
  const externalKeys = String(body.externalKeys || '');
  const externalModel = String(body.externalModel || body.model || '').trim();
  const externalBaseUrl = String(body.externalBaseUrl || '').trim();
  const maxOutputTokens = Math.min(
    MAX_OUTPUT_TOKENS,
    Math.max(
      16,
      typeof body.maxOutputTokens === 'number' && Number.isFinite(body.maxOutputTokens)
        ? Math.round(body.maxOutputTokens)
        : 1024
    )
  );

  const parsedCustomParams = parseCustomParamsSafe(
    typeof body.customParams === 'string' ||
      (typeof body.customParams === 'object' && body.customParams !== null)
      ? (body.customParams as string | Record<string, unknown>)
      : undefined
  );
  const parsedCustomHeaders = validateCustomHeaders(
    parseCustomHeadersSafe(
      typeof body.customHeaders === 'string' ? body.customHeaders : ''
    ),
    undefined,
    { allowAnySafe: true }
  ).sanitized;

  const rawKeyTokens = extractApiKeyList(externalKeys);
  const keys: string[] = [];
  for (const tok of rawKeyTokens) {
    const dec = decryptKeyPayloadIfSupported(tok);
    if (dec.sealedDetected && !dec.ok) {
      return res.json({
        ok: false,
        error: 'KEY_DECRYPT_FAILED',
        latencyMs: latencyMs(),
        message: 'The stored API key could not be read. Please re-enter the key.',
      });
    }
    if (dec.ok && dec.key) keys.push(dec.key);
  }

  const effectiveProvider = resolveEffectiveProvider(
    provider,
    keys,
    externalBaseUrl
  );

  // SSRF verification on a custom base URL before any request.
  const rawBaseUrl = externalBaseUrl;
  const normalizedBaseUrlForSsrf =
    rawBaseUrl && !/^https?:\/\//i.test(rawBaseUrl)
      ? `https://${rawBaseUrl}`
      : rawBaseUrl;
  if (normalizedBaseUrlForSsrf) {
    const isLocal =
      effectiveProvider === 'ollama' || effectiveProvider === 'lmstudio';
    const ssrf = await verifyConnectionTargetSafe(normalizedBaseUrlForSsrf, {
      isCustomProvider:
        effectiveProvider === 'custom' ||
        (!PROVIDER_ENDPOINTS[effectiveProvider] && !isLocal),
      allowInsecureLocalhost:
        isLocal || process.env.ALLOW_INSECURE_LOCALHOST === 'true',
    });
    if (!ssrf.safe) {
      return res.json({
        ok: false,
        error: 'UNSAFE_BASE_URL',
        latencyMs: latencyMs(),
        message: `Unsafe Base URL: ${redactSecrets(ssrf.reason || 'Blocked unsafe URL')}`,
      });
    }
  }

  const built = buildAdHocProviderConfig({
    provider: effectiveProvider,
    externalKeys: keys,
    externalModel: externalModel || undefined,
    externalBaseUrl,
    customHeaders: parsedCustomHeaders,
    maxOutputTokens,
    respectCustomBaseUrl: true,
  });

  const engine = getSharedHardenedEngine();
  engine.resetEphemeralKeyPool();
  const result = await engine.generate({
    userId: String(req.userId || 'scheduled_task'),
    messages: [{ role: 'user', content: prompt }],
    preferredProviderId: effectiveProvider,
    preferredModelId: externalModel || undefined,
    maxOutputTokens,
    temperature: 0.7,
    customParams: parsedCustomParams,
    adHocProviders: built.adHocProviders,
    skipServerRegistry: true,
    overallDeadlineMs: RUN_DEADLINE_MS,
    perAttemptTimeoutMs: RUN_DEADLINE_MS,
  });

  if (result.ok && result.text.trim()) {
    return res.json({
      ok: true,
      text: result.text,
      providerUsed: result.providerUsed || result.providerId || effectiveProvider,
      modelUsed: result.modelUsed || result.modelId || externalModel || 'default',
      taskId: typeof body.taskId === 'string' ? body.taskId : undefined,
      ranAt: new Date().toISOString(),
      latencyMs: latencyMs(),
    });
  }

  // Keyless fallback (xrahat / Pollinations) when the task runs on a
  // built-in provider with no user keys. The engine has no xrahat entry in
  // its registry, so without this the keyless path was a zero-attempt
  // failure here even though xrahat answers fine in chat.
  if (built.allowKeylessFallback) {
    const xrahatReply = await callXrahatKeylessJson({
      systemInstruction:
        'You are SMFTA Pro, an elite bilingual (Bengali & English) AI engine.',
      history: [{ role: 'user', content: prompt }],
    });
    if (xrahatReply.trim()) {
      return res.json({
        ok: true,
        text: xrahatReply,
        providerUsed: 'xrahat',
        modelUsed: 'SMFTA cloud fallback',
        taskId: typeof body.taskId === 'string' ? body.taskId : undefined,
        ranAt: new Date().toISOString(),
        latencyMs: latencyMs(),
      });
    }
  }

  const lastAttempt =
    result.attempts && result.attempts.length > 0
      ? result.attempts[result.attempts.length - 1]
      : null;
  const errorCode = lastAttempt?.class || 'SERVER_ERROR';
  const upstreamError = sanitizeErrorMsg(lastAttempt?.error_message || '', keys);
  return res.json({
    ok: false,
    error: errorCode,
    latencyMs: latencyMs(),
    message: `Scheduled task failed (${errorCode})${upstreamError ? `: ${redactSecrets(upstreamError).slice(0, 300)}` : ''}`,
  });
});
