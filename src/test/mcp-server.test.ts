import { describe, expect, it } from 'vitest';
import { dispatchToLegacyApp } from '../smfta/server/runtime/dispatch';
import { sanitizeSettings } from '../smfta/src/utils/settings';

async function postJson(path: string, body: Record<string, unknown>) {
  const req = new Request(`https://example.com${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const res = await dispatchToLegacyApp(req);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

describe('MCP round 2 — client aggregation + SMFTA as MCP server', () => {
  it('POST /api/mcp initialize returns protocol + serverInfo', async () => {
    const { status, data } = await postJson('/api/mcp', {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    expect(status).toBe(200);
    expect(data.result.protocolVersion).toBe('2024-11-05');
    expect(data.result.serverInfo.name).toBe('smfta-ai-pro');
    expect(data.result.capabilities.tools).toBeDefined();
  });

  it('POST /api/mcp tools/list exposes smfta_chat, smfta_web_search, smfta_list_models', async () => {
    const { data } = await postJson('/api/mcp', {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    });
    const names = (data.result.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names).toContain('smfta_chat');
    expect(names).toContain('smfta_web_search');
    expect(names).toContain('smfta_list_models');
  });

  it('POST /api/mcp tools/call smfta_list_models returns the model registry (no network)', async () => {
    const { data } = await postJson('/api/mcp', {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'smfta_list_models', arguments: {} },
    });
    expect(data.error).toBeUndefined();
    const text = data.result.content[0].text as string;
    const parsed = JSON.parse(text);
    expect(parsed.count).toBeGreaterThan(0);
    expect(parsed.models.some((m: { id: string }) => String(m.id).includes('gemini'))).toBe(true);
  });

  it('POST /api/mcp tools/call with an unknown tool returns a JSON-RPC error', async () => {
    const { data } = await postJson('/api/mcp', {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'no_such_tool', arguments: {} },
    });
    expect(data.error.code).toBe(-32602);
  });

  it('POST /api/mcp with an unknown method returns -32601', async () => {
    const { data } = await postJson('/api/mcp', {
      jsonrpc: '2.0',
      id: 5,
      method: 'resources/list',
      params: {},
    });
    expect(data.error.code).toBe(-32601);
  });

  it('POST /api/mcp/call rejects stdio targets on edge', async () => {
    const { status, data } = await postJson('/api/mcp/call', {
      urlOrCommand: 'npx -y @modelcontextprotocol/server-github',
      transport: 'stdio',
      toolName: 'search',
      arguments: {},
    });
    expect(status).toBe(400);
    expect(data.errorCode).toBe('EDGE_STDIO_UNSUPPORTED');
  });

  it('POST /api/mcp/servers reports per-server errors instead of hiding them', async () => {
    const { status, data } = await postJson('/api/mcp/servers', {
      servers: [
        { name: 'Unreachable', url: 'https://127.0.0.1:9/rpc', transport: 'http', authType: 'none' },
      ],
    });
    expect(status).toBe(200);
    expect(data.ok).toBe(true);
    expect(data.servers).toHaveLength(1);
    expect(data.servers[0].ok).toBe(false);
    expect(typeof data.servers[0].error).toBe('string');
  });

  it('POST /api/mcp/servers with an empty list is a 400', async () => {
    const { status, data } = await postJson('/api/mcp/servers', { servers: [] });
    expect(status).toBe(400);
    expect(data.errorCode).toBe('MISSING_SERVERS');
  });

  it('POST /api/mcp/tools with an empty list is a 400', async () => {
    const { status, data } = await postJson('/api/mcp/tools', { servers: [] });
    expect(status).toBe(400);
    expect(data.errorCode).toBe('MISSING_SERVERS');
  });

  it('sanitizeSettings keeps MCP server metadata but always strips authSecret', () => {
    const clean = sanitizeSettings({
      mcpServers: [
        {
          id: 'm1',
          name: 'Remote Docs',
          urlOrCommand: 'https://mcp.example.com/rpc',
          transport: 'http',
          authType: 'bearer',
          authSecret: 'super-secret-bearer',
          enabled: true,
        },
      ],
    });
    expect(clean.mcpServers).toHaveLength(1);
    expect(clean.mcpServers?.[0]?.authSecret).toBe('');
    expect(clean.mcpServers?.[0]?.name).toBe('Remote Docs');
    expect(clean.mcpServers?.[0]?.urlOrCommand).toBe('https://mcp.example.com/rpc');
  });
});
