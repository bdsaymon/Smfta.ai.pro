import { beforeAll, describe, expect, it } from 'vitest';
import { dispatchToLegacyApp } from '../smfta/server/runtime/dispatch';
import {
  VEO_DOCUMENTED_MODEL,
  validateVideoGenerateInput,
  validateVideoOperationName,
  validateVideoDownloadUri,
} from '../smfta/server/routes/video';
import {
  GOOGLE_CALENDAR_SCOPE,
  GOOGLE_GMAIL_SCOPE,
  missingGoogleScopes,
  parseGmailMessage,
  validateCalendarEventInput,
  validateGmailSearchInput,
  validateMessageId,
} from '../smfta/server/routes/google';

async function callApi(
  method: string,
  path: string,
  body?: Record<string, unknown>
) {
  const req = new Request(`https://example.com${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const res = await dispatchToLegacyApp(req);
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

describe('Video (Veo) + Google (Gmail/Calendar) — validation & auth-missing states', () => {
  beforeAll(() => {
    // No Gemini key anywhere, so key-dependent paths must fail honestly
    // instead of reaching Google. (Per-file worker: safe to mutate here.)
    delete process.env.GEMINI_API_KEY;
    delete process.env.AI_MASTER_KEY;
    delete process.env.GOOGLE_API_KEY;
    delete process.env.API_KEY;
  });

  // ------------------------------------------------------------------
  // Video input validation (pure, no network)
  // ------------------------------------------------------------------
  it('video validator rejects a missing prompt', () => {
    expect(validateVideoGenerateInput({})).toMatchObject({ ok: false });
    expect(validateVideoGenerateInput({ prompt: '   ' })).toMatchObject({ ok: false });
  });

  it('video validator rejects a prompt over 1000 chars', () => {
    expect(validateVideoGenerateInput({ prompt: 'x'.repeat(1001) })).toMatchObject({
      ok: false,
    });
  });

  it('video validator accepts only the SDK-documented Veo model', () => {
    expect(
      validateVideoGenerateInput({ prompt: 'a cat', model: 'veo-3.0-generate-001' })
    ).toMatchObject({ ok: false });
    const good = validateVideoGenerateInput({ prompt: 'a cat' });
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.input.model).toBe(VEO_DOCUMENTED_MODEL);
    expect(VEO_DOCUMENTED_MODEL).toBe('veo-2.0-generate-001');
  });

  it('video validator rejects bad aspect ratio / duration / resolution', () => {
    expect(validateVideoGenerateInput({ prompt: 'a cat', aspectRatio: '1:1' })).toMatchObject({
      ok: false,
    });
    expect(validateVideoGenerateInput({ prompt: 'a cat', durationSeconds: 30 })).toMatchObject({
      ok: false,
    });
    expect(validateVideoGenerateInput({ prompt: 'a cat', resolution: '4K' })).toMatchObject({
      ok: false,
    });
    const good = validateVideoGenerateInput({
      prompt: 'a cat',
      aspectRatio: '9:16',
      durationSeconds: 5,
      resolution: '720p',
    });
    expect(good.ok).toBe(true);
  });

  it('video operation-name validator only accepts Veo operation resource names', () => {
    expect(validateVideoOperationName('')).toMatchObject({ ok: false });
    expect(validateVideoOperationName('https://evil.example/operations/1')).toMatchObject({
      ok: false,
    });
    expect(
      validateVideoOperationName('models/veo-2.0-generate-001/operations/abc123')
    ).toMatchObject({ ok: true });
  });

  it('video download validator only allows Google video file URLs', () => {
    expect(validateVideoDownloadUri('')).toMatchObject({ ok: false });
    expect(validateVideoDownloadUri('https://example.com/video.mp4')).toMatchObject({
      ok: false,
    });
    expect(
      validateVideoDownloadUri('https://generativelanguage.googleapis.com/v1beta/files/abc:download?alt=media')
    ).toMatchObject({ ok: true });
  });

  // ------------------------------------------------------------------
  // Video HTTP: validation first, then honest missing-key error (no fake video)
  // ------------------------------------------------------------------
  it('POST /api/video/generate with no prompt returns 400', async () => {
    const { status, data } = await callApi('POST', '/api/video/generate', {});
    expect(status).toBe(400);
    expect(data.ok).toBe(false);
  });

  it('POST /api/video/generate with an unverified model returns 400 naming the only supported model', async () => {
    const { status, data } = await callApi('POST', '/api/video/generate', {
      prompt: 'a cat',
      model: 'veo-3.0-generate-001',
    });
    expect(status).toBe(400);
    expect(String(data.error)).toContain('veo-2.0-generate-001');
  });

  it('POST /api/video/generate with a valid prompt but no Gemini key returns 503 INTEGRATION_REQUIRED, never a fake video', async () => {
    const { status, data } = await callApi('POST', '/api/video/generate', {
      prompt: 'a neon hologram of a cat driving at top speed',
      aspectRatio: '16:9',
      durationSeconds: 8,
    });
    expect(status).toBe(503);
    expect(data.ok).toBe(false);
    expect(data.code).toBe('INTEGRATION_REQUIRED');
    expect(data).not.toHaveProperty('videoUri');
    expect(data).not.toHaveProperty('downloadUrl');
  });

  it('GET /api/video/status without an operation returns 400', async () => {
    const { status } = await callApi('GET', '/api/video/status');
    expect(status).toBe(400);
  });

  it('GET /api/video/status with a malformed operation returns 400', async () => {
    const { status } = await callApi('GET', '/api/video/status?operation=not-an-operation');
    expect(status).toBe(400);
  });

  it('GET /api/video/status with a well-formed operation but no key returns 503', async () => {
    const { status, data } = await callApi(
      'GET',
      '/api/video/status?operation=models%2Fveo-2.0-generate-001%2Foperations%2Fabc123'
    );
    expect(status).toBe(503);
    expect(data.code).toBe('INTEGRATION_REQUIRED');
  });

  it('GET /api/video/download rejects non-Google URLs (SSRF guard) and missing key', async () => {
    const bad = await callApi(
      'GET',
      '/api/video/download?uri=https%3A%2F%2Fexample.com%2Fvideo.mp4'
    );
    expect(bad.status).toBe(400);
    const noKey = await callApi(
      'GET',
      '/api/video/download?uri=https%3A%2F%2Fgenerativelanguage.googleapis.com%2Fv1beta%2Ffiles%2Fabc%3Adownload%3Falt%3Dmedia'
    );
    expect(noKey.status).toBe(503);
  });

  // ------------------------------------------------------------------
  // Google: scope truth + validators (pure, no network)
  // ------------------------------------------------------------------
  it('missingGoogleScopes reports both Gmail and Calendar scopes when none are granted', () => {
    const missing = missingGoogleScopes([
      'https://www.googleapis.com/auth/drive.readonly',
    ]);
    expect(missing).toContain(GOOGLE_GMAIL_SCOPE);
    expect(missing).toContain(GOOGLE_CALENDAR_SCOPE);
    expect(missingGoogleScopes([GOOGLE_GMAIL_SCOPE, GOOGLE_CALENDAR_SCOPE])).toEqual([]);
  });

  it('Gmail search validator clamps maxResults to 1..20 and caps query length', () => {
    expect(validateGmailSearchInput({ maxResults: '99' })).toMatchObject({ ok: false });
    expect(validateGmailSearchInput({ maxResults: '0' })).toMatchObject({ ok: false });
    expect(validateGmailSearchInput({ q: 'x'.repeat(501) })).toMatchObject({ ok: false });
    expect(validateGmailSearchInput({ q: 'from:a@b.com', maxResults: '5' })).toMatchObject({
      ok: true,
      q: 'from:a@b.com',
      maxResults: 5,
    });
  });

  it('message id validator rejects path-traversal-looking ids', () => {
    expect(validateMessageId('')).toMatchObject({ ok: false });
    expect(validateMessageId('../../etc/passwd')).toMatchObject({ ok: false });
    expect(validateMessageId('18c123abc456')).toMatchObject({ ok: true });
  });

  it('calendar event validator requires title, valid ISO dates, end after start', () => {
    expect(validateCalendarEventInput({})).toMatchObject({ ok: false });
    expect(
      validateCalendarEventInput({
        summary: 'Call',
        start: 'not-a-date',
        end: '2026-12-01T10:00:00Z',
      })
    ).toMatchObject({ ok: false });
    expect(
      validateCalendarEventInput({
        summary: 'Call',
        start: '2026-12-01T11:00:00Z',
        end: '2026-12-01T10:00:00Z',
      })
    ).toMatchObject({ ok: false });
    const good = validateCalendarEventInput({
      summary: 'Call',
      start: '2026-12-01T10:00:00Z',
      end: '2026-12-01T11:00:00Z',
    });
    expect(good.ok).toBe(true);
  });

  it('parseGmailMessage extracts headers and decodes the text/plain body', () => {
    const bodyText = 'Hello from Gmail';
    const encoded = Buffer.from(bodyText, 'utf-8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const parsed = parseGmailMessage({
      id: 'msg1',
      threadId: 't1',
      snippet: 'Hello',
      payload: {
        headers: [
          { name: 'From', value: 'a@example.com' },
          { name: 'Subject', value: 'Hi' },
          { name: 'Date', value: 'Mon, 30 Nov 2026 10:00:00 +0000' },
        ],
        mimeType: 'multipart/alternative',
        parts: [
          { mimeType: 'text/plain', body: { data: encoded } },
          { mimeType: 'text/html', body: { data: 'aGVsbG8=' } },
        ],
      },
    });
    expect(parsed.from).toBe('a@example.com');
    expect(parsed.subject).toBe('Hi');
    expect(parsed.bodyText).toBe(bodyText);
  });

  // ------------------------------------------------------------------
  // Google HTTP: no stored token → honest not-connected states, no network
  // ------------------------------------------------------------------
  it('GET /api/google/status with no token reports not connected with both scopes missing', async () => {
    const { status, data } = await callApi('GET', '/api/google/status');
    expect(status).toBe(200);
    expect(data.connected).toBe(false);
    expect(data.requiresReauth).toBe(true);
    expect(data.missingScopes as string[]).toContain(GOOGLE_GMAIL_SCOPE);
    expect(data.missingScopes as string[]).toContain(GOOGLE_CALENDAR_SCOPE);
  });

  it('GET /api/google/gmail/search with no token returns 401 GOOGLE_NOT_CONNECTED', async () => {
    const { status, data } = await callApi('GET', '/api/google/gmail/search?q=test');
    expect(status).toBe(401);
    expect(data.code).toBe('GOOGLE_NOT_CONNECTED');
    expect(data.requiresReauth).toBe(true);
    expect(data).not.toHaveProperty('messages');
  });

  it('GET /api/google/gmail/messages/:id with no token returns 401', async () => {
    const { status, data } = await callApi('GET', '/api/google/gmail/messages/abc123');
    expect(status).toBe(401);
    expect(data.code).toBe('GOOGLE_NOT_CONNECTED');
  });

  it('GET /api/google/calendar/events with no token returns 401', async () => {
    const { status, data } = await callApi('GET', '/api/google/calendar/events');
    expect(status).toBe(401);
    expect(data.code).toBe('GOOGLE_NOT_CONNECTED');
  });

  it('POST /api/google/calendar/events with no token returns 401, never a fake event', async () => {
    const { status, data } = await callApi('POST', '/api/google/calendar/events', {
      summary: 'Test event',
      start: '2026-12-01T10:00:00Z',
      end: '2026-12-01T11:00:00Z',
    });
    expect(status).toBe(401);
    expect(data.code).toBe('GOOGLE_NOT_CONNECTED');
    expect(data).not.toHaveProperty('event');
  });
});
