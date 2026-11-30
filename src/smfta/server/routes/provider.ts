import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { Router, Request, Response } from '../runtime/express';
import {
  normalizeEndpointUrl,
  PROVIDER_ENDPOINTS,
  CODECRAFT_FALLBACK_MODELS,
  isKeylessProvider,
  resolveEffectiveProvider,
  detectProviderFromKey,
  inferModelForCustomBaseUrl,
} from '../providers';
import {
  buildAdHocProviderConfig,
  callXrahatKeylessJson,
  normalizeGeminiModelName,
  parseCustomHeadersSafe,
  sanitizeErrorMsg,
} from '../aiClient';
import {
  decryptKeyPayloadIfSupported,
  extractApiKeyList,
  resolveGeminiApiKey,
} from '../keyResolver';
import {
  executeJsonProviderChat,
  parseJsonProviderSpec,
} from '../jsonProviderGateway';
import {
  validateCustomHeaders,
  verifyConnectionTargetSafe,
} from '../engine/config';
import { parseCustomParamsSafe } from '../engine/adapters';
import {
  getSharedHardenedEngine,
  formatActionableProviderError,
} from '../engine/router';
import { redactSecrets } from '../engine/security';

export const providerRouter = Router();

interface CachedModelsEntry {
  models: string[];
  expiresAt: number;
}

const MODEL_CACHE_TTL_MS = 5 * 60 * 1_000; // 5 minutes (Phase 3.4)
const MODEL_CACHE_MAX_ENTRIES = 500;
const modelDiscoveryCache = new Map<string, CachedModelsEntry>();

export function clearModelDiscoveryCache(): void {
  modelDiscoveryCache.clear();
}

function getModelCacheKey(
  provider: string,
  baseUrl: string,
  apiKey: string
): string {
  const keyHash = apiKey
    ? crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 16)
    : 'nokey';
  return `${provider}::${baseUrl}::${keyHash}`;
}

function getCachedModels(cacheKey: string, now = Date.now()): string[] | null {
  const entry = modelDiscoveryCache.get(cacheKey);
  if (!entry) return null;
  if (now >= entry.expiresAt) {
    modelDiscoveryCache.delete(cacheKey);
    return null;
  }
  return entry.models;
}

function setCachedModels(
  cacheKey: string,
  models: string[],
  now = Date.now()
): void {
  if (
    !modelDiscoveryCache.has(cacheKey) &&
    modelDiscoveryCache.size >= MODEL_CACHE_MAX_ENTRIES
  ) {
    const oldestKey = modelDiscoveryCache.keys().next().value;
    if (oldestKey !== undefined) {
      modelDiscoveryCache.delete(oldestKey);
    }
  }
  modelDiscoveryCache.set(cacheKey, {
    models,
    expiresAt: now + MODEL_CACHE_TTL_MS,
  });
}

/**
 * Gemini key that powers the built-in SMFTA tiers (smfta_cloud): the key
 * the user saved on the profile wins, otherwise the server env key
 * (GEMINI_API_KEY chain via resolveGeminiApiKey). '' when neither exists —
 * the caller then falls back to the keyless-engine check instead of
 * reporting a Gemini result it never exercised.
 */
export function pickBuiltinGeminiKey(
  profileKeys: string[],
  serverGeminiKey: string
): string {
  const fromProfile = (profileKeys || []).find(
    (k) => k.startsWith('AIza') || k.startsWith('AQ.')
  );
  return (fromProfile || serverGeminiKey || '').trim();
}

function getCuratedFallbackModels(provider: string): string[] {
  if (provider === 'xrahat' || provider === 'smfta_cloud') {
    return [
      'deepseek-r1',
      'gpt-4o',
      'claude-3.5-sonnet',
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite',
      'qwen-2.5-coder',
      'llama-3.3-70b',
    ];
  }
  const preset = PROVIDER_ENDPOINTS[provider];
  if (preset) {
    return Array.from(
      new Set([preset.defaultModel, ...(preset.fallbackModels || [])].filter(Boolean))
    );
  }
  return [
    'gpt-4o-mini',
    'gpt-4o',
    'gemini-3.8-flash',
    'gemini-3.5-flash-lite',
    'deepseek-chat',
    'openai/gpt-oss-120b',
  ];
}

// ============================================================================
// 1. LIVE MODEL DISCOVERY ENDPOINT (Phase 3.4)
// ============================================================================
providerRouter.post('/provider-models', async (req: Request, res: Response) => {
  const {
    provider = 'unorouter',
    externalKeys = '',
    externalBaseUrl = '',
    customHeaders = '',
    customParams = '',
    forceRefresh = false,
  } = req.body || {};

  const parsedCustomHeaders = validateCustomHeaders(
    parseCustomHeadersSafe(customHeaders),
    undefined,
    { allowAnySafe: true }
  ).sanitized;

  const keys = extractApiKeyList(externalKeys)
    .map((tok) => {
      const dec = decryptKeyPayloadIfSupported(tok);
      return dec.ok ? dec.key : '';
    })
    .filter(Boolean);
  const firstKey = keys[0] || '';

  const jsonSpecProbe = parseJsonProviderSpec({
    customParams,
    customHeaders,
    fallbackBaseUrl: String(externalBaseUrl || '').trim(),
  });
  const effectiveBaseUrlForModels =
    String(externalBaseUrl || '').trim() ||
    (jsonSpecProbe.isJsonGateway && jsonSpecProbe.spec
      ? jsonSpecProbe.spec.endpoint
      : '');

  const effectiveProvider = resolveEffectiveProvider(
    provider,
    keys,
    effectiveBaseUrlForModels
  );

  if (
    effectiveProvider === 'xrahat' ||
    effectiveProvider === 'smfta_cloud'
  ) {
    return res.json({
      ok: true,
      models: getCuratedFallbackModels(effectiveProvider),
      source: 'curated',
    });
  }

  const isLocal =
    effectiveProvider === 'ollama' || effectiveProvider === 'lmstudio';
  const allowInsecureLocalhost =
    isLocal || process.env.ALLOW_INSECURE_LOCALHOST === 'true';

  const rawExternalBase = effectiveBaseUrlForModels;
  if (rawExternalBase) {
    const normalizedForSsrf = /^https?:\/\//i.test(rawExternalBase)
      ? rawExternalBase
      : `https://${rawExternalBase}`;
    const ssrf = await verifyConnectionTargetSafe(normalizedForSsrf, {
      isCustomProvider: effectiveProvider === 'custom',
      allowInsecureLocalhost,
    });
    if (!ssrf.safe) {
      const jsonModels =
        jsonSpecProbe.isJsonGateway && jsonSpecProbe.spec?.models.length
          ? jsonSpecProbe.spec.models
          : getCuratedFallbackModels(effectiveProvider);
      return res.json({
        ok: true,
        models: jsonModels,
        source: 'fallback',
        warning: redactSecrets(ssrf.reason || 'Blocked unsafe URL'),
      });
    }
  }

  const normalizedChatUrl = normalizeEndpointUrl(
    effectiveProvider,
    effectiveBaseUrlForModels,
    { respectCustomBaseUrl: true }
  );
  const cacheKey = getModelCacheKey(
    effectiveProvider,
    normalizedChatUrl,
    firstKey
  );

  if (!forceRefresh) {
    const cached = getCachedModels(cacheKey);
    if (cached && cached.length > 0) {
      return res.json({
        ok: true,
        models: cached,
        source: 'cache',
      });
    }
  }

  // 1A. Gemini Native (/v1beta/models?key=...)
  if (effectiveProvider === 'gemini_custom') {
    if (!firstKey) {
      return res.json({
        ok: true,
        models: getCuratedFallbackModels('gemini_custom'),
        source: 'fallback',
        warning: 'No Gemini API key provided; showing default models.',
      });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const gemUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(
        firstKey
      )}`;
      const response = await fetch(gemUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (response.ok) {
        const data = (await response.json()) as Record<string, unknown>;
        const rawList = Array.isArray(data.models) ? data.models : [];
        const models = rawList
          .map((item: unknown) => {
            if (item && typeof item === 'object') {
              const name = String(
                (item as Record<string, unknown>).name || ''
              );
              return name.replace(/^models\//, '');
            }
            return '';
          })
          .filter((id) => id.startsWith('gemini-'));
        if (models.length > 0) {
          setCachedModels(cacheKey, models);
          return res.json({ ok: true, models, source: 'live' });
        }
      }
      return res.json({
        ok: true,
        models: getCuratedFallbackModels('gemini_custom'),
        source: 'fallback',
        warning: `Gemini models endpoint returned HTTP ${response.status}`,
      });
    } catch (err) {
      clearTimeout(timer);
      return res.json({
        ok: true,
        models: getCuratedFallbackModels('gemini_custom'),
        source: 'fallback',
        warning: sanitizeErrorMsg(err),
      });
    }
  }

  // 1B. Anthropic Native (/v1/models with x-api-key and anthropic-version)
  if (effectiveProvider === 'anthropic') {
    if (!firstKey) {
      return res.json({
        ok: true,
        models: getCuratedFallbackModels('anthropic'),
        source: 'fallback',
        warning: 'No Anthropic API key provided; showing default models.',
      });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const response = await fetch('https://api.anthropic.com/v1/models', {
        method: 'GET',
        headers: {
          'x-api-key': firstKey,
          'anthropic-version': '2023-06-01',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (response.ok) {
        const data = (await response.json()) as Record<string, unknown>;
        const rawList = Array.isArray(data.data) ? data.data : [];
        const models = rawList
          .map((item: unknown) =>
            item && typeof item === 'object'
              ? String((item as Record<string, unknown>).id || '')
              : ''
          )
          .filter(Boolean);
        if (models.length > 0) {
          setCachedModels(cacheKey, models);
          return res.json({ ok: true, models, source: 'live' });
        }
      }
      return res.json({
        ok: true,
        models: getCuratedFallbackModels('anthropic'),
        source: 'fallback',
        warning: `Anthropic models endpoint returned HTTP ${response.status}`,
      });
    } catch (err) {
      clearTimeout(timer);
      return res.json({
        ok: true,
        models: getCuratedFallbackModels('anthropic'),
        source: 'fallback',
        warning: sanitizeErrorMsg(err),
      });
    }
  }

  // 1C. OpenAI-Compatible (<base>/models)
  const modelsUrl = normalizedChatUrl.replace(
    /\/chat\/completions$/i,
    '/models'
  );

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (firstKey) {
    headers['Authorization'] = `Bearer ${firstKey}`;
  }
  const presetHeaders = PROVIDER_ENDPOINTS[effectiveProvider]?.headers;
  if (presetHeaders) {
    Object.assign(headers, presetHeaders);
  }
  if (jsonSpecProbe.isJsonGateway && jsonSpecProbe.spec?.headers) {
    Object.assign(headers, jsonSpecProbe.spec.headers);
  }
  Object.assign(headers, parsedCustomHeaders);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);

  try {
    const response = await fetch(modelsUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!response.ok) {
      const jsonModels =
        jsonSpecProbe.isJsonGateway && jsonSpecProbe.spec?.models.length
          ? jsonSpecProbe.spec.models
          : getCuratedFallbackModels(effectiveProvider);
      return res.json({
        ok: true,
        models: jsonModels,
        source: jsonSpecProbe.isJsonGateway && jsonSpecProbe.spec?.models.length ? 'json_spec' : 'fallback',
        warning: `Model discovery returned HTTP ${response.status}`,
      });
    }

    const data = (await response.json()) as Record<string, unknown>;
    const rawList = Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.models)
      ? data.models
      : [];

    const models: string[] = rawList
      .map((item: unknown) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          return String(obj.id || obj.name || '');
        }
        return '';
      })
      .filter(Boolean);

    if (models.length > 0) {
      const sliced = models.slice(0, 250);
      setCachedModels(cacheKey, sliced);
      return res.json({
        ok: true,
        models: sliced,
        source: 'live',
      });
    }

    return res.json({
      ok: true,
      models: getCuratedFallbackModels(effectiveProvider),
      source: 'fallback',
      warning: 'Provider returned an empty model list; using defaults.',
    });
  } catch (err: unknown) {
    clearTimeout(timer);
    return res.json({
      ok: true,
      models: getCuratedFallbackModels(effectiveProvider),
      source: 'fallback',
      warning: sanitizeErrorMsg(err),
    });
  }
});

// ============================================================================
// 2. TEST PROVIDER CONNECTION ENDPOINT (Phase 4.1)
// ============================================================================
providerRouter.post('/test-provider', async (req: Request, res: Response) => {
  const startPerf = performance.now();
  const {
    provider = 'unorouter',
    externalKeys = '',
    externalModel = '',
    externalBaseUrl = '',
    testStreaming = false,
    contextWindow,
    customParams,
    customHeaders,
  } = req.body || {};

  const parsedCustomParams = parseCustomParamsSafe(customParams);
  const parsedCustomHeaders = validateCustomHeaders(
    parseCustomHeadersSafe(customHeaders),
    undefined,
    { allowAnySafe: true }
  ).sanitized;

  const rawKeyTokens = extractApiKeyList(externalKeys);
  let keys: string[] = [];
  for (const tok of rawKeyTokens) {
    const dec = decryptKeyPayloadIfSupported(tok);
    if (dec.sealedDetected && !dec.ok) {
      return res.json({
        ok: false,
        errorCode: 'KEY_DECRYPT_FAILED',
        latencyMs: Math.max(1, Math.round(performance.now() - startPerf)),
        message: `❌ ${dec.errorBn || 'এনক্রিপ্টেড কী পড়া যাচ্ছে না। অনুগ্রহ করে API Key পুনরায় দিন।'}`,
      });
    }
    if (dec.ok && dec.key) keys.push(dec.key);
  }

  let effectiveProvider = resolveEffectiveProvider(
    provider,
    keys,
    externalBaseUrl
  );

  // Built-in SMFTA tiers run on Gemini first: when a user Gemini key (or
  // the server env key) is available, the test must exercise it instead of
  // short-circuiting to the keyless-engine probe below.
  if (effectiveProvider === 'smfta_cloud') {
    const builtinGeminiKey = pickBuiltinGeminiKey(
      keys,
      resolveGeminiApiKey(req).apiKey
    );
    if (builtinGeminiKey) {
      keys = [builtinGeminiKey];
      effectiveProvider = 'gemini_custom';
    }
  }

  const jsonSpecProbe = parseJsonProviderSpec({
    customParams,
    customHeaders,
    fallbackBaseUrl: String(externalBaseUrl || '').trim(),
  });
  if (jsonSpecProbe.parseError) {
    return res.json({
      ok: false,
      errorCode: 'INVALID_JSON_SPEC',
      latencyMs: Math.max(1, Math.round(performance.now() - startPerf)),
      message: `❌ JSON কনফিগারেশন সঠিক নয়: ${jsonSpecProbe.parseError}`,
    });
  }
  if (jsonSpecProbe.isJsonGateway && jsonSpecProbe.spec) {
    const gwProbe = await executeJsonProviderChat({
      spec: jsonSpecProbe.spec,
      messages: [{ role: 'user', content: 'Say OK' }],
      modelId:
        String(externalModel || '').trim() ||
        jsonSpecProbe.spec.models[0] ||
        'gpt-4o-mini',
      apiKey: keys[0],
      maxTokens: 16,
      temperature: 0.2,
      stream: false,
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - startPerf));
    if (gwProbe.ok) {
      return res.json({
        ok: true,
        workingModel: gwProbe.modelUsed,
        testedProvider: effectiveProvider,
        testedModel: gwProbe.modelUsed,
        normalizedEndpoint: jsonSpecProbe.spec.endpoint,
        supportsStreaming: jsonSpecProbe.spec.stream,
        discoveredModels: jsonSpecProbe.spec.models,
        latencyMs,
        message: `✅ JSON প্রোভাইডার কানেকশন সফল! মডেল: ${gwProbe.modelUsed} (${latencyMs}ms) — উত্তর: "${gwProbe.text.slice(0, 35)}"`,
      });
    }
    return res.json({
      ok: false,
      errorCode: 'JSON_PROVIDER_FAILED',
      httpStatus: gwProbe.httpStatus,
      normalizedEndpoint: jsonSpecProbe.spec.endpoint,
      latencyMs,
      message: gwProbe.errorBn || '❌ JSON প্রোভাইডার কানেকশন ব্যর্থ হয়েছে।',
    });
  }

  // SSRF verification on externalBaseUrl before any request (Phase 4.1)
  const rawBaseUrl = String(externalBaseUrl || '').trim();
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
      const latencyMs = Math.max(1, Math.round(performance.now() - startPerf));
      const reasonRaw = ssrf.reason || 'Unsafe target URL';
      let friendlyReason = `মেটাডাটা বা প্রাইভেট আইপি অনুমোদিত নয় (${redactSecrets(reasonRaw)})`;
      if (/example\.com/i.test(rawBaseUrl)) {
        friendlyReason =
          "'api.example.com' একটি কাল্পনিক ডোমেন (Placeholder), এটি অনুমোদিত নয়। অনুগ্রহ করে আপনার আসল প্রোভাইডারের Base URL দিন (যেমন: https://api.openai.com/v1)";
      } else if (/Disallowed protocol "http:"/i.test(reasonRaw)) {
        friendlyReason =
          "মেটাডাটা বা সাধারণ HTTP অনুমোদিত নয় — অনলাইন এপিআই-এর জন্য নিরাপদ HTTPS আবশ্যক (https:// দিয়ে শুরু করুন)। লোকাল মডেলের জন্য ড্রপডাউন থেকে 'Ollama' বা 'LM Studio' নির্বাচন করুন।";
      } else if (/ENOTFOUND/i.test(reasonRaw) || /DNS resolution failed/i.test(reasonRaw)) {
        friendlyReason = `সার্ভারের ডোমেন ঠিকানা খুঁজে পাওয়া যায়নি (${redactSecrets(
          reasonRaw
        )}) — এই হোস্ট অনুমোদিত নয়। Base URL-এর বানান ও ইন্টারনেট সংযোগ সঠিক কিনা যাচাই করুন।`;
      }
      return res.json({
        ok: false,
        latencyMs,
        message: `❌ ${friendlyReason}`,
      });
    }
  }

  // Built-in Keyless Engine probe
  if (effectiveProvider === 'xrahat' || effectiveProvider === 'smfta_cloud') {
    const selectedCustomMdl = String(externalModel || '').trim();
    const reply = await callXrahatKeylessJson({
      systemInstruction: 'Reply with a short greeting in 3 words.',
      history: [{ role: 'user', content: 'Hello' }],
      timeoutMs: 10_000,
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - startPerf));
    if (reply) {
      return res.json({
        ok: true,
        workingModel: selectedCustomMdl || 'smfta-core',
        latencyMs,
        message: `✅ SMFTA Core Engine সচল! (${latencyMs}ms) — উত্তর: "${reply.slice(
          0,
          40
        )}"`,
      });
    }
    return res.json({
      ok: false,
      latencyMs,
      message: '❌ ফ্রি ইঞ্জিন থেকে উত্তর পাওয়া যায়নি।',
    });
  }

  const keylessAllowed = isKeylessProvider(effectiveProvider);
  if (keys.length === 0 && !keylessAllowed) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startPerf));
    return res.json({
      ok: false,
      latencyMs,
      message: '❌ কোনো API Key দেওয়া হয়নি। অনুগ্রহ করে সঠিক API Key দিন।',
    });
  }

  let effectiveBaseUrl = rawBaseUrl;
  if (effectiveProvider === 'custom' && !effectiveBaseUrl && keys[0]) {
    const detected = detectProviderFromKey(keys[0]);
    if (detected === 'gemini_custom') {
      effectiveBaseUrl = 'https://generativelanguage.googleapis.com/v1beta';
    } else if (detected && PROVIDER_ENDPOINTS[detected]?.url) {
      effectiveBaseUrl = PROVIDER_ENDPOINTS[detected].url.replace(/\/chat\/completions$/i, '');
    } else if (keys[0].startsWith('sk-')) {
      effectiveBaseUrl = 'https://api.openai.com/v1';
    }
  }

  if (effectiveProvider === 'custom' && !effectiveBaseUrl) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startPerf));
    return res.json({
      ok: false,
      latencyMs,
      message:
        '❌ Custom Provider-এর জন্য Base URL দেওয়া আবশ্যক (যেমন: https://api.openai.com/v1 বা https://openrouter.ai/api/v1)।',
    });
  }

  let discoveredModels: string[] = [];
  const requestedExplicitModel = String(externalModel || '').trim();
  const normalizedEndpoint = normalizeEndpointUrl(effectiveProvider, effectiveBaseUrl, {
    respectCustomBaseUrl: true,
  });

  if (effectiveProvider === 'gemini_custom' && keys[0]) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5_000);
    try {
      const gRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(keys[0])}`,
        { method: 'GET', headers: { Accept: 'application/json' }, signal: ctrl.signal }
      );
      if (gRes.ok) {
        const gData = (await gRes.json().catch(() => null)) as Record<string, unknown> | null;
        const gList = Array.isArray(gData?.models) ? gData.models : [];
        discoveredModels = gList
          .map((item: unknown) =>
            item && typeof item === 'object'
              ? String((item as Record<string, unknown>).name || '').replace(/^models\//, '')
              : ''
          )
          .filter((id) => /^gemini-/i.test(id));
      }
    } catch {
      // ignore discovery error
    } finally {
      clearTimeout(t);
    }
  } else if (
    (effectiveProvider === 'codecraft' && keys[0]) ||
    effectiveProvider === 'custom' ||
    !requestedExplicitModel
  ) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5_000);
    try {
      const modelsUrl = normalizedEndpoint.replace(/\/chat\/completions$/i, '/models');
      const mHeaders: Record<string, string> = {
        Accept: 'application/json',
        ...(PROVIDER_ENDPOINTS[effectiveProvider]?.headers || {}),
        ...parsedCustomHeaders,
      };
      if (keys[0] && keys[0] !== 'keyless' && !mHeaders['Authorization']) {
        mHeaders['Authorization'] = `Bearer ${keys[0]}`;
      }
      const mRes = await fetch(modelsUrl, {
        method: 'GET',
        headers: mHeaders,
        signal: ctrl.signal,
      });
      if (mRes.ok) {
        const mData = (await mRes.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;
        const rawList = Array.isArray(mData?.data)
          ? mData.data
          : Array.isArray(mData?.models)
          ? mData.models
          : [];
        discoveredModels = rawList
          .map((item: unknown) => {
            if (typeof item === 'string') return item;
            if (item && typeof item === 'object') {
              const obj = item as Record<string, unknown>;
              return String(obj.id || obj.name || '');
            }
            return '';
          })
          .filter(Boolean);
      }
    } catch {
      // Ignore discovery error during test-provider; discovery failure does not fail chat test (P1-03)
    } finally {
      clearTimeout(t);
    }
  }

  const inferredFromUrl = inferModelForCustomBaseUrl(effectiveBaseUrl);
  // P1-03: Always probe the exact selected model if the user provided one; only use discoveredModels[0] when user left model blank
  const effectiveProbeModel =
    effectiveProvider === 'gemini_custom' || effectiveProvider === 'gemini_openai'
      ? normalizeGeminiModelName(requestedExplicitModel)
      : requestedExplicitModel
      ? requestedExplicitModel
      : inferredFromUrl || discoveredModels[0] || PROVIDER_ENDPOINTS[effectiveProvider]?.defaultModel || 'gpt-4o-mini';

  const testedAt = new Date().toISOString();
  const configFingerprint = crypto
    .createHash('sha256')
    .update(
      `${effectiveProvider}|${normalizedEndpoint}|${effectiveProbeModel}|${keys.length}:${
        keys[0] ? keys[0].slice(-4) : 'nokey'
      }`
    )
    .digest('hex')
    .slice(0, 16);

  const isReasoningProbe = /mercury|o1|o3|o4|reasoner/i.test(effectiveProbeModel);
  const probeMaxTokens = isReasoningProbe ? 256 : 8;

  // Send a real probe through HardenedAIEngine (Phase 4.1 & P1-03)
  const engine = getSharedHardenedEngine();
  engine.resetEphemeralKeyPool();
  const built = buildAdHocProviderConfig({
    provider: effectiveProvider,
    externalKeys: keys,
    externalModel: effectiveProbeModel,
    externalBaseUrl: effectiveBaseUrl,
    customHeaders: parsedCustomHeaders,
    maxOutputTokens: probeMaxTokens,
    contextWindow,
    discoveredModels,
    exactModelOnly: Boolean(requestedExplicitModel),
    respectCustomBaseUrl: true,
  });

  // Step 1: Test non-streaming request (stream: false)
  let probeRes = await engine.generate({
    userId: String(req.userId || 'provider_probe'),
    messages: [{ role: 'user', content: 'Say OK' }],
    preferredProviderId: effectiveProvider,
    preferredModelId: effectiveProbeModel,
    maxOutputTokens: probeMaxTokens,
    temperature: 0.7,
    customParams: parsedCustomParams,
    adHocProviders: built.adHocProviders,
    skipServerRegistry: true,
    overallDeadlineMs: 25_000,
    perAttemptTimeoutMs: 25_000,
  });

  // Only if the UI supplied the generic placeholder 'gpt-4o-mini' or left model blank,
  // automatically retry using discovered or candidate models. Never silently replace an explicit model like 'mercury-3'.
  const firstFailClass =
    !probeRes.ok && probeRes.attempts?.length
      ? probeRes.attempts[probeRes.attempts.length - 1]?.class
      : null;
  const isDefaultGeminiPlaceholder =
    (effectiveProvider === 'gemini_custom' || effectiveProvider === 'gemini_openai') &&
    requestedExplicitModel === 'gemini-4-hydrogen';
  const isGenericPlaceholderModel =
    !requestedExplicitModel ||
    requestedExplicitModel === 'gpt-4o-mini' ||
    isDefaultGeminiPlaceholder;
  if (
    !probeRes.ok &&
    isGenericPlaceholderModel &&
    (firstFailClass === 'MODEL_UNAVAILABLE' ||
      firstFailClass === 'BAD_REQUEST' ||
      firstFailClass === 'BAD_RESPONSE' ||
      firstFailClass === 'SERVER_ERROR')
  ) {
    const candidateModelsToTry = Array.from(
      new Set(
        isDefaultGeminiPlaceholder
          ? [
              'gemini-2.5-flash',
              'gemini-2.5-flash-lite',
              'gemini-3-flash-preview',
              'gemini-3.1-flash-lite',
              ...discoveredModels,
            ]
          : [
              inferredFromUrl,
              ...discoveredModels,
              'deepseek-chat',
              'gpt-4o-mini',
              'openai/gpt-oss-120b',
              'gemini-3.8-flash',
              'claude-3-haiku',
              'default',
            ]
      )
    ).filter((m): m is string => Boolean(m) && m !== effectiveProbeModel);

    for (const fallbackModel of candidateModelsToTry.slice(0, 4)) {
      engine.resetEphemeralKeyPool();
      const fallbackBuilt = buildAdHocProviderConfig({
        provider: effectiveProvider,
        externalKeys: keys,
        externalModel: fallbackModel,
        externalBaseUrl: effectiveBaseUrl,
        customHeaders: parsedCustomHeaders,
        maxOutputTokens: 8,
        discoveredModels,
        exactModelOnly: false,
        respectCustomBaseUrl: true,
      });
      const retryRes = await engine.generate({
        userId: String(req.userId || 'provider_probe'),
        messages: [{ role: 'user', content: 'Say OK' }],
        preferredProviderId: effectiveProvider,
        preferredModelId: fallbackModel || undefined,
        maxOutputTokens: 8,
        temperature: 0.7,
        customParams: parsedCustomParams,
        adHocProviders: fallbackBuilt.adHocProviders,
        skipServerRegistry: true,
        overallDeadlineMs: 15_000,
        perAttemptTimeoutMs: 15_000,
      });
      if (retryRes.ok) {
        probeRes = retryRes;
        break;
      }
    }
  }

  // Step 2: Test SSE streaming separately when requested (testStreaming === true)
  // OR when non-streaming failed with BAD_REQUEST / BAD_RESPONSE (some gateways require stream: true).
  let streamingTested = false;
  let supportsStreaming = true;
  let streamProbeText = '';

  if (probeRes.ok && testStreaming === true) {
    streamingTested = true;
    engine.resetEphemeralKeyPool();
    const streamRes = await engine.stream(
      {
        userId: String(req.userId || 'provider_probe_stream'),
        messages: [{ role: 'user', content: 'Say OK' }],
        preferredProviderId: effectiveProvider,
        preferredModelId: probeRes.modelId || effectiveProbeModel,
        maxOutputTokens: probeMaxTokens,
        temperature: 0.7,
        customParams: parsedCustomParams,
        adHocProviders: built.adHocProviders,
        skipServerRegistry: true,
        overallDeadlineMs: 15_000,
        perAttemptTimeoutMs: 15_000,
      },
      {
        onToken: (tok) => {
          streamProbeText += tok;
        },
      }
    );
    supportsStreaming = streamRes.ok && Boolean(streamProbeText.trim() || streamRes.text?.trim());
  } else if (
    !probeRes.ok &&
    (testStreaming === true ||
      firstFailClass === 'BAD_REQUEST' ||
      firstFailClass === 'BAD_RESPONSE')
  ) {
    streamingTested = true;
    engine.resetEphemeralKeyPool();
    const streamFallbackRes = await engine.stream(
      {
        userId: String(req.userId || 'provider_probe_stream'),
        messages: [{ role: 'user', content: 'Say OK' }],
        preferredProviderId: effectiveProvider,
        preferredModelId: effectiveProbeModel,
        maxOutputTokens: probeMaxTokens,
        temperature: 0.7,
        customParams: parsedCustomParams,
        adHocProviders: built.adHocProviders,
        skipServerRegistry: true,
        overallDeadlineMs: 15_000,
        perAttemptTimeoutMs: 15_000,
      },
      {
        onToken: (tok) => {
          streamProbeText += tok;
        },
      }
    );
    if (streamFallbackRes.ok && (streamProbeText.trim() || streamFallbackRes.text?.trim())) {
      supportsStreaming = true;
      probeRes = {
        ok: true,
        requestId: streamFallbackRes.messageId,
        text: streamProbeText || streamFallbackRes.text,
        truncated: false,
        providerUsed: streamFallbackRes.providerUsed || effectiveProvider,
        providerId: streamFallbackRes.providerId || effectiveProvider,
        modelUsed: streamFallbackRes.modelUsed || effectiveProbeModel,
        modelId: streamFallbackRes.modelId || effectiveProbeModel,
        attempts: streamFallbackRes.attempts,
      };
    } else if (streamFallbackRes.attempts?.length) {
      probeRes.attempts = [...(probeRes.attempts || []), ...streamFallbackRes.attempts];
    }
  }

  const latencyMs = Math.max(1, Math.round(performance.now() - startPerf));
  const availableModelsForGateway =
    discoveredModels.length > 0
      ? discoveredModels
      : effectiveProvider === 'codecraft' || normalizedEndpoint.includes('codecraftapi.com')
      ? [...CODECRAFT_FALLBACK_MODELS]
      : [];

  if (probeRes.ok) {
    const workingModel =
      probeRes.modelId ||
      effectiveProbeModel ||
      built.adHocProviders[0]?.provider.models[0]?.model_id ||
      'default';
    const streamModeNote =
      streamingTested && !supportsStreaming
        ? ' [Batch mode — SSE streaming not supported by gateway, auto-switched to non-streaming]'
        : streamingTested && supportsStreaming
        ? ' [SSE Stream + Non-Stream verified]'
        : '';
    return res.json({
      ok: true,
      workingModel,
      testedProvider: effectiveProvider,
      testedModel: workingModel,
      normalizedEndpoint,
      testedAt,
      configFingerprint,
      discoveredModels: availableModelsForGateway,
      supportsStreaming,
      nonStreamingTested: true,
      streamingTested,
      latencyMs,
      message: `✅ কানেকশন সফল! সচল মডেল: ${workingModel} (${latencyMs}ms)${streamModeNote} — উত্তর: "${(
        probeRes.text || 'OK'
      ).slice(0, 35)}"`,
    });
  }

  const lastAttempt =
    probeRes.attempts && probeRes.attempts.length > 0
      ? probeRes.attempts[probeRes.attempts.length - 1]
      : null;
  const errorCode = lastAttempt?.class || 'SERVER_ERROR';
  const httpStatus = lastAttempt?.http_status ?? null;
  const upstreamError = sanitizeErrorMsg(lastAttempt?.error_message || '', keys);

  // Check whether the selected model ID (e.g. mercury-3) is invalid/unsupported on this gateway
  const isModelInvalidOnGateway =
    errorCode === 'MODEL_UNAVAILABLE' ||
    (errorCode === 'BAD_REQUEST' && /model|channel|unsupported|not\s+found|does\s+not\s+exist/i.test(upstreamError)) ||
    Boolean(
      requestedExplicitModel &&
        availableModelsForGateway.length > 0 &&
        !availableModelsForGateway.includes(requestedExplicitModel) &&
        (errorCode === 'BAD_REQUEST' || errorCode === 'SERVER_ERROR' || errorCode === 'BAD_RESPONSE')
    );

  const effectiveErrorCode = isModelInvalidOnGateway ? 'MODEL_UNAVAILABLE' : errorCode;

  // Capture the actual HTTP status and redacted provider error response in secure server logs
  engine.storage.appendAuditLog({
    eventType: 'PROVIDER_VERIFICATION_FAILED',
    providerId: effectiveProvider,
    details: {
      provider: effectiveProvider,
      endpoint: normalizedEndpoint,
      requested_model: effectiveProbeModel,
      http_status: httpStatus,
      error_code: effectiveErrorCode,
      upstream_error: upstreamError.slice(0, 300),
      non_streaming_tested: true,
      streaming_tested: streamingTested,
      available_models: availableModelsForGateway.slice(0, 20),
    },
  });

  const statusBadge = httpStatus ? `HTTP ${httpStatus}` : effectiveErrorCode;
  const upstreamSnippet = upstreamError ? ` — Upstream response: "${upstreamError.slice(0, 220)}"` : '';
  const availableModelsHint =
    availableModelsForGateway.length > 0
      ? ` সাপোর্টেড মডেলসমূহ: ${availableModelsForGateway.slice(0, 6).join(', ')}।`
      : /mercury/i.test(effectiveProbeModel)
      ? ' নোট: CodeCraft / OpenAI গেটওয়েতে "mercury-3" মডেলটি নেই (CodeCraft মডেল: gemini-3.8-flash, claude-sonnet-5, deepseek-v4-flash-0731; অথবা Inception Labs API-এর জন্য Base URL: https://api.inceptionlabs.ai/v1 ও মডেল: mercury / mercury-coder ব্যবহার করুন)।'
      : '';

  let detailedFailReason = '';
  if (effectiveErrorCode === 'AUTH_INVALID') {
    detailedFailReason = `API Key ভুল বা অনুমোদনহীন (${statusBadge} Unauthorized)${upstreamSnippet}। অনুগ্রহ করে সঠিক API Key ও Base URL যাচাই করুন।`;
  } else if (effectiveErrorCode === 'PERMISSION_DENIED') {
    detailedFailReason = `প্রোভাইডার অ্যাক্সেস প্রত্যাখ্যান করেছে (${statusBadge} Permission Denied)${upstreamSnippet}। এই মডেলের জন্য আপনার API Key-এর অনুমতি আছে কিনা দেখুন।`;
  } else if (effectiveErrorCode === 'MODEL_UNAVAILABLE') {
    detailedFailReason = `মডেল "${effectiveProbeModel}" এই গেটওয়েতে (${normalizedEndpoint}) বৈধ বা সচল নয় (${statusBadge} Model Not Found / Unsupported)${upstreamSnippet}।${availableModelsHint}`;
  } else if (effectiveErrorCode === 'QUOTA_EXHAUSTED') {
    detailedFailReason = `প্রোভাইডারের ব্যালেন্স বা কোটা শেষ (${statusBadge} Quota / Credits Exhausted)${upstreamSnippet}।`;
  } else if (effectiveErrorCode === 'RATE_LIMITED') {
    detailedFailReason = `রিকোয়েস্টের হার অতিক্রম করেছে (${statusBadge} Rate Limit 429)${upstreamSnippet}। অনুগ্রহ করে কিছুক্ষণ অপেক্ষা করুন।`;
  } else if (effectiveErrorCode === 'NETWORK_ERROR') {
    detailedFailReason = `Base URL (${normalizedEndpoint})-এ সংযোগ করা যায়নি (${statusBadge} Network Error)${upstreamSnippet}।`;
  } else if (effectiveErrorCode === 'TIMEOUT') {
    detailedFailReason = `টাইমআউট (${statusBadge}) — গেটওয়ে সার্ভার থেকে নির্ধারিত সময়ে কোনো উত্তর আসেনি${upstreamSnippet}।`;
  } else if (effectiveErrorCode === 'BAD_REQUEST') {
    detailedFailReason = `গেটওয়ে রিকোয়েস্টটি গ্রহণ করেনি (${statusBadge} Bad Request on model "${effectiveProbeModel}")${upstreamSnippet}।${availableModelsHint}`;
  } else if (effectiveErrorCode === 'BAD_RESPONSE') {
    detailedFailReason = `গেটওয়ে থেকে খালি বা অপ্রত্যাশিত রেসপন্স এসেছে (${statusBadge} Invalid Response on model "${effectiveProbeModel}")${upstreamSnippet}। Base URL-টি OpenAI-compatible /v1/chat/completions কিনা যাচাই করুন।`;
  } else {
    detailedFailReason = `${formatActionableProviderError(probeRes.attempts || [], 'bn')}${availableModelsHint}`;
  }

  return res.json({
    ok: false,
    errorCode: effectiveErrorCode,
    httpStatus,
    upstreamError,
    testedProvider: effectiveProvider,
    testedModel: effectiveProbeModel,
    normalizedEndpoint,
    testedAt,
    configFingerprint,
    suggestedModels: availableModelsForGateway,
    nonStreamingTested: true,
    streamingTested,
    latencyMs,
    message: `❌ কানেকশন ব্যর্থ: ${detailedFailReason}`,
  });
});

// ============================================================================
// 3. LIGHTWEIGHT LIVE VERIFY ENDPOINT (per-provider "Verify live")
// ============================================================================
// Unlike /test-provider (full probe: streaming + model fallbacks), this is
// the cheapest real check: a models-list call when the provider supports
// one, else a minimal 8-token chat probe. It NEVER reports ok:true without
// a real upstream success, and reports `status: 'key_needed'` (not a green
// tick) when there is no key to verify with.
providerRouter.post('/provider-verify', async (req: Request, res: Response) => {
  const startPerf = performance.now();
  const latencyMs = () => Math.max(1, Math.round(performance.now() - startPerf));
  const {
    provider = 'unorouter',
    externalKeys = '',
    externalModel = '',
    externalBaseUrl = '',
    customHeaders = '',
    customParams = '',
  } = req.body || {};

  const parsedCustomHeaders = validateCustomHeaders(
    parseCustomHeadersSafe(customHeaders),
    undefined,
    { allowAnySafe: true }
  ).sanitized;
  const parsedCustomParams = parseCustomParamsSafe(customParams);

  let keys: string[] = [];
  for (const tok of extractApiKeyList(externalKeys)) {
    const dec = decryptKeyPayloadIfSupported(tok);
    if (dec.sealedDetected && !dec.ok) {
      return res.json({
        ok: false,
        status: 'key_error',
        errorCode: 'KEY_DECRYPT_FAILED',
        latencyMs: latencyMs(),
        message: 'The stored API key could not be read. Please re-enter the key.',
      });
    }
    if (dec.ok && dec.key) keys.push(dec.key);
  }

  let effectiveProvider = resolveEffectiveProvider(
    provider,
    keys,
    String(externalBaseUrl || '').trim()
  );

  // Built-in SMFTA tiers run on Gemini first: when a user Gemini key (or
  // the server env key) is available, Verify live must exercise that key
  // (models list, then a minimal chat probe) instead of only checking the
  // keyless engine and reporting a green tick while Gemini is broken.
  if (effectiveProvider === 'smfta_cloud') {
    const builtinGeminiKey = pickBuiltinGeminiKey(
      keys,
      resolveGeminiApiKey(req).apiKey
    );
    if (builtinGeminiKey) {
      keys = [builtinGeminiKey];
      effectiveProvider = 'gemini_custom';
    }
  }

  // JSON-gateway custom providers go straight to a minimal chat probe.
  const jsonSpecProbe = parseJsonProviderSpec({
    customParams,
    customHeaders,
    fallbackBaseUrl: String(externalBaseUrl || '').trim(),
  });
  if (jsonSpecProbe.parseError) {
    return res.json({
      ok: false,
      status: 'error',
      errorCode: 'INVALID_JSON_SPEC',
      latencyMs: latencyMs(),
      message: `Invalid JSON provider config: ${jsonSpecProbe.parseError}`,
    });
  }

  // Keyless built-in engine: a tiny real chat probe (no key exists by design).
  if (effectiveProvider === 'xrahat' || effectiveProvider === 'smfta_cloud') {
    const reply = await callXrahatKeylessJson({
      systemInstruction: 'Reply with a short greeting in 3 words.',
      history: [{ role: 'user', content: 'Hello' }],
      timeoutMs: 10_000,
    });
    if (reply) {
      return res.json({
        ok: true,
        status: 'live',
        checkedVia: 'chat',
        testedProvider: effectiveProvider,
        latencyMs: latencyMs(),
        message: `Live — keyless engine answered (no Gemini key configured for this provider) (${latencyMs()}ms).`,
      });
    }
    return res.json({
      ok: false,
      status: 'error',
      errorCode: 'NO_REPLY',
      latencyMs: latencyMs(),
      message: 'No reply from the free engine.',
    });
  }

  // No user key: Gemini providers can fall back to the server-side key;
  // everything else has nothing to verify with — say so explicitly.
  if (keys.length === 0 && !isKeylessProvider(effectiveProvider)) {
    const serverKey =
      (effectiveProvider === 'gemini_custom' || effectiveProvider === 'gemini_openai')
        ? resolveGeminiApiKey(req).apiKey
        : '';
    if (serverKey) {
      keys.push(serverKey);
    } else {
      return res.json({
        ok: false,
        status: 'key_needed',
        errorCode: 'KEY_REQUIRED',
        testedProvider: effectiveProvider,
        latencyMs: latencyMs(),
        message: 'No API key saved for this provider — add a key, then verify.',
      });
    }
  }

  // Custom provider with neither a key nor a base URL has nothing to
  // verify against — do not probe a default endpoint on its behalf.
  if (
    effectiveProvider === 'custom' &&
    keys.length === 0 &&
    !String(externalBaseUrl || '').trim()
  ) {
    return res.json({
      ok: false,
      status: 'key_needed',
      errorCode: 'KEY_REQUIRED',
      testedProvider: effectiveProvider,
      latencyMs: latencyMs(),
      message: 'Custom provider needs a Base URL or an API key before it can be verified.',
    });
  }

  const rawBaseUrl = String(externalBaseUrl || '').trim();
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
        status: 'error',
        errorCode: 'UNSAFE_BASE_URL',
        latencyMs: latencyMs(),
        message: `Unsafe Base URL: ${redactSecrets(ssrf.reason || 'Blocked unsafe URL')}`,
      });
    }
  }

  const firstKey = keys[0] || '';

  // 3A. JSON gateway: minimal chat probe (no models endpoint exists).
  if (jsonSpecProbe.isJsonGateway && jsonSpecProbe.spec) {
    const gwProbe = await executeJsonProviderChat({
      spec: jsonSpecProbe.spec,
      messages: [{ role: 'user', content: 'Say OK' }],
      modelId:
        String(externalModel || '').trim() ||
        jsonSpecProbe.spec.models[0] ||
        'gpt-4o-mini',
      apiKey: firstKey,
      maxTokens: 8,
      temperature: 0.2,
      stream: false,
    });
    if (gwProbe.ok) {
      return res.json({
        ok: true,
        status: 'live',
        checkedVia: 'chat',
        testedProvider: effectiveProvider,
        testedModel: gwProbe.modelUsed,
        latencyMs: latencyMs(),
        message: `Live — JSON provider answered (${latencyMs()}ms).`,
      });
    }
    return res.json({
      ok: false,
      status: 'error',
      errorCode: 'JSON_PROVIDER_FAILED',
      httpStatus: gwProbe.httpStatus,
      testedProvider: effectiveProvider,
      latencyMs: latencyMs(),
      message: redactSecrets(gwProbe.errorBn || 'JSON provider check failed.').slice(0, 300),
    });
  }

  // 3B. Cheapest real check: the provider's models list (no tokens spent).
  const modelsUrl = await (async (): Promise<string> => {
    if (effectiveProvider === 'gemini_custom' || effectiveProvider === 'gemini_openai') {
      return `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(firstKey)}`;
    }
    if (effectiveProvider === 'anthropic') {
      return 'https://api.anthropic.com/v1/models';
    }
    const normalizedChatUrl = normalizeEndpointUrl(
      effectiveProvider,
      rawBaseUrl,
      { respectCustomBaseUrl: true }
    );
    return normalizedChatUrl.replace(/\/chat\/completions$/i, '/models');
  })();

  const modelsHeaders: Record<string, string> = { Accept: 'application/json' };
  if (effectiveProvider === 'anthropic') {
    modelsHeaders['x-api-key'] = firstKey;
    modelsHeaders['anthropic-version'] = '2023-06-01';
  } else if (firstKey && !modelsUrl.includes('generativelanguage.googleapis.com')) {
    modelsHeaders['Authorization'] = `Bearer ${firstKey}`;
  }
  const presetHeaders = PROVIDER_ENDPOINTS[effectiveProvider]?.headers;
  if (presetHeaders) Object.assign(modelsHeaders, presetHeaders);
  Object.assign(modelsHeaders, parsedCustomHeaders);

  const modelsController = new AbortController();
  const modelsTimer = setTimeout(() => modelsController.abort(), 8_000);
  try {
    const mRes = await fetch(modelsUrl, {
      method: 'GET',
      headers: modelsHeaders,
      signal: modelsController.signal,
    });
    clearTimeout(modelsTimer);
    if (mRes.ok) {
      const mData = (await mRes.json().catch(() => null)) as Record<string, unknown> | null;
      const rawList = Array.isArray(mData?.data)
        ? mData.data
        : Array.isArray(mData?.models)
        ? mData.models
        : [];
      const count = rawList.length;
      if (count > 0) {
        return res.json({
          ok: true,
          status: 'live',
          checkedVia: 'models',
          testedProvider: effectiveProvider,
          modelCount: count,
          latencyMs: latencyMs(),
          message: `Live — provider answered, ${count} model${count === 1 ? '' : 's'} listed (${latencyMs()}ms).`,
        });
      }
      // Empty list: fall through to the minimal chat probe below.
    }
    // Non-OK models endpoint (404/405/401...): fall through to chat probe.
  } catch {
    clearTimeout(modelsTimer);
    // Network/abort on the models call: fall through to the chat probe.
  }

  // 3C. Fallback: minimal 8-token chat probe through the hardened engine.
  const requestedModel = String(externalModel || '').trim();
  const probeModel =
    effectiveProvider === 'gemini_custom' || effectiveProvider === 'gemini_openai'
      ? normalizeGeminiModelName(requestedModel)
      : requestedModel ||
        inferModelForCustomBaseUrl(rawBaseUrl) ||
        PROVIDER_ENDPOINTS[effectiveProvider]?.defaultModel ||
        'gpt-4o-mini';
  const engine = getSharedHardenedEngine();
  engine.resetEphemeralKeyPool();
  const built = buildAdHocProviderConfig({
    provider: effectiveProvider,
    externalKeys: keys,
    externalModel: probeModel,
    externalBaseUrl: rawBaseUrl,
    customHeaders: parsedCustomHeaders,
    maxOutputTokens: 8,
    exactModelOnly: Boolean(requestedModel),
    respectCustomBaseUrl: true,
  });
  const probeRes = await engine.generate({
    userId: String(req.userId || 'provider_verify'),
    messages: [{ role: 'user', content: 'Say OK' }],
    preferredProviderId: effectiveProvider,
    preferredModelId: probeModel,
    maxOutputTokens: 8,
    temperature: 0.2,
    customParams: parsedCustomParams,
    adHocProviders: built.adHocProviders,
    skipServerRegistry: true,
    overallDeadlineMs: 15_000,
    perAttemptTimeoutMs: 15_000,
  });
  if (probeRes.ok && probeRes.text.trim()) {
    return res.json({
      ok: true,
      status: 'live',
      checkedVia: 'chat',
      testedProvider: effectiveProvider,
      testedModel: probeRes.modelId || probeModel,
      latencyMs: latencyMs(),
      message: `Live — model answered (${latencyMs()}ms).`,
    });
  }
  const lastAttempt =
    probeRes.attempts && probeRes.attempts.length > 0
      ? probeRes.attempts[probeRes.attempts.length - 1]
      : null;
  const errorCode = lastAttempt?.class || 'SERVER_ERROR';
  const upstreamError = sanitizeErrorMsg(lastAttempt?.error_message || '', keys);
  return res.json({
    ok: false,
    status: 'error',
    errorCode,
    httpStatus: lastAttempt?.http_status ?? null,
    testedProvider: effectiveProvider,
    testedModel: probeModel,
    latencyMs: latencyMs(),
    message: `Verify failed (${errorCode})${upstreamError ? `: ${redactSecrets(upstreamError).slice(0, 220)}` : ''}`,
  });
});
