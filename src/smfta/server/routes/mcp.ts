import { Router, Request, Response } from '../runtime/express';
import { verifyConnectionTargetSafe } from '../engine/config';
import { timingSafeTokenEqual } from '../engine/security';
import { DEFAULT_PROVIDER_REGISTRY } from '../engine/defaults';
import { classifyMcpTransport } from '../../src/utils/mcpClient';
import { callBackendEngine, sanitizeErrorMsg } from '../aiClient';
import { GEMINI_TEXT_MODELS } from '../services/geminiService';
import { APP_VERSION } from '../../src/version';
import type { McpServerConfig } from '../../src/types';

export const mcpRouter = Router();

function buildAuthHeaders(body: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  const authType = String(body.authType || 'none');
  const authSecret = String(body.authSecret || '').trim();
  const authHeaderName = String(body.authHeaderName || 'X-API-Key').trim();
  if (!authSecret) return headers;
  if (authType === 'bearer') {
    headers['Authorization'] = `Bearer ${authSecret}`;
  } else if (authType === 'header' && /^[A-Za-z0-9-]+$/.test(authHeaderName)) {
    headers[authHeaderName] = authSecret;
  }
  return headers;
}

async function parseMcpResponseBody(res: globalThis.Response): Promise<Record<string, unknown>> {
  const contentType = res.headers.get('content-type') || '';
  const text = await res.text();
  if (contentType.includes('text/event-stream') || text.trimStart().startsWith('data:') || text.trimStart().startsWith('event:')) {
    const lines = text.split('\n');
    for (const line of lines) {
      if (line.startsWith('data:')) {
        const jsonPart = line.slice(5).trim();
        if (jsonPart && jsonPart !== '[DONE]') {
          try {
            return JSON.parse(jsonPart) as Record<string, unknown>;
          } catch {
            // keep scanning lines
          }
        }
      }
    }
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { rawText: text.slice(0, 400) };
  }
}

/**
 * POST /api/mcp/test
 * Probes an HTTP/SSE MCP server via real JSON-RPC 2.0 `initialize` + `tools/list`.
 * Explicitly rejects `stdio` commands with EDGE_STDIO_UNSUPPORTED on Cloudflare Workers.
 */
mcpRouter.post('/mcp/test', async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const urlOrCommand = String(body.urlOrCommand || '').trim();
  const declaredTransport = body.transport === 'sse' || body.transport === 'stdio' || body.transport === 'http'
    ? body.transport
    : undefined;

  if (!urlOrCommand) {
    return res.status(400).json({
      ok: false,
      errorCode: 'MISSING_ENDPOINT',
      message: 'MCP server URL or command is required.',
    });
  }

  const analysis = classifyMcpTransport(urlOrCommand, declaredTransport);
  if (!analysis.edgeSupported) {
    return res.status(400).json({
      ok: false,
      errorCode: 'EDGE_STDIO_UNSUPPORTED',
      message: analysis.reason || 'Local stdio MCP processes cannot run on Cloudflare Workers edge runtime.',
    });
  }

  const ssrf = await verifyConnectionTargetSafe(urlOrCommand, {
    isCustomProvider: true,
    allowInsecureLocalhost: process.env.ALLOW_INSECURE_LOCALHOST === 'true',
  });
  if (!ssrf.safe) {
    return res.status(400).json({
      ok: false,
      errorCode: 'SSRF_BLOCKED',
      message: `Blocked target URL: ${ssrf.reason || 'unsafe destination'}`,
    });
  }

  const startedAt = Date.now();
  const headers = buildAuthHeaders(body);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);

  try {
    const initRes = await fetch(urlOrCommand, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'smfta-ai-pro', version: '20.0.0' },
        },
      }),
      signal: ctrl.signal,
    });

    const latencyMs = Math.max(1, Date.now() - startedAt);
    const sessionHeader = initRes.headers.get('mcp-session-id');
    const nextHeaders = sessionHeader ? { ...headers, 'Mcp-Session-Id': sessionHeader } : headers;

    if (!initRes.ok) {
      const errBody = await initRes.text().catch(() => '');
      return res.status(502).json({
        ok: false,
        errorCode: `HTTP_${initRes.status}`,
        latencyMs,
        message: `MCP initialize failed (HTTP ${initRes.status}): ${errBody.slice(0, 160) || initRes.statusText}`,
      });
    }

    const initJson = await parseMcpResponseBody(initRes);
    const initResult = (initJson.result || {}) as Record<string, unknown>;
    const serverInfo = (initResult.serverInfo || {}) as { name?: string; version?: string };

    // Notify initialized (best-effort per MCP spec)
    await fetch(urlOrCommand, {
      method: 'POST',
      headers: nextHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      signal: ctrl.signal,
    }).catch(() => {});

    // Query tools/list
    let tools: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }> = [];
    const toolsRes = await fetch(urlOrCommand, {
      method: 'POST',
      headers: nextHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      signal: ctrl.signal,
    }).catch(() => null);

    if (toolsRes && toolsRes.ok) {
      const toolsJson = await parseMcpResponseBody(toolsRes);
      const rawTools = (toolsJson.result as { tools?: unknown[] } | undefined)?.tools;
      if (Array.isArray(rawTools)) {
        tools = rawTools
          .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object' && 'name' in t))
          .slice(0, 50)
          .map((t) => ({
            name: String(t.name),
            description: typeof t.description === 'string' ? t.description.slice(0, 200) : undefined,
            inputSchema:
              t.inputSchema && typeof t.inputSchema === 'object'
                ? (t.inputSchema as Record<string, unknown>)
                : undefined,
          }));
      }
    }

    return res.json({
      ok: true,
      latencyMs,
      serverInfo,
      tools,
      message: `Connected to ${serverInfo.name || 'MCP Server'} (${latencyMs}ms) · ${tools.length} tool(s) discovered.`,
    });
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    return res.status(502).json({
      ok: false,
      errorCode: 'MCP_CONNECTION_ERROR',
      latencyMs,
      message: sanitizeErrorMsg(err),
    });
  } finally {
    clearTimeout(timer);
  }
});

/**
 * POST /api/mcp/call-tool
 * Invokes a discovered tool on an HTTP/SSE MCP endpoint via JSON-RPC `tools/call`.
 */
mcpRouter.post('/mcp/call-tool', async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const urlOrCommand = String(body.urlOrCommand || '').trim();
  const toolName = String(body.toolName || '').trim();
  const toolArgs =
    body.arguments && typeof body.arguments === 'object'
      ? (body.arguments as Record<string, unknown>)
      : {};

  if (!urlOrCommand || !toolName) {
    return res.status(400).json({ ok: false, error: 'urlOrCommand and toolName are required' });
  }
  const analysis = classifyMcpTransport(urlOrCommand, body.transport as 'http' | 'sse' | 'stdio');
  if (!analysis.edgeSupported) {
    return res.status(400).json({ ok: false, errorCode: 'EDGE_STDIO_UNSUPPORTED', error: analysis.reason });
  }
  const ssrf = await verifyConnectionTargetSafe(urlOrCommand, {
    isCustomProvider: true,
    allowInsecureLocalhost: process.env.ALLOW_INSECURE_LOCALHOST === 'true',
  });
  if (!ssrf.safe) {
    return res.status(400).json({ ok: false, error: ssrf.reason || 'Blocked target URL' });
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const headers = buildAuthHeaders(body);
    const rpcRes = await fetch(urlOrCommand, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: { name: toolName, arguments: toolArgs },
      }),
      signal: ctrl.signal,
    });
    const parsed = await parseMcpResponseBody(rpcRes);
    if (!rpcRes.ok || parsed.error) {
      return res.status(502).json({
        ok: false,
        error: parsed.error ? JSON.stringify(parsed.error) : `HTTP ${rpcRes.status}`,
      });
    }
    return res.json({ ok: true, result: parsed.result ?? parsed });
  } catch (err) {
    return res.status(502).json({ ok: false, error: sanitizeErrorMsg(err) });
  } finally {
    clearTimeout(timer);
  }
});

/* ==========================================================================
 * Round 2 — client-side aggregation + SMFTA-as-MCP-server.
 *
 * Client side (SMFTA connects OUT): /mcp/servers, /mcp/tools, /mcp/call.
 * Settings live client-side, so these endpoints take the server list in the
 * request body — the server keeps no copy and never logs auth secrets.
 * Server side (others connect IN): POST /mcp is a JSON-RPC 2.0 MCP server.
 * ========================================================================== */

type RemoteServerInput = {
  name: string;
  url: string;
  transport: 'http' | 'sse';
  authType: 'none' | 'bearer' | 'header';
  authSecret: string;
  authHeaderName: string;
};

function normalizeRemoteServer(raw: unknown): RemoteServerInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const url = String(obj.urlOrCommand || obj.url || '').trim();
  if (!url) return null;
  const transport = obj.transport === 'sse' ? 'sse' : 'http';
  const authType =
    obj.authType === 'bearer' || obj.authType === 'header' ? obj.authType : 'none';
  return {
    name: String(obj.name || url).slice(0, 120),
    url,
    transport,
    authType,
    authSecret: String(obj.authSecret || ''),
    authHeaderName: String(obj.authHeaderName || 'X-API-Key').trim() || 'X-API-Key',
  };
}

function collectRemoteServers(body: Record<string, unknown>): RemoteServerInput[] {
  if (Array.isArray(body.servers)) {
    return body.servers
      .map(normalizeRemoteServer)
      .filter((s): s is RemoteServerInput => s !== null)
      .slice(0, 20);
  }
  const single = normalizeRemoteServer(body);
  return single ? [single] : [];
}

async function assertRemoteTargetSafe(
  url: string
): Promise<{ safe: true } | { safe: false; reason: string }> {
  const ssrf = await verifyConnectionTargetSafe(url, {
    isCustomProvider: true,
    allowInsecureLocalhost: process.env.ALLOW_INSECURE_LOCALHOST === 'true',
  });
  if (!ssrf.safe) return { safe: false, reason: ssrf.reason || 'unsafe destination' };
  return { safe: true };
}

/** initialize + notifications/initialized, returning headers for later calls (Mcp-Session-Id). */
async function mcpInitialize(
  server: RemoteServerInput,
  signal: AbortSignal
): Promise<{ headers: Record<string, string>; serverInfo: { name?: string; version?: string } }> {
  const headers = buildAuthHeaders({
    authType: server.authType,
    authSecret: server.authSecret,
    authHeaderName: server.authHeaderName,
  });
  const initRes = await fetch(server.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'smfta-ai-pro', version: APP_VERSION },
      },
    }),
    signal,
  });
  if (!initRes.ok) {
    const errBody = await initRes.text().catch(() => '');
    throw new Error(
      `MCP initialize failed (HTTP ${initRes.status}): ${errBody.slice(0, 160) || initRes.statusText}`
    );
  }
  const sessionHeader = initRes.headers.get('mcp-session-id');
  const nextHeaders = sessionHeader ? { ...headers, 'Mcp-Session-Id': sessionHeader } : headers;
  const initJson = await parseMcpResponseBody(initRes);
  if (initJson.error) throw new Error(`MCP initialize error: ${JSON.stringify(initJson.error).slice(0, 200)}`);
  const initResult = (initJson.result || {}) as Record<string, unknown>;
  const serverInfo = (initResult.serverInfo || {}) as { name?: string; version?: string };
  // Best-effort notification per MCP spec; a failure here must not fail the probe.
  await fetch(server.url, {
    method: 'POST',
    headers: nextHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    signal,
  }).catch(() => {});
  return { headers: nextHeaders, serverInfo };
}

async function mcpCallMethod(
  server: RemoteServerInput,
  headers: Record<string, string>,
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  const rpcRes = await fetch(server.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
    signal,
  });
  const parsed = await parseMcpResponseBody(rpcRes);
  if (!rpcRes.ok) throw new Error(`MCP ${method} failed (HTTP ${rpcRes.status})`);
  if (parsed.error) throw new Error(`MCP ${method} error: ${JSON.stringify(parsed.error).slice(0, 300)}`);
  return (parsed.result || {}) as Record<string, unknown>;
}

function toToolList(result: Record<string, unknown>): Array<{
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}> {
  const rawTools = (result as { tools?: unknown[] }).tools;
  if (!Array.isArray(rawTools)) return [];
  return rawTools
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object' && 'name' in t))
    .slice(0, 50)
    .map((t) => ({
      name: String(t.name),
      description: typeof t.description === 'string' ? t.description.slice(0, 200) : undefined,
      inputSchema:
        t.inputSchema && typeof t.inputSchema === 'object'
          ? (t.inputSchema as Record<string, unknown>)
          : undefined,
    }));
}

async function probeRemoteServer(server: RemoteServerInput): Promise<{
  name: string;
  url: string;
  transport: 'http' | 'sse';
  ok: boolean;
  latencyMs: number;
  serverInfo?: { name?: string; version?: string };
  tools: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
  error?: string;
  errorCode?: string;
}> {
  const startedAt = Date.now();
  const latencyMs = () => Math.max(1, Date.now() - startedAt);
  const analysis = classifyMcpTransport(server.url, server.transport);
  if (!analysis.edgeSupported) {
    return {
      name: server.name, url: server.url, transport: server.transport,
      ok: false, latencyMs: latencyMs(), tools: [],
      error: analysis.reason || 'stdio transport is not supported on edge',
      errorCode: 'EDGE_STDIO_UNSUPPORTED',
    };
  }
  const safe = await assertRemoteTargetSafe(server.url);
  if (!safe.safe) {
    return {
      name: server.name, url: server.url, transport: server.transport,
      ok: false, latencyMs: latencyMs(), tools: [],
      error: `Blocked target URL: ${safe.reason}`,
      errorCode: 'SSRF_BLOCKED',
    };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const { headers, serverInfo } = await mcpInitialize(server, ctrl.signal);
    const result = await mcpCallMethod(server, headers, 'tools/list', {}, ctrl.signal).catch(() => ({}));
    return {
      name: server.name, url: server.url, transport: server.transport,
      ok: true, latencyMs: latencyMs(), serverInfo, tools: toToolList(result),
    };
  } catch (err) {
    return {
      name: server.name, url: server.url, transport: server.transport,
      ok: false, latencyMs: latencyMs(), tools: [],
      error: sanitizeErrorMsg(err),
      errorCode: 'MCP_CONNECTION_ERROR',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * POST /api/mcp/servers
 * Lists configured servers (sent in the body — settings live client-side)
 * with a best-effort live probe per server. Per-server failures are reported
 * in the response, never hidden; the overall call still returns 200.
 */
mcpRouter.post('/mcp/servers', async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const servers = collectRemoteServers(body);
  if (servers.length === 0) {
    return res.status(400).json({
      ok: false,
      errorCode: 'MISSING_SERVERS',
      message: 'Provide { servers: [{ name, url, transport, authType, authSecret?, authHeaderName? }] }.',
    });
  }
  const results = await Promise.all(servers.map((s) => probeRemoteServer(s)));
  return res.json({ ok: true, checkedAt: new Date().toISOString(), servers: results });
});

/**
 * POST /api/mcp/tools
 * Aggregates tools/list across the servers given in the body.
 * (POST, not GET: a server list does not fit cleanly in a query string.)
 * Per-server errors are reported inline, never hidden.
 */
mcpRouter.post('/mcp/tools', async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const servers = collectRemoteServers(body);
  if (servers.length === 0) {
    return res.status(400).json({
      ok: false,
      errorCode: 'MISSING_SERVERS',
      message: 'Provide { servers: [{ name, url, transport, authType, authSecret?, authHeaderName? }] }.',
    });
  }
  const results = await Promise.all(servers.map((s) => probeRemoteServer(s)));
  const totalTools = results.reduce((n, r) => n + r.tools.length, 0);
  return res.json({
    ok: true,
    totalTools,
    servers: results.map((r) => ({
      name: r.name,
      url: r.url,
      transport: r.transport,
      ok: r.ok,
      latencyMs: r.latencyMs,
      serverInfo: r.serverInfo,
      tools: r.tools,
      error: r.error,
      errorCode: r.errorCode,
    })),
  });
});

/**
 * POST /api/mcp/call
 * Calls one tool on a connected MCP server via JSON-RPC 2.0 tools/call.
 * Accepts { url | urlOrCommand, toolName | name, arguments | args, ...auth }.
 * (The older /mcp/call-tool endpoint with urlOrCommand + toolName still works.)
 */
mcpRouter.post('/mcp/call', async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const server = normalizeRemoteServer(body);
  const toolName = String(body.toolName || body.name || '').trim();
  const toolArgs =
    body.arguments && typeof body.arguments === 'object'
      ? (body.arguments as Record<string, unknown>)
      : body.args && typeof body.args === 'object'
        ? (body.args as Record<string, unknown>)
        : {};
  if (!server || !toolName) {
    return res.status(400).json({
      ok: false,
      errorCode: 'MISSING_PARAMS',
      message: 'url (or urlOrCommand) and toolName are required.',
    });
  }
  const analysis = classifyMcpTransport(server.url, server.transport);
  if (!analysis.edgeSupported) {
    return res.status(400).json({ ok: false, errorCode: 'EDGE_STDIO_UNSUPPORTED', error: analysis.reason });
  }
  const safe = await assertRemoteTargetSafe(server.url);
  if (!safe.safe) {
    return res.status(400).json({ ok: false, errorCode: 'SSRF_BLOCKED', error: safe.reason });
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const { headers } = await mcpInitialize(server, ctrl.signal);
    const result = await mcpCallMethod(
      server, headers, 'tools/call', { name: toolName, arguments: toolArgs }, ctrl.signal
    );
    return res.json({ ok: true, result });
  } catch (err) {
    return res.status(502).json({ ok: false, error: sanitizeErrorMsg(err) });
  } finally {
    clearTimeout(timer);
  }
});

/* --------------------------------------------------------------------------
 * SMFTA as an MCP server — POST /api/mcp (JSON-RPC 2.0)
 * Lets Claude Desktop / any MCP client call SMFTA tools over HTTP.
 * Auth: when AI_ADMIN_TOKEN is set, the caller must send it as
 * `Authorization: Bearer <token>` or `X-Admin-Token: <token>` (same pattern
 * as /ai/health in health.ts). When no token is configured the endpoint is
 * open — set AI_ADMIN_TOKEN on any public deployment. Secrets are never logged.
 * stdio is not supported on Vercel/edge — HTTP only.
 * -------------------------------------------------------------------------- */

const MCP_PROTOCOL_VERSION = '2024-11-05';

const SMFTA_MCP_TOOLS: Array<{
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}> = [
  {
    name: 'smfta_chat',
    description:
      'Ask SMFTA AI Pro anything. Returns a non-streaming text answer (Bengali + English).',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The user question or task.' },
        message: { type: 'string', description: 'Alias of prompt.' },
        model: { type: 'string', description: 'Optional preferred model id.' },
        systemInstruction: { type: 'string', description: 'Optional system instruction.' },
        maxTokens: { type: 'number', description: 'Optional output budget, 256–16384.' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'smfta_web_search',
    description:
      'Live web search (DuckDuckGo instant answer + Wikipedia, same sources as SMFTA chat grounding). Returns snippets and source URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'smfta_list_models',
    description: 'Lists the models SMFTA can use (Gemini catalog + provider registry).',
    inputSchema: { type: 'object', properties: {} },
  },
];

function listSmftaModels(): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const m of GEMINI_TEXT_MODELS) {
    out.push({
      id: m.id,
      provider: 'gemini',
      label: m.label,
      tier: m.tier,
      contextWindow: m.contextWindow,
      maxOutputTokens: m.maxOutputTokens,
    });
  }
  for (const p of DEFAULT_PROVIDER_REGISTRY) {
    for (const m of p.models || []) {
      if (out.some((o) => o.id === m.model_id)) continue;
      out.push({
        id: m.model_id,
        provider: p.provider_id,
        contextWindow: m.context_window,
        maxOutputTokens: m.max_output,
      });
    }
  }
  return out.slice(0, 100);
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

/**
 * Small live search mirroring routes/chat.ts fetchLiveWebSearchGrounding
 * (DuckDuckGo JSON + Wikipedia), kept local so this route does not import
 * the whole chat router. 2.5s budget, same as chat grounding.
 */
async function smftaMcpWebSearch(query: string): Promise<{ text: string; sources: Array<{ title: string; url: string }> }> {
  const cleanQ = query.replace(/\s+/g, ' ').trim().slice(0, 240);
  if (!cleanQ) return { text: '', sources: [] };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2_500);
  const snippets: string[] = [];
  const sources: Array<{ title: string; url: string }> = [];
  const seen = new Set<string>();
  const addSource = (title: string, url: string) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    sources.push({ title: decodeHtmlEntities(title || url).slice(0, 90), url });
  };
  try {
    const hasBengali = /[\u0980-\u09FF]/.test(cleanQ);
    const wikiLang = hasBengali ? 'bn' : 'en';
    await Promise.allSettled([
      (async () => {
        const res = await fetch(
          `https://api.duckduckgo.com/?q=${encodeURIComponent(cleanQ)}&format=json&no_html=1&skip_disambig=1`,
          { headers: { Accept: 'application/json' }, signal: ctrl.signal }
        );
        if (!res.ok) return;
        const data = (await res.json()) as Record<string, unknown>;
        const abstractText = decodeHtmlEntities(String(data.AbstractText || '')).trim();
        const abstractUrl = String(data.AbstractURL || '').trim();
        const heading = decodeHtmlEntities(String(data.Heading || cleanQ)).trim();
        if (abstractText) {
          snippets.push(`• ${heading}: ${abstractText}`);
          if (abstractUrl) addSource(heading, abstractUrl);
        }
        if (Array.isArray(data.RelatedTopics)) {
          for (const item of data.RelatedTopics.slice(0, 4)) {
            if (item && typeof item === 'object') {
              const obj = item as Record<string, unknown>;
              const txt = decodeHtmlEntities(String(obj.Text || '')).trim();
              const firstUrl = String(obj.FirstURL || '').trim();
              if (txt) {
                snippets.push(`• ${txt}`);
                if (firstUrl) addSource(txt.slice(0, 68), firstUrl);
              }
            }
          }
        }
      })(),
      (async () => {
        const res = await fetch(
          `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanQ)}&utf8=1&format=json&srlimit=3`,
          {
            headers: { Accept: 'application/json', 'User-Agent': 'SMFTA-AI-Pro/19.0' },
            signal: ctrl.signal,
          }
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          query?: { search?: Array<{ title?: string; snippet?: string }> };
        };
        for (const item of (data.query?.search || []).slice(0, 3)) {
          const title = decodeHtmlEntities(String(item.title || '')).trim();
          const cleanSnippet = decodeHtmlEntities(
            String(item.snippet || '').replace(/<[^>]+>/g, '')
          ).replace(/\s+/g, ' ').trim();
          if (title && cleanSnippet) {
            const pageUrl = `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
            snippets.push(`• [Wikipedia: ${title}] ${cleanSnippet}`);
            addSource(`${title} — Wikipedia`, pageUrl);
          }
        }
      })(),
    ]);
  } catch {
    // Best-effort: return whatever was collected.
  } finally {
    clearTimeout(timer);
  }
  return { text: snippets.slice(0, 10).join('\n'), sources: sources.slice(0, 6) };
}

function mcpAdminAuthorized(req: Request): { allowed: boolean; status: 401 | 503 | 0; error?: string } {
  const adminToken = (process.env.AI_ADMIN_TOKEN || '').trim();
  if (!adminToken) return { allowed: true, status: 0 };
  const provided = String(
    req.headers['x-admin-token'] ||
      req.headers['authorization']?.replace(/^Bearer\s+/i, '') ||
      ''
  ).trim();
  if (!provided || !timingSafeTokenEqual(provided, adminToken)) {
    return { allowed: false, status: 401, error: 'Unauthorized: valid AI_ADMIN_TOKEN required.' };
  }
  return { allowed: true, status: 0 };
}

mcpRouter.get('/mcp', (_req: Request, res: Response) => {
  return res.status(405).json({
    ok: false,
    error: 'Use POST /api/mcp with a JSON-RPC 2.0 body (initialize, tools/list, tools/call). HTTP only — no stdio on edge.',
  });
});

mcpRouter.post('/mcp', async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const id = body.id === undefined ? null : body.id;
  const rpcError = (code: number, message: string, status = 200) =>
    res.status(status).json({ jsonrpc: '2.0', id, error: { code, message } });
  const rpcResult = (result: unknown) => res.json({ jsonrpc: '2.0', id, result });

  const auth = mcpAdminAuthorized(req);
  if (!auth.allowed) {
    return rpcError(-32001, auth.error || 'Unauthorized', auth.status);
  }

  const method = typeof body.method === 'string' ? body.method : '';
  if (!method) {
    return rpcError(-32600, 'Invalid Request: method is required.');
  }
  // JSON-RPC notification (no id): acknowledge without a result body.
  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return res.status(202).end();
  }
  if (method === 'ping') return rpcResult({});

  if (method === 'initialize') {
    return rpcResult({
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: 'smfta-ai-pro', version: APP_VERSION },
    });
  }

  if (method === 'tools/list') {
    return rpcResult({ tools: SMFTA_MCP_TOOLS });
  }

  if (method === 'tools/call') {
    const params = (body.params || {}) as Record<string, unknown>;
    const toolName = String(params.name || '').trim();
    const args =
      params.arguments && typeof params.arguments === 'object'
        ? (params.arguments as Record<string, unknown>)
        : {};
    const toolError = (text: string) =>
      rpcResult({ content: [{ type: 'text', text }], isError: true });
    const toolOk = (text: string) =>
      rpcResult({ content: [{ type: 'text', text }] });

    if (!toolName) return rpcError(-32602, 'Invalid params: tools/call requires params.name.');
    if (toolName === 'smfta_list_models') {
      const models = listSmftaModels();
      return toolOk(JSON.stringify({ count: models.length, models }, null, 2));
    }
    if (toolName === 'smfta_web_search') {
      const query = String(args.query || '').trim();
      if (!query) return rpcError(-32602, 'Invalid params: smfta_web_search requires arguments.query.');
      const { text, sources } = await smftaMcpWebSearch(query);
      if (!text) return toolOk('কোনো ফলাফল পাওয়া যায়নি / No results found.');
      const sourceLines = sources.map((s) => `- ${s.title}: ${s.url}`).join('\n');
      return toolOk(sourceLines ? `${text}\n\nSources:\n${sourceLines}` : text);
    }
    if (toolName === 'smfta_chat') {
      const prompt = String(args.prompt || args.message || args.text || '').trim();
      if (!prompt) return rpcError(-32602, 'Invalid params: smfta_chat requires arguments.prompt.');
      const systemInstruction =
        typeof args.systemInstruction === 'string' && args.systemInstruction.trim()
          ? args.systemInstruction.trim().slice(0, 4000)
          : 'You are SMFTA Pro, an elite bilingual (Bengali & English) AI engine.';
      const maxTokens =
        typeof args.maxTokens === 'number' && Number.isFinite(args.maxTokens)
          ? Math.min(16384, Math.max(256, Math.round(args.maxTokens)))
          : undefined;
      const preferredModel =
        typeof args.model === 'string' && args.model.trim()
          ? args.model.trim().slice(0, 120)
          : undefined;
      try {
        const reply = await callBackendEngine(prompt.slice(0, 20000), systemInstruction, {
          maxTokens,
          preferredModel,
          allowKeylessFallback: true,
        });
        if (!reply.ok || !reply.text.trim()) {
          return toolError(reply.error || 'SMFTA engine returned no answer.');
        }
        return toolOk(reply.text);
      } catch (err) {
        return toolError(sanitizeErrorMsg(err));
      }
    }
    return rpcError(
      -32602,
      `Unknown tool: ${toolName}. Available: smfta_chat, smfta_web_search, smfta_list_models.`
    );
  }

  return rpcError(-32601, `Method not found: ${method}`);
});

// Re-export for tests / future wiring (keeps the server-tool list in one place).
export { SMFTA_MCP_TOOLS, listSmftaModels };
export type { McpServerConfig };
