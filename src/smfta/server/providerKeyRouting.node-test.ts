import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAdHocProviderConfig,
  callXrahatKeylessJson,
} from './aiClient';
import { resolveEffectiveProvider } from './providers';
import { pickBuiltinGeminiKey } from './routes/provider';

const GEMINI_ENV_KEYS = [
  'GEMINI_API_KEY',
  'AI_MASTER_KEY',
  'GOOGLE_API_KEY',
  'API_KEY',
  'SMFTA_KEYSTORE_SECRET',
  'KEY_ENCRYPTION_SECRET',
];

function withCleanEnv<T>(fn: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const k of GEMINI_ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  try {
    return fn();
  } finally {
    for (const k of GEMINI_ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

const USER_GEMINI_KEY = 'AIzaSyD_testKey1234567890';

test('a user Gemini key sent with the built-in provider re-routes server-side to gemini_custom (key reaches the engine)', () => {
  withCleanEnv(() => {
    // This is what the server sees after the client fix: provider
    // smfta_cloud + the user's Gemini key in body.externalKeys.
    assert.equal(
      resolveEffectiveProvider('smfta_cloud', [USER_GEMINI_KEY], ''),
      'gemini_custom'
    );

    const built = buildAdHocProviderConfig({
      provider: 'gemini_custom',
      externalKeys: [USER_GEMINI_KEY],
      externalModel: 'smfta-flash',
      externalBaseUrl: '',
      maxOutputTokens: 8192,
      exactModelOnly: true,
    });
    assert.equal(built.effectiveProvider, 'gemini_custom');
    assert.equal(built.hasUserKeys, true);
    // A user-key failure must surface, never silently fall to xrahat.
    assert.equal(built.allowKeylessFallback, false);
    assert.equal(built.adHocProviders.length, 1);
    const adHoc = built.adHocProviders[0]!;
    assert.equal(adHoc.provider.provider_id, 'gemini_custom');
    assert.equal(adHoc.provider.protocol, 'gemini_native');
    assert.deepEqual(adHoc.rawKeys, [USER_GEMINI_KEY]);
    // SMFTA Flash tier maps to the flash-lite Gemini model.
    assert.deepEqual(
      adHoc.provider.models.map((m) => m.model_id),
      ['gemini-3.1-flash-lite']
    );
  });
});

test('built-in provider with no user key and no server key leaves the keyless fallback open (xrahat precondition)', () => {
  withCleanEnv(() => {
    const built = buildAdHocProviderConfig({
      provider: 'smfta_cloud',
      externalKeys: '',
      externalModel: 'smfta-flash',
      externalBaseUrl: '',
    });
    assert.equal(built.adHocProviders.length, 0);
    assert.equal(built.hasUserKeys, false);
    assert.equal(built.allowKeylessFallback, true);
  });
});

test('built-in provider with a server env key adds the gemini_server provider', () => {
  withCleanEnv(() => {
    process.env.GEMINI_API_KEY = 'AIzaSyD_serverKey1234567890';
    const built = buildAdHocProviderConfig({
      provider: 'smfta_cloud',
      externalKeys: '',
      externalModel: 'smfta-pro',
      externalBaseUrl: '',
    });
    assert.equal(built.adHocProviders.length, 1);
    assert.equal(built.adHocProviders[0]!.provider.provider_id, 'gemini_server');
    assert.deepEqual(built.adHocProviders[0]!.rawKeys, [
      'AIzaSyD_serverKey1234567890',
    ]);
  });
});

test('bare custom provider (no base URL, no key) creates no ad-hoc provider instead of silently calling UnoRouter', () => {
  withCleanEnv(() => {
    const bare = buildAdHocProviderConfig({
      provider: 'custom',
      externalKeys: '',
      externalBaseUrl: '',
    });
    assert.equal(bare.adHocProviders.length, 0);
    assert.equal(bare.allowKeylessFallback, false);

    // With a key but no URL the provider is still built (key identifies
    // the vendor endpoint); with a URL but no key it is built keyless.
    const withKey = buildAdHocProviderConfig({
      provider: 'custom',
      externalKeys: ['sk-proj-testkey1234567890'],
      externalBaseUrl: '',
    });
    assert.equal(withKey.adHocProviders.length, 1);

    const withUrl = buildAdHocProviderConfig({
      provider: 'custom',
      externalKeys: '',
      externalBaseUrl: 'https://api.openai.com/v1',
    });
    assert.equal(withUrl.adHocProviders.length, 1);
    assert.equal(
      withUrl.adHocProviders[0]!.provider.base_url,
      'https://api.openai.com/v1/chat/completions'
    );
  });
});

test('pickBuiltinGeminiKey prefers the profile key, then the server key, else empty', () => {
  assert.equal(
    pickBuiltinGeminiKey([USER_GEMINI_KEY], 'AIzaSyD_serverKey1234567890'),
    USER_GEMINI_KEY
  );
  assert.equal(
    pickBuiltinGeminiKey([], 'AIzaSyD_serverKey1234567890'),
    'AIzaSyD_serverKey1234567890'
  );
  assert.equal(
    pickBuiltinGeminiKey(['sk-proj-testkey1234567890'], 'AIzaSyD_serverKey1234567890'),
    'AIzaSyD_serverKey1234567890'
  );
  assert.equal(pickBuiltinGeminiKey([], ''), '');
});

test('callXrahatKeylessJson reaches the keyless endpoint and returns its reply (mocked fetch)', async () => {
  const realFetch = globalThis.fetch;
  try {
    let sawUrl = '';
    globalThis.fetch = (async (url: unknown) => {
      sawUrl = String(url);
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({
          choices: [{ message: { content: 'Hello from mock' } }],
        }),
        text: async () => '',
      } as unknown as Response;
    }) as typeof fetch;

    const reply = await callXrahatKeylessJson({
      systemInstruction: 'Reply with a short greeting in 3 words.',
      history: [{ role: 'user', content: 'Hello' }],
    });
    assert.equal(reply, 'Hello from mock');
    assert.ok(
      sawUrl.includes('text.pollinations.ai/openai'),
      `expected Pollinations OpenAI URL, saw ${sawUrl}`
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});
