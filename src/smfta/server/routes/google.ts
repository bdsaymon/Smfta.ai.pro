import { Router, Request, Response } from '../runtime/express';
import { resolveProviderToken } from './oauth';
import { redactSecrets } from '../engine/security';

export const googleRouter = Router();

/**
 * Gmail + Calendar over the user's stored Google OAuth access token.
 *
 * VERIFIED against the existing codebase (src/smfta/server/routes/oauth.ts):
 * - Google OAuth exists with encrypted token storage: access token under
 *   `oauth_google` and refresh token under `oauth_refresh_google`
 *   (getSharedStorage().storeEncryptedKey / getDecryptedKey), token exchange
 *   via https://oauth2.googleapis.com/token, and a refresh endpoint
 *   POST /api/oauth/refresh for provider 'google'.
 * - BUT the scopes the existing connect flow requests (OAUTH_MINIMAL_SCOPES.google)
 *   are Drive / Docs / Sheets / userinfo only — NO Gmail, NO Calendar.
 *   Gmail/Calendar therefore need NEW scopes (below). The scope list in
 *   oauth.ts was extended with these two scopes so the normal Connect flow
 *   requests them; anyone who connected BEFORE that change must reconnect
 *   (the flow already uses prompt=consent + include_granted_scopes=true).
 * - Token expiry is NOT stored alongside the token; a 401 from Google means
 *   the access token expired. These routes return 401 + requiresReauth
 *   instead of silently failing, and the client can call
 *   POST /api/oauth/refresh first (it needs a stored refresh token, which
 *   only exists when the code flow ran with access_type=offline).
 *
 * No tokens or endpoints are invented here: Gmail v1 and Calendar v3 REST
 * endpoints below are Google's public APIs.
 */
export const GOOGLE_GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
export const GOOGLE_WORKSPACE_EXTRA_SCOPES = [GOOGLE_GMAIL_SCOPE, GOOGLE_CALENDAR_SCOPE];

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1';
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const TOKENINFO_API = 'https://oauth2.googleapis.com/tokeninfo';

export interface GoogleStatusResult {
  connected: boolean;
  account?: string;
  grantedScopes: string[];
  missingScopes: string[];
  requiresReauth: boolean;
  requiresConsent: boolean;
}

export function missingGoogleScopes(granted: string[]): string[] {
  return GOOGLE_WORKSPACE_EXTRA_SCOPES.filter((s) => !granted.includes(s));
}

function resolveGoogleToken(req: Request): string {
  return resolveProviderToken('google', req.userId || 'anonymous');
}

async function fetchGoogle(
  token: string,
  url: string,
  init?: RequestInit
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { raw: text.slice(0, 500) };
  }
  return { status: res.status, data };
}

function googleErrorBody(status: number, data: Record<string, unknown>): {
  status: number;
  body: Record<string, unknown>;
} {
  const err = (data.error || {}) as Record<string, unknown>;
  const message = typeof err.message === 'string' ? err.message : '';
  const redacted = redactSecrets(message).slice(0, 400);
  if (status === 401) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'GOOGLE_TOKEN_EXPIRED',
        requiresReauth: true,
        error: 'Google access token is expired or invalid. Reconnect Google (or refresh the token) and retry.',
      },
    };
  }
  if (status === 403) {
    const needsScope =
      /insufficient|scope|permission/i.test(redacted) ||
      err.status === 'PERMISSION_DENIED';
    return {
      status: 403,
      body: {
        ok: false,
        code: needsScope ? 'GOOGLE_INSUFFICIENT_SCOPE' : 'GOOGLE_FORBIDDEN',
        requiresConsent: needsScope,
        missingScopes: needsScope ? GOOGLE_WORKSPACE_EXTRA_SCOPES : undefined,
        error: needsScope
          ? 'The connected Google account did not approve Gmail / Calendar access. Reconnect Google and approve the Gmail and Calendar permissions.'
          : redacted || 'Google refused the request (HTTP 403).',
      },
    };
  }
  return {
    status: status >= 400 ? status : 502,
    body: {
      ok: false,
      code: 'GOOGLE_API_ERROR',
      error: redacted || `Google API returned HTTP ${status}.`,
    },
  };
}

function requireGoogleToken(req: Request, res: Response): string | null {
  const token = resolveGoogleToken(req);
  if (!token) {
    res.status(401).json({
      ok: false,
      code: 'GOOGLE_NOT_CONNECTED',
      requiresReauth: true,
      error: 'Google is not connected. Connect Google first (Settings → Connections → Google), then retry.',
    });
    return null;
  }
  return token;
}

// ---------------------------------------------------------------------------
// Validation helpers (exported for unit tests)
// ---------------------------------------------------------------------------

export function validateGmailSearchInput(
  query: Record<string, unknown>
): { ok: true; q: string; maxResults: number } | { ok: false; error: string } {
  const q = typeof query.q === 'string' ? query.q.trim() : '';
  if (q.length > 500) return { ok: false, error: 'Search query must be at most 500 characters.' };
  const rawMax = query.maxResults;
  const maxResults =
    typeof rawMax === 'string' && rawMax.trim() !== ''
      ? Number(rawMax)
      : typeof rawMax === 'number'
        ? rawMax
        : 10;
  if (!Number.isFinite(maxResults) || maxResults < 1 || maxResults > 20) {
    return { ok: false, error: 'maxResults must be between 1 and 20.' };
  }
  return { ok: true, q, maxResults: Math.round(maxResults) };
}

export function validateMessageId(
  raw: unknown
): { ok: true; id: string } | { ok: false; error: string } {
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!id) return { ok: false, error: 'Message id is required.' };
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return { ok: false, error: 'Invalid message id.' };
  }
  return { ok: true, id };
}

export interface CalendarEventInput {
  summary: string;
  start: string;
  end: string;
  description?: string;
  location?: string;
  timeZone?: string;
}

export function validateCalendarEventInput(
  body: unknown
): { ok: true; input: CalendarEventInput } | { ok: false; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const summary = typeof b.summary === 'string' ? b.summary.trim() : '';
  if (!summary) return { ok: false, error: 'Event title (summary) is required.' };
  if (summary.length > 250) {
    return { ok: false, error: 'Event title must be at most 250 characters.' };
  }
  const start = typeof b.start === 'string' ? b.start.trim() : '';
  const end = typeof b.end === 'string' ? b.end.trim() : '';
  if (!start || !end) {
    return { ok: false, error: 'Event start and end date-times are required (ISO 8601).' };
  }
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { ok: false, error: 'Start and end must be valid ISO 8601 date-times.' };
  }
  if (endMs <= startMs) {
    return { ok: false, error: 'Event end must be after start.' };
  }
  const description =
    typeof b.description === 'string' ? b.description.trim().slice(0, 2000) : undefined;
  const location =
    typeof b.location === 'string' ? b.location.trim().slice(0, 250) : undefined;
  const timeZone =
    typeof b.timeZone === 'string' && b.timeZone.trim()
      ? b.timeZone.trim().slice(0, 80)
      : undefined;
  return {
    ok: true,
    input: {
      summary,
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
      ...(description ? { description } : {}),
      ...(location ? { location } : {}),
      ...(timeZone ? { timeZone } : {}),
    },
  };
}

function decodeBase64Url(data: string): string {
  try {
    const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    return Buffer.from(padded, 'base64').toString('utf-8');
  } catch {
    return '';
  }
}

interface GmailHeader {
  name?: string;
  value?: string;
}

function headerValue(headers: GmailHeader[] | undefined, name: string): string {
  const found = (headers || []).find(
    (h) => String(h.name || '').toLowerCase() === name.toLowerCase()
  );
  return typeof found?.value === 'string' ? found.value : '';
}

interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
}

function extractPlainTextBody(part: GmailPart | undefined): string {
  if (!part) return '';
  if (part.mimeType === 'text/plain' && part.body?.data) {
    return decodeBase64Url(part.body.data);
  }
  if (Array.isArray(part.parts)) {
    for (const sub of part.parts) {
      const text = extractPlainTextBody(sub);
      if (text) return text;
    }
  }
  return '';
}

/** Parses a Gmail message.get response into the small, safe shape we return. */
export function parseGmailMessage(data: Record<string, unknown>): {
  id: string;
  threadId: string;
  snippet: string;
  from: string;
  subject: string;
  date: string;
  bodyText: string;
} {
  const payload = (data.payload || {}) as {
    headers?: GmailHeader[];
    parts?: GmailPart[];
    mimeType?: string;
    body?: { data?: string };
  };
  const headers = payload.headers || [];
  const bodyText = extractPlainTextBody(payload as GmailPart).slice(0, 20000);
  return {
    id: typeof data.id === 'string' ? data.id : '',
    threadId: typeof data.threadId === 'string' ? data.threadId : '',
    snippet: typeof data.snippet === 'string' ? data.snippet : '',
    from: headerValue(headers, 'From'),
    subject: headerValue(headers, 'Subject'),
    date: headerValue(headers, 'Date'),
    bodyText,
  };
}

// ---------------------------------------------------------------------------
// GET /api/google/status — connection + granted-scope truth (no fake ticks)
// ---------------------------------------------------------------------------
googleRouter.get('/api/google/status', async (req: Request, res: Response) => {
  const token = resolveGoogleToken(req);
  if (!token) {
    return res.json({
      ok: true,
      connected: false,
      grantedScopes: [],
      missingScopes: GOOGLE_WORKSPACE_EXTRA_SCOPES,
      requiresReauth: true,
      requiresConsent: true,
      message: 'Google is not connected. Connect Google first.',
    } satisfies GoogleStatusResult & { ok: boolean; message: string });
  }
  // Ask Google which scopes this token actually has (tokeninfo is the same
  // endpoint the existing oauth verify flow uses).
  try {
    const info = await fetch(
      `${TOKENINFO_API}?access_token=${encodeURIComponent(token)}`
    );
    if (!info.ok) {
      return res.json({
        ok: true,
        connected: false,
        grantedScopes: [],
        missingScopes: GOOGLE_WORKSPACE_EXTRA_SCOPES,
        requiresReauth: true,
        requiresConsent: false,
        message: 'Stored Google token was rejected by Google. Reconnect Google.',
      } satisfies GoogleStatusResult & { ok: boolean; message: string });
    }
    const data = (await info.json()) as { scope?: string; email?: string };
    const granted = String(data.scope || '')
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const missing = missingGoogleScopes(granted);
    return res.json({
      ok: true,
      connected: true,
      account: typeof data.email === 'string' ? data.email : undefined,
      grantedScopes: granted,
      missingScopes: missing,
      requiresReauth: false,
      requiresConsent: missing.length > 0,
      message:
        missing.length > 0
          ? 'Google is connected, but Gmail / Calendar permissions were not approved. Reconnect Google and approve them.'
          : 'Google connected with Gmail + Calendar access.',
    } satisfies GoogleStatusResult & { ok: boolean; message: string });
  } catch (err: unknown) {
    return res.status(502).json({
      ok: false,
      code: 'GOOGLE_STATUS_FAILED',
      error: redactSecrets(err instanceof Error ? err.message : 'Google status check failed'),
    });
  }
});

// ---------------------------------------------------------------------------
// GET /api/google/gmail/search?q=&maxResults= — search inbox
// ---------------------------------------------------------------------------
googleRouter.get('/api/google/gmail/search', async (req: Request, res: Response) => {
  const token = requireGoogleToken(req, res);
  if (!token) return;
  const validated = validateGmailSearchInput(req.query);
  if (!validated.ok) {
    return res.status(400).json({ ok: false, error: validated.error });
  }
  const listUrl = new URL(`${GMAIL_API}/users/me/messages`);
  if (validated.q) listUrl.searchParams.set('q', validated.q);
  listUrl.searchParams.set('maxResults', String(validated.maxResults));
  const { status, data } = await fetchGoogle(token, listUrl.toString());
  if (status !== 200) {
    const err = googleErrorBody(status, data);
    return res.status(err.status).json(err.body);
  }
  const items = Array.isArray(data.messages) ? data.messages : [];
  const messages: Array<Record<string, unknown>> = [];
  for (const item of items.slice(0, validated.maxResults)) {
    const id = (item as { id?: string }).id;
    if (!id) continue;
    const metaUrl = new URL(`${GMAIL_API}/users/me/messages/${encodeURIComponent(id)}`);
    metaUrl.searchParams.set('format', 'metadata');
    metaUrl.searchParams.append('metadataHeaders', 'From');
    metaUrl.searchParams.append('metadataHeaders', 'Subject');
    metaUrl.searchParams.append('metadataHeaders', 'Date');
    const one = await fetchGoogle(token, metaUrl.toString());
    if (one.status !== 200) continue;
    messages.push(parseGmailMessage(one.data));
  }
  return res.json({
    ok: true,
    resultSizeEstimate:
      typeof data.resultSizeEstimate === 'number' ? data.resultSizeEstimate : messages.length,
    messages,
  });
});

// ---------------------------------------------------------------------------
// GET /api/google/gmail/messages/:id — read one message
// ---------------------------------------------------------------------------
googleRouter.get('/api/google/gmail/messages/:id', async (req: Request, res: Response) => {
  const token = requireGoogleToken(req, res);
  if (!token) return;
  const validated = validateMessageId(req.params.id);
  if (!validated.ok) {
    return res.status(400).json({ ok: false, error: validated.error });
  }
  const url = `${GMAIL_API}/users/me/messages/${encodeURIComponent(validated.id)}?format=full`;
  const { status, data } = await fetchGoogle(token, url);
  if (status !== 200) {
    const err = googleErrorBody(status, data);
    return res.status(err.status).json(err.body);
  }
  return res.json({ ok: true, message: parseGmailMessage(data) });
});

// ---------------------------------------------------------------------------
// GET /api/google/calendar/events?timeMin=&maxResults= — upcoming events
// ---------------------------------------------------------------------------
googleRouter.get('/api/google/calendar/events', async (req: Request, res: Response) => {
  const token = requireGoogleToken(req, res);
  if (!token) return;
  const rawMax = req.query.maxResults;
  const maxResults =
    typeof rawMax === 'string' && rawMax.trim() !== '' ? Number(rawMax) : 10;
  if (!Number.isFinite(maxResults) || maxResults < 1 || maxResults > 50) {
    return res.status(400).json({ ok: false, error: 'maxResults must be between 1 and 50.' });
  }
  const timeMinRaw = typeof req.query.timeMin === 'string' ? req.query.timeMin.trim() : '';
  let timeMin = new Date().toISOString();
  if (timeMinRaw) {
    const parsed = Date.parse(timeMinRaw);
    if (!Number.isFinite(parsed)) {
      return res.status(400).json({ ok: false, error: 'timeMin must be a valid ISO 8601 date-time.' });
    }
    timeMin = new Date(parsed).toISOString();
  }
  const url = new URL(`${CALENDAR_API}/calendars/primary/events`);
  url.searchParams.set('timeMin', timeMin);
  url.searchParams.set('maxResults', String(Math.round(maxResults)));
  url.searchParams.set('singleEvents', 'true');
  url.searchParams.set('orderBy', 'startTime');
  const { status, data } = await fetchGoogle(token, url.toString());
  if (status !== 200) {
    const err = googleErrorBody(status, data);
    return res.status(err.status).json(err.body);
  }
  const items = Array.isArray(data.items) ? data.items : [];
  const events = items.map((item) => {
    const e = item as Record<string, unknown>;
    const start = (e.start || {}) as Record<string, unknown>;
    const end = (e.end || {}) as Record<string, unknown>;
    return {
      id: typeof e.id === 'string' ? e.id : '',
      summary: typeof e.summary === 'string' ? e.summary : '(no title)',
      start: start.dateTime || start.date || '',
      end: end.dateTime || end.date || '',
      location: typeof e.location === 'string' ? e.location : '',
      htmlLink: typeof e.htmlLink === 'string' ? e.htmlLink : '',
      status: typeof e.status === 'string' ? e.status : '',
    };
  });
  return res.json({ ok: true, events });
});

// ---------------------------------------------------------------------------
// POST /api/google/calendar/events — create an event on the primary calendar
// ---------------------------------------------------------------------------
googleRouter.post('/api/google/calendar/events', async (req: Request, res: Response) => {
  const token = requireGoogleToken(req, res);
  if (!token) return;
  const validated = validateCalendarEventInput(req.body);
  if (!validated.ok) {
    return res.status(400).json({ ok: false, error: validated.error });
  }
  const { summary, start, end, description, location, timeZone } = validated.input;
  const { status, data } = await fetchGoogle(
    token,
    `${CALENDAR_API}/calendars/primary/events`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        summary,
        ...(description ? { description } : {}),
        ...(location ? { location } : {}),
        start: { dateTime: start, ...(timeZone ? { timeZone } : {}) },
        end: { dateTime: end, ...(timeZone ? { timeZone } : {}) },
      }),
    }
  );
  if (status !== 200 && status !== 201) {
    const err = googleErrorBody(status, data);
    return res.status(err.status).json(err.body);
  }
  return res.status(201).json({
    ok: true,
    event: {
      id: typeof data.id === 'string' ? data.id : '',
      summary: typeof data.summary === 'string' ? data.summary : summary,
      htmlLink: typeof data.htmlLink === 'string' ? data.htmlLink : '',
    },
  });
});
