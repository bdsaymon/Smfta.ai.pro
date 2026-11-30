import { describe, expect, it } from 'vitest';
import { dispatchToLegacyApp } from '../smfta/server/runtime/dispatch';

async function postJson(path: string, body: Record<string, unknown>) {
  const req = new Request(`https://example.com${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const res = await dispatchToLegacyApp(req);
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

async function getJson(path: string) {
  const req = new Request(`https://example.com${path}`, { method: 'GET' });
  const res = await dispatchToLegacyApp(req);
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

describe('provider live verify — no key, no fake green tick', () => {
  it('POST /api/provider-verify with no key reports key_needed, not ok', async () => {
    const { status, data } = await postJson('/api/provider-verify', {
      provider: 'openai',
      externalKeys: '',
      externalModel: 'gpt-4o-mini',
    });
    expect(status).toBe(200);
    expect(data.ok).toBe(false);
    expect(data.status).toBe('key_needed');
    expect(data.errorCode).toBe('KEY_REQUIRED');
    expect(typeof data.latencyMs).toBe('number');
    expect(String(data.message)).toMatch(/key/i);
  });

  it('POST /api/provider-verify with no key for groq also reports key_needed', async () => {
    const { data } = await postJson('/api/provider-verify', {
      provider: 'groq',
      externalKeys: '',
      externalModel: 'openai/gpt-oss-120b',
    });
    expect(data.ok).toBe(false);
    expect(data.status).toBe('key_needed');
  });

  it('POST /api/provider-verify rejects a malformed JSON provider spec without network', async () => {
    const { data } = await postJson('/api/provider-verify', {
      provider: 'custom',
      externalKeys: '',
      customParams: '{invalid json',
    });
    expect(data.ok).toBe(false);
    expect(data.errorCode).toBe('INVALID_JSON_SPEC');
  });
});

describe('scheduled task execution endpoint', () => {
  it('GET /api/tasks/run is an honest wake-up ping: ran 0, no fake run', async () => {
    const { status, data } = await getJson('/api/tasks/run');
    expect(status).toBe(200);
    expect(data.ok).toBe(true);
    expect(data.ran).toBe(0);
    expect(String(data.note)).toMatch(/browser/i);
  });

  it('POST /api/tasks/run without a prompt returns 400 PROMPT_REQUIRED', async () => {
    const { status, data } = await postJson('/api/tasks/run', {});
    expect(status).toBe(400);
    expect(data.ok).toBe(false);
    expect(data.error).toBe('PROMPT_REQUIRED');
  });

  it('POST /api/tasks/run rejects an over-long prompt', async () => {
    const { status, data } = await postJson('/api/tasks/run', {
      prompt: 'x'.repeat(4001),
    });
    expect(status).toBe(400);
    expect(data.ok).toBe(false);
    expect(data.error).toBe('PROMPT_TOO_LONG');
  });

  it('POST /api/tasks/run rejects a sealed-but-unreadable key without running', async () => {
    const { data } = await postJson('/api/tasks/run', {
      prompt: 'Hello',
      provider: 'openai',
      // Sealed-format token (enc:v1:) with no keystore secret configured:
      // must fail closed at decrypt time, never run the prompt.
      externalKeys: 'enc:v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    });
    expect(data.ok).toBe(false);
    expect(data.error).toBe('KEY_DECRYPT_FAILED');
  });
});
