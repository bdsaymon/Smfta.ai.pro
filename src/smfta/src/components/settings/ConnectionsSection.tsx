import React, { useEffect, useState } from 'react';
import {
  CalendarDays,
  CheckCircle2,
  Database,
  ExternalLink,
  GitBranch,
  Globe,
  KeyRound,
  Mail,
  Plug,
  RefreshCw,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  disconnectProviderSession,
  loadVaultConnections,
  persistVaultConnections,
  storeEncryptedProviderSession,
  verifyProviderPermissions,
  type VaultConnections,
} from '../../utils/cloudVault';
import {
  classifyMcpTransport,
  loadMcpServers,
  maskMcpAuthSecret,
  saveMcpServers,
  stripMcpSecrets,
  testMcpServerConnection,
  type McpTestResponse,
} from '../../utils/mcpClient';
import type { AppSettings, McpServerConfig } from '../../types';
import { SettingSelect, SettingsCard, SettingText } from '../SettingsControls';
import type { ProvidersApiSectionProps } from './ProvidersApiSection';

export interface ConnectionsSectionProps extends Partial<ProvidersApiSectionProps> {
  connections?: VaultConnections;
  onUpdateConnections?: (next: VaultConnections) => void;
  notify?: (msg: string) => void;
  defaultOpenAdvanced?: boolean;
  /** MCP servers (sealed store is the source of truth; see utils/mcpClient). */
  mcpServers?: McpServerConfig[];
  onUpdateMcpServers?: (next: McpServerConfig[]) => void;
  /** Syncs the secret-stripped mirror into settings.mcpServers. */
  onPatchSettings?: (partial: Partial<AppSettings>) => void;
}

type DirectProviderId = 'github' | 'supabase' | 'vercel';

interface DirectProviderMeta {
  id: DirectProviderId;
  name: string;
  tokenPlaceholder: string;
}

const DIRECT_PROVIDERS: DirectProviderMeta[] = [
  {
    id: 'github',
    name: 'GitHub',
    tokenPlaceholder: 'ghp_...',
  },
  {
    id: 'supabase',
    name: 'Supabase',
    tokenPlaceholder: 'sbp_...',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    tokenPlaceholder: 'Vercel Token',
  },
];

export const ConnectionsSection: React.FC<ConnectionsSectionProps> = ({
  connections: externalConnections,
  onUpdateConnections,
  notify,
  mcpServers: externalMcpServers,
  onUpdateMcpServers,
  onPatchSettings,
}) => {
  const [localConn, setLocalConn] = useState<VaultConnections>(() =>
    externalConnections || loadVaultConnections()
  );
  const [connectingProvider, setConnectingProvider] =
    useState<DirectProviderId | null>(null);
  const [providerErrors, setProviderErrors] = useState<
    Partial<Record<DirectProviderId, string>>
  >({});
  const [tokenInputs, setTokenInputs] = useState<
    Record<DirectProviderId, string>
  >({
    github: '',
    supabase: '',
    vercel: '',
  });
  const [openPatFallback, setOpenPatFallback] = useState<
    Partial<Record<DirectProviderId, boolean>>
  >({});

  useEffect(() => {
    if (externalConnections) {
      setLocalConn(externalConnections);
    }
  }, [externalConnections]);

  const syncConnections = (next: VaultConnections) => {
    setLocalConn(next);
    persistVaultConnections(next);
    onUpdateConnections?.(next);
  };

  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type !== 'OAUTH_AUTH_SUCCESS' && data.type !== 'OAUTH_AUTH_ERROR') {
        return;
      }
      const provider = data.provider as DirectProviderId | undefined;
      if (
        provider !== 'github' &&
        provider !== 'supabase' &&
        provider !== 'vercel'
      ) {
        return;
      }
      setConnectingProvider(null);
      if (data.type === 'OAUTH_AUTH_ERROR' || data.error) {
        const errMsg = String(data.error || 'OAuth ব্যর্থ হয়েছে');
        setProviderErrors((prev) => ({ ...prev, [provider]: errMsg }));
        return;
      }

      const verifyRes = await verifyProviderPermissions({ provider });
      if (verifyRes.ok) {
        const next: VaultConnections = {
          ...localConn,
          [provider]: {
            ...localConn[provider],
            connected: true,
            status: 'connected',
            account: verifyRes.account || provider,
            verifiedAt: Date.now(),
            grantedScopes: verifyRes.grantedScopes,
            permissions: verifyRes.permissions,
          },
        };
        syncConnections(next);
        setProviderErrors((prev) => ({ ...prev, [provider]: undefined }));
        notify?.(`✅ ${provider.toUpperCase()} Connected`);
      } else {
        setProviderErrors((prev) => ({
          ...prev,
          [provider]: verifyRes.message || 'Verification failed',
        }));
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localConn]);

  const handleConnectOAuth = async (provider: DirectProviderId) => {
    setConnectingProvider(provider);
    setProviderErrors((prev) => ({ ...prev, [provider]: undefined }));
    try {
      const res = await fetch(
        `/api/oauth/url?provider=${encodeURIComponent(provider)}`
      );
      const data = await res.json();
      if (!data.ok || !data.url) {
        setOpenPatFallback((prev) => ({ ...prev, [provider]: true }));
        setConnectingProvider(null);
        return;
      }

      const popup = window.open(
        data.url,
        `smfta_oauth_${provider}`,
        'width=600,height=720,menubar=no,toolbar=no,location=no,status=no'
      );
      if (!popup) {
        setOpenPatFallback((prev) => ({ ...prev, [provider]: true }));
        setConnectingProvider(null);
      }
    } catch {
      setOpenPatFallback((prev) => ({ ...prev, [provider]: true }));
      setConnectingProvider(null);
    }
  };

  const handleTestAndSaveToken = async (provider: DirectProviderId) => {
    const rawToken = tokenInputs[provider].trim();
    if (!rawToken) return;
    setConnectingProvider(provider);
    setProviderErrors((prev) => ({ ...prev, [provider]: undefined }));
    try {
      const verifyRes = await verifyProviderPermissions({
        provider,
        token: rawToken,
        managementToken: provider === 'supabase' ? rawToken : undefined,
      });
      if (!verifyRes.ok) {
        setProviderErrors((prev) => ({
          ...prev,
          [provider]: verifyRes.message || 'Invalid token',
        }));
        return;
      }
      await storeEncryptedProviderSession({
        provider,
        token: rawToken,
        account: verifyRes.account,
      });
      const next: VaultConnections = {
        ...localConn,
        [provider]: {
          ...localConn[provider],
          connected: true,
          status: 'connected',
          token: rawToken,
          ...(provider === 'supabase' ? { managementToken: rawToken } : {}),
          account: verifyRes.account || provider,
          verifiedAt: Date.now(),
          grantedScopes: verifyRes.grantedScopes,
          permissions: verifyRes.permissions,
        },
      };
      syncConnections(next);
      setTokenInputs((prev) => ({ ...prev, [provider]: '' }));
      setOpenPatFallback((prev) => ({ ...prev, [provider]: false }));
      notify?.(`✅ ${provider.toUpperCase()} Connected`);
    } finally {
      setConnectingProvider(null);
    }
  };

  const handleDisconnect = async (provider: DirectProviderId) => {
    const currentAccount =
      (localConn[provider] as { account?: string }).account || '';
    await disconnectProviderSession(provider, currentAccount);
    const next: VaultConnections = {
      ...localConn,
      [provider]: {
        ...localConn[provider],
        connected: false,
        status: 'not_connected',
        token: '',
        ...(provider === 'supabase' ? { managementToken: '', anonKey: '' } : {}),
        account: '',
        verifiedAt: undefined,
      },
    };
    syncConnections(next);
    setProviderErrors((prev) => ({ ...prev, [provider]: undefined }));
    notify?.(`${provider.toUpperCase()} Disconnected`);
  };

  const renderProviderIcon = (id: DirectProviderId) => {
    if (id === 'github') return <GitBranch className="w-4 h-4" />;
    if (id === 'supabase') return <Database className="w-4 h-4" />;
    return <Globe className="w-4 h-4" />;
  };

  return (
    <div className="space-y-3" data-testid="settings-section-connections">
      <SettingsCard>
        <div className="divide-y divide-[var(--border)]" data-testid="oauth-connection-cards">
          {DIRECT_PROVIDERS.map((meta) => {
            const state = localConn[meta.id] as {
              connected?: boolean;
              status?: string;
              account?: string;
            };
            const errText = providerErrors[meta.id];
            const isConnected = Boolean(
              state?.connected || state?.status === 'connected'
            );
            const statusLabel: 'Connected' | 'Not connected' | 'Error' = errText
              ? 'Error'
              : isConnected
              ? 'Connected'
              : 'Not connected';
            const isBusy = connectingProvider === meta.id;

            return (
              <div
                key={meta.id}
                data-testid={`connection-card-${meta.id}`}
                className="py-3 first:pt-1 last:pb-1 space-y-2"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="p-2 rounded-lg bg-[var(--surface-2)] text-[var(--text)] shrink-0">
                      {renderProviderIcon(meta.id)}
                    </span>
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      <span className="text-[13.5px] font-semibold text-[var(--ink)]">
                        {meta.name}
                      </span>
                      <span
                        data-testid={`connection-status-${meta.id}`}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 border ${
                          statusLabel === 'Connected'
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-[var(--accent-emerald)]'
                            : statusLabel === 'Error'
                            ? 'border-rose-500/40 bg-rose-500/10 text-[var(--settings-danger)]'
                            : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-3)]'
                        }`}
                      >
                        {statusLabel === 'Connected' ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : statusLabel === 'Error' ? (
                          <XCircle className="w-3 h-3" />
                        ) : null}
                        {isConnected && state.account ? state.account : statusLabel}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!isConnected && (
                      <button
                        type="button"
                        data-testid={`toggle-pat-${meta.id}`}
                        onClick={() =>
                          setOpenPatFallback((prev) => ({
                            ...prev,
                            [meta.id]: !prev[meta.id],
                          }))
                        }
                        title="Use Access Token"
                        className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-xs font-medium text-[var(--text-2)] hover:text-[var(--text)] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>Token</span>
                      </button>
                    )}

                    {isConnected ? (
                      <button
                        type="button"
                        data-testid={`disconnect-btn-${meta.id}`}
                        onClick={() => handleDisconnect(meta.id)}
                        className="px-3 py-1.5 rounded-lg border border-red-500/40 bg-red-500/10 text-xs font-semibold text-[var(--settings-danger)] cursor-pointer"
                      >
                        Disconnect
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid={`connect-btn-${meta.id}`}
                        disabled={isBusy}
                        onClick={() => handleConnectOAuth(meta.id)}
                        className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--settings-on-accent)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {isBusy ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ExternalLink className="w-3.5 h-3.5" />
                        )}
                        Connect
                      </button>
                    )}
                  </div>
                </div>

                {errText && (
                  <div
                    data-testid={`connection-error-${meta.id}`}
                    className="text-xs text-[var(--settings-danger)]"
                  >
                    {errText}
                  </div>
                )}

                {!isConnected && openPatFallback[meta.id] && (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="password"
                      data-testid={`pat-input-${meta.id}`}
                      value={tokenInputs[meta.id]}
                      onChange={(e) =>
                        setTokenInputs((prev) => ({
                          ...prev,
                          [meta.id]: e.target.value,
                        }))
                      }
                      placeholder={meta.tokenPlaceholder}
                      className="cs-input flex-1 text-xs font-mono py-1.5"
                    />
                    <button
                      type="button"
                      data-testid={`test-connect-pat-${meta.id}`}
                      disabled={isBusy}
                      onClick={() => handleTestAndSaveToken(meta.id)}
                      className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--settings-on-accent)] text-xs font-semibold cursor-pointer shrink-0"
                    >
                      Save
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </SettingsCard>

      <GoogleWorkspacePanel notify={notify} />

      <McpServersPanel
        servers={externalMcpServers}
        onUpdateServers={onUpdateMcpServers}
        onPatchSettings={onPatchSettings}
        notify={notify}
      />

      <DeploymentConnectionDiagnosticsCard />
    </div>
  );
};

/**
 * Google Workspace panel (Settings → Connections): Gmail + Calendar over the
 * stored Google OAuth token (server routes /api/google/*).
 * - Shows the REAL connection state from GET /api/google/status — no fake
 *   green tick: not connected / token expired / scopes missing are all shown
 *   with the reason and a Connect button.
 * - Gmail/Calendar need the gmail.readonly + calendar.events scopes, added to
 *   OAUTH_MINIMAL_SCOPES.google (routes/oauth.ts). Accounts connected before
 *   that change must reconnect to approve them.
 * - All action buttons are disabled with a reason until the token exists AND
 *   both scopes are granted.
 */
interface GoogleStatus {
  connected: boolean;
  account?: string;
  grantedScopes: string[];
  missingScopes: string[];
  requiresReauth: boolean;
  requiresConsent: boolean;
  message?: string;
}

interface GmailListItem {
  id: string;
  from: string;
  subject: string;
  date: string;
  snippet: string;
  bodyText?: string;
}

interface CalendarListItem {
  id: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
  htmlLink?: string;
}

const GoogleWorkspacePanel: React.FC<{ notify?: (msg: string) => void }> = ({
  notify,
}) => {
  const [status, setStatus] = useState<GoogleStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');
  const [gmailQuery, setGmailQuery] = useState('');
  const [gmailResults, setGmailResults] = useState<GmailListItem[]>([]);
  const [gmailBusy, setGmailBusy] = useState(false);
  const [openMessageId, setOpenMessageId] = useState('');
  const [calendarEvents, setCalendarEvents] = useState<CalendarListItem[]>([]);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [eventSummary, setEventSummary] = useState('');
  const [eventStart, setEventStart] = useState('');
  const [eventEnd, setEventEnd] = useState('');
  const [eventBusy, setEventBusy] = useState(false);

  const refreshStatus = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/google/status');
      const data = (await res.json()) as GoogleStatus;
      setStatus(data);
      setError('');
    } catch {
      setError('Google status চেক করা যায়নি — সার্ভারের সাথে সংযোগ দেখুন।');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refreshStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.provider !== 'google') return;
      if (data.type !== 'OAUTH_AUTH_SUCCESS' && data.type !== 'OAUTH_AUTH_ERROR') return;
      setConnecting(false);
      if (data.type === 'OAUTH_AUTH_ERROR' || data.error) {
        setError(String(data.error || 'Google OAuth ব্যর্থ হয়েছে'));
        return;
      }
      void refreshStatus();
      notify?.('✅ Google Connected');
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleConnect = async () => {
    setConnecting(true);
    setError('');
    try {
      const res = await fetch('/api/oauth/url?provider=google');
      const data = await res.json();
      if (!data.ok || !data.url) {
        setError(
          data.message ||
            'Google OAuth চালু করা যায়নি — সার্ভারে GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET দিন।'
        );
        setConnecting(false);
        return;
      }
      const popup = window.open(
        data.url,
        'smfta_oauth_google',
        'width=600,height=720,menubar=no,toolbar=no,location=no,status=no'
      );
      if (!popup) {
        setError('পপআপ ব্লক হয়েছে — ব্রাউজারে পপআপ অনুমতি দিন।');
        setConnecting(false);
      }
    } catch {
      setError('Google OAuth URL আনা যায়নি।');
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      await fetch('/api/oauth/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'google' }),
      });
    } catch {
      // Token wipe is server-side; refresh status regardless.
    }
    setGmailResults([]);
    setCalendarEvents([]);
    await refreshStatus();
    notify?.('Google Disconnected');
  };

  const isConnected = Boolean(status?.connected);
  const scopesMissing = (status?.missingScopes || []).length > 0;
  const canUseWorkspace = isConnected && !scopesMissing;
  const disabledReason = !isConnected
    ? 'Google সংযুক্ত নয় — প্রথমে Connect করুন।'
    : scopesMissing
    ? 'Gmail / Calendar অনুমতি দেওয়া হয়নি — Reconnect করে অনুমতি দিন।'
    : '';

  const handleGmailSearch = async () => {
    if (!canUseWorkspace) return;
    setGmailBusy(true);
    setError('');
    try {
      const url = new URL('/api/google/gmail/search', window.location.origin);
      if (gmailQuery.trim()) url.searchParams.set('q', gmailQuery.trim());
      const res = await fetch(url.toString());
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(
          data.error || `Gmail খোঁজা যায়নি (HTTP ${res.status}).`
        );
        if (data.requiresReauth) void refreshStatus();
        return;
      }
      setGmailResults((data.messages || []) as GmailListItem[]);
    } catch {
      setError('Gmail খোঁজা যায়নি — সার্ভারের সাথে সংযোগ দেখুন।');
    } finally {
      setGmailBusy(false);
    }
  };

  const handleReadMessage = async (id: string) => {
    if (!canUseWorkspace) return;
    setOpenMessageId(id);
    try {
      const res = await fetch(
        `/api/google/gmail/messages/${encodeURIComponent(id)}`
      );
      const data = await res.json();
      if (res.ok && data.ok && data.message) {
        setGmailResults((prev) =>
          prev.map((m) =>
            m.id === id ? { ...m, bodyText: data.message.bodyText || '' } : m
          )
        );
      } else {
        setError(data.error || 'মেসেজ পড়া যায়নি।');
      }
    } catch {
      setError('মেসেজ পড়া যায়নি।');
    } finally {
      setOpenMessageId('');
    }
  };

  const handleLoadCalendar = async () => {
    if (!canUseWorkspace) return;
    setCalendarBusy(true);
    setError('');
    try {
      const res = await fetch('/api/google/calendar/events?maxResults=10');
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || `ক্যালেন্ডার লোড করা যায়নি (HTTP ${res.status}).`);
        if (data.requiresReauth) void refreshStatus();
        return;
      }
      setCalendarEvents((data.events || []) as CalendarListItem[]);
    } catch {
      setError('ক্যালেন্ডার লোড করা যায়নি।');
    } finally {
      setCalendarBusy(false);
    }
  };

  const handleCreateEvent = async () => {
    if (!canUseWorkspace || !eventSummary.trim() || !eventStart || !eventEnd) return;
    setEventBusy(true);
    setError('');
    try {
      const res = await fetch('/api/google/calendar/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          summary: eventSummary.trim(),
          start: new Date(eventStart).toISOString(),
          end: new Date(eventEnd).toISOString(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || `ইভেন্ট তৈরি করা যায়নি (HTTP ${res.status}).`);
        if (data.requiresReauth) void refreshStatus();
        return;
      }
      setEventSummary('');
      setEventStart('');
      setEventEnd('');
      notify?.('✅ Calendar event তৈরি হয়েছে');
      void handleLoadCalendar();
    } catch {
      setError('ইভেন্ট তৈরি করা যায়নি।');
    } finally {
      setEventBusy(false);
    }
  };

  return (
    <SettingsCard>
      <div className="space-y-3" data-testid="settings-google-workspace-panel">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--ink)] flex items-center gap-2">
              <Mail className="w-4 h-4" />
              Google — Gmail &amp; Calendar
            </h3>
            <p className="text-[11.5px] text-[var(--ink-dim)]">
              সংযুক্ত Google অ্যাকাউন্টের Gmail ইনবক্স খুঁজুন ও মেসেজ পড়ুন,
              ক্যালেন্ডার দেখুন ও ইভেন্ট তৈরি করুন। Drive/Docs সংযোগ আলাদা
              (Vault Connections)।
            </p>
          </div>
          <button
            type="button"
            data-testid="google-status-refresh-btn"
            disabled={loading}
            onClick={() => void refreshStatus()}
            className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-xs font-medium text-[var(--text-2)] hover:text-[var(--text)] inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>রিফ্রেশ</span>
          </button>
        </div>

        <div
          data-testid="google-status"
          className={`px-3 py-2.5 rounded-xl border text-xs leading-snug ${
            isConnected && !scopesMissing
              ? 'border-emerald-500/40 bg-emerald-500/10 text-[var(--accent-emerald)]'
              : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-2)]'
          }`}
        >
          {loading
            ? 'স্ট্যাটাস দেখা হচ্ছে…'
            : isConnected
            ? `সংযুক্ত${status?.account ? ` — ${status.account}` : ''}${
                scopesMissing
                  ? ' · তবে Gmail / Calendar অনুমতি অনুপস্থিত — Reconnect করে অনুমতি দিন।'
                  : ' · Gmail + Calendar অনুমতি আছে।'
              }`
            : 'সংযুক্ত নয় — Gmail ও Calendar ব্যবহার করতে Google Connect করুন।'}
        </div>

        {status?.missingScopes && status.missingScopes.length > 0 && (
          <p className="text-[11.5px] text-amber-400/90 leading-snug">
            অনুপস্থিত অনুমতি: {status.missingScopes.join(', ')}
          </p>
        )}

        {error && (
          <div data-testid="google-workspace-error" className="text-xs text-[var(--settings-danger)]">
            {error}
          </div>
        )}

        <div className="flex items-center gap-2">
          {isConnected ? (
            <>
              <button
                type="button"
                data-testid="google-reconnect-btn"
                disabled={connecting}
                onClick={() => void handleConnect()}
                className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--settings-on-accent)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {connecting ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ExternalLink className="w-3.5 h-3.5" />
                )}
                {scopesMissing ? 'Reconnect (অনুমতি দিন)' : 'Reconnect'}
              </button>
              <button
                type="button"
                data-testid="google-disconnect-btn"
                onClick={() => void handleDisconnect()}
                className="px-3 py-1.5 rounded-lg border border-red-500/40 bg-red-500/10 text-xs font-semibold text-[var(--settings-danger)] cursor-pointer"
              >
                Disconnect
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="google-connect-btn"
              disabled={connecting}
              onClick={() => void handleConnect()}
              className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--settings-on-accent)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {connecting ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ExternalLink className="w-3.5 h-3.5" />
              )}
              Connect Google
            </button>
          )}
        </div>

        {!canUseWorkspace && disabledReason && (
          <p className="text-[11.5px] text-[var(--text-2)]">
            Gmail / Calendar অ্যাকশন বন্ধ আছে: {disabledReason}
          </p>
        )}

        {/* Gmail */}
        <div className="space-y-2 pt-1">
          <h4 className="text-[13px] font-semibold text-[var(--ink)] flex items-center gap-2">
            <Mail className="w-3.5 h-3.5" /> Gmail ইনবক্স
          </h4>
          <div className="flex items-center gap-2">
            <input
              type="text"
              data-testid="google-gmail-search-input"
              value={gmailQuery}
              disabled={!canUseWorkspace}
              onChange={(e) => setGmailQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleGmailSearch();
              }}
              placeholder="খুঁজুন (যেমন: from:example.com)"
              className="cs-input flex-1 text-xs py-1.5"
            />
            <button
              type="button"
              data-testid="google-gmail-search-btn"
              disabled={!canUseWorkspace || gmailBusy}
              onClick={() => void handleGmailSearch()}
              className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--settings-on-accent)] text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {gmailBusy ? 'খুঁজছি…' : 'Search'}
            </button>
          </div>
          {gmailResults.length > 0 && (
            <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-xl overflow-hidden">
              {gmailResults.map((m) => (
                <div key={m.id} className="px-3 py-2 space-y-1 bg-[var(--surface-2)]/40">
                  <button
                    type="button"
                    onClick={() => void handleReadMessage(m.id)}
                    className="text-left w-full cursor-pointer"
                  >
                    <span className="block text-[12.5px] font-semibold text-[var(--ink)] truncate">
                      {m.subject || '(no subject)'}
                    </span>
                    <span className="block text-[11.5px] text-[var(--text-2)] truncate">
                      {m.from} · {m.date}
                    </span>
                    <span className="block text-[11.5px] text-[var(--ink-dim)] truncate">
                      {m.snippet}
                    </span>
                  </button>
                  {openMessageId === m.id && (
                    <span className="block text-[11.5px] text-[var(--text-2)]">পড়া হচ্ছে…</span>
                  )}
                  {m.bodyText && (
                    <p className="text-[12px] text-[var(--ink)] whitespace-pre-wrap leading-snug max-h-40 overflow-y-auto">
                      {m.bodyText}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Calendar */}
        <div className="space-y-2 pt-1">
          <h4 className="text-[13px] font-semibold text-[var(--ink)] flex items-center gap-2">
            <CalendarDays className="w-3.5 h-3.5" /> Calendar
          </h4>
          <button
            type="button"
            data-testid="google-calendar-load-btn"
            disabled={!canUseWorkspace || calendarBusy}
            onClick={() => void handleLoadCalendar()}
            className="px-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-xs font-medium text-[var(--text-2)] hover:text-[var(--text)] cursor-pointer disabled:opacity-50"
          >
            {calendarBusy ? 'লোড হচ্ছে…' : 'আসন্ন ইভেন্ট দেখুন'}
          </button>
          {calendarEvents.length > 0 && (
            <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-xl overflow-hidden">
              {calendarEvents.map((e) => (
                <div key={e.id} className="px-3 py-2 bg-[var(--surface-2)]/40">
                  <span className="block text-[12.5px] font-semibold text-[var(--ink)]">
                    {e.summary}
                  </span>
                  <span className="block text-[11.5px] text-[var(--text-2)]">
                    {e.start} → {e.end}
                    {e.location ? ` · ${e.location}` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
            <input
              type="text"
              data-testid="google-event-summary-input"
              value={eventSummary}
              disabled={!canUseWorkspace}
              onChange={(e) => setEventSummary(e.target.value)}
              placeholder="ইভেন্টের নাম"
              className="cs-input text-xs py-1.5"
            />
            <input
              type="datetime-local"
              data-testid="google-event-start-input"
              value={eventStart}
              disabled={!canUseWorkspace}
              onChange={(e) => setEventStart(e.target.value)}
              className="cs-input text-xs py-1.5"
            />
            <input
              type="datetime-local"
              data-testid="google-event-end-input"
              value={eventEnd}
              disabled={!canUseWorkspace}
              onChange={(e) => setEventEnd(e.target.value)}
              className="cs-input text-xs py-1.5"
            />
          </div>
          <button
            type="button"
            data-testid="google-event-create-btn"
            disabled={
              !canUseWorkspace || eventBusy || !eventSummary.trim() || !eventStart || !eventEnd
            }
            onClick={() => void handleCreateEvent()}
            className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--settings-on-accent)] text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {eventBusy ? 'তৈরি হচ্ছে…' : 'ইভেন্ট তৈরি করুন'}
          </button>
        </div>
      </div>
    </SettingsCard>
  );
};

/**
 * Lean MCP panel (Settings → Connections).
 * Adds an external HTTP/SSE MCP server, tests it against the real
 * POST /api/mcp/test endpoint, and lists configured servers with remove.
 * Secrets are sealed with AES-256-GCM (utils/mcpClient + secureKeystore) —
 * never shown in full, never written to the plain settings blob.
 * stdio commands are rejected: they cannot run on the Vercel/edge runtime.
 */
const McpServersPanel: React.FC<{
  servers?: McpServerConfig[];
  onUpdateServers?: (next: McpServerConfig[]) => void;
  onPatchSettings?: (partial: Partial<AppSettings>) => void;
  notify?: (msg: string) => void;
}> = ({ servers: externalServers, onUpdateServers, onPatchSettings, notify }) => {
  const [list, setList] = useState<McpServerConfig[]>(() => externalServers || []);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [transport, setTransport] = useState<'http' | 'sse'>('http');
  const [authType, setAuthType] = useState<'none' | 'bearer' | 'header'>('none');
  const [authSecret, setAuthSecret] = useState('');
  const [authHeaderName, setAuthHeaderName] = useState('X-API-Key');
  const [formError, setFormError] = useState('');
  const [testingId, setTestingId] = useState<string | null>(null);

  useEffect(() => {
    if (externalServers) setList(externalServers);
  }, [externalServers]);

  useEffect(() => {
    if (externalServers) return;
    void loadMcpServers().then(setList).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commit = (next: McpServerConfig[]) => {
    setList(next);
    if (onUpdateServers) {
      onUpdateServers(next);
    } else {
      void saveMcpServers(next).catch(() => {});
    }
    // Secret-stripped mirror in settings (sanitizeSettings strips it again).
    onPatchSettings?.({ mcpServers: stripMcpSecrets(next) });
  };

  const handleAdd = () => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setFormError('সার্ভার URL দিন।');
      return;
    }
    const analysis = classifyMcpTransport(trimmedUrl, transport);
    if (!analysis.edgeSupported) {
      setFormError(
        analysis.reason || 'stdio সার্ভার edge-এ চলে না — HTTP/SSE bridge URL দিন।'
      );
      return;
    }
    const server: McpServerConfig = {
      id: `mcp-${Date.now()}`,
      name: name.trim().slice(0, 120) || trimmedUrl,
      urlOrCommand: trimmedUrl,
      transport,
      authType,
      authHeaderName: authType === 'header' ? authHeaderName.trim() || 'X-API-Key' : undefined,
      authSecret: authType === 'none' ? '' : authSecret.trim(),
      enabled: true,
      status: 'untested',
      tools: [],
    };
    commit([...list, server]);
    setName('');
    setUrl('');
    setAuthSecret('');
    setFormError('');
    notify?.(`MCP সার্ভার যোগ হয়েছে: ${server.name}`);
  };

  const handleTest = async (server: McpServerConfig) => {
    setTestingId(server.id);
    try {
      const result: McpTestResponse = await testMcpServerConnection(server);
      const next = list.map((s) =>
        s.id === server.id
          ? {
              ...s,
              status: result.ok ? ('connected' as const) : ('error' as const),
              statusMessage: result.message,
              latencyMs: result.latencyMs,
              lastTestedAt: Date.now(),
              tools: result.tools || [],
            }
          : s
      );
      commit(next);
      notify?.(result.message);
    } catch {
      const next = list.map((s) =>
        s.id === server.id
          ? { ...s, status: 'error' as const, statusMessage: 'সংযোগ পরীক্ষা ব্যর্থ হয়েছে' }
          : s
      );
      commit(next);
    } finally {
      setTestingId(null);
    }
  };

  const handleRemove = (id: string) => {
    commit(list.filter((s) => s.id !== id));
    notify?.('MCP সার্ভার মুছে ফেলা হয়েছে।');
  };

  return (
    <SettingsCard>
      <div className="space-y-3" data-testid="settings-mcp-panel">
        <div>
          <h3 className="text-[14px] font-semibold text-[var(--ink)] flex items-center gap-2">
            <Plug className="w-4 h-4" />
            MCP সার্ভার (Model Context Protocol)
          </h3>
          <p className="text-[11.5px] text-[var(--ink-dim)]">
            বাইরের MCP সার্ভার SMFTA-তে যুক্ত করুন। শুধু HTTP/SSE — stdio কমান্ড edge
            রানটাইমে চলে না। গোপন কী AES-256-GCM দিয়ে সিল করে রাখা হয়, কখনো পুরো
            দেখানো হয় না।
          </p>
        </div>

        <SettingText
          label="সার্ভারের নাম"
          value={name}
          placeholder="যেমন: Remote Docs"
          testId="mcp-server-name-input"
          onChange={setName}
        />
        <SettingText
          label="সার্ভার URL"
          value={url}
          placeholder="https://mcp.example.com/rpc"
          mono
          type="url"
          testId="mcp-server-url-input"
          onChange={setUrl}
        />
        <SettingSelect
          label="Transport"
          value={transport}
          options={[
            { value: 'http', label: 'HTTP' },
            { value: 'sse', label: 'SSE' },
          ]}
          testId="mcp-server-transport-select"
          onChange={(v) => setTransport(v === 'sse' ? 'sse' : 'http')}
        />
        <SettingSelect
          label="Auth"
          value={authType}
          options={[
            { value: 'none', label: 'None' },
            { value: 'bearer', label: 'Bearer token' },
            { value: 'header', label: 'Custom header' },
          ]}
          testId="mcp-server-auth-select"
          onChange={(v) =>
            setAuthType(v === 'bearer' || v === 'header' ? v : 'none')
          }
        />
        {authType === 'header' && (
          <SettingText
            label="Header নাম"
            value={authHeaderName}
            placeholder="X-API-Key"
            mono
            testId="mcp-server-header-name-input"
            onChange={setAuthHeaderName}
          />
        )}
        {authType !== 'none' && (
          <SettingText
            label={authType === 'bearer' ? 'Bearer token' : 'API key / secret'}
            value={authSecret}
            placeholder="••••••••"
            mono
            type="password"
            testId="mcp-server-secret-input"
            onChange={setAuthSecret}
          />
        )}

        {formError && (
          <div data-testid="mcp-form-error" className="text-xs text-[var(--settings-danger)]">
            {formError}
          </div>
        )}

        <div>
          <button
            type="button"
            data-testid="mcp-add-server-btn"
            onClick={handleAdd}
            className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--settings-on-accent)] text-xs font-semibold cursor-pointer"
          >
            সার্ভার যোগ করুন
          </button>
        </div>

        {list.length === 0 ? (
          <p className="text-xs text-[var(--text-3)]">
            এখনো কোনো MCP সার্ভার যুক্ত হয়নি।
          </p>
        ) : (
          <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-xl overflow-hidden bg-[var(--surface-2)]/40">
            {list.map((server) => {
              const isTesting = testingId === server.id;
              const statusLabel =
                server.status === 'connected'
                  ? 'Connected'
                  : server.status === 'error'
                    ? 'Error'
                    : server.status === 'edge_blocked'
                      ? 'Edge blocked'
                      : 'Untested';
              return (
                <div
                  key={server.id}
                  data-testid={`mcp-server-row-${server.id}`}
                  className="px-3 py-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-[13px] font-semibold text-[var(--ink)]">
                        {server.name}
                      </span>{' '}
                      <span className="text-[11px] text-[var(--text-3)] font-mono break-all">
                        {server.urlOrCommand}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        data-testid={`mcp-test-btn-${server.id}`}
                        disabled={isTesting}
                        onClick={() => void handleTest(server)}
                        className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-xs font-medium text-[var(--text-2)] hover:text-[var(--text)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        {isTesting ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : null}
                        Test
                      </button>
                      <button
                        type="button"
                        data-testid={`mcp-remove-btn-${server.id}`}
                        onClick={() => handleRemove(server.id)}
                        title="Remove server"
                        className="px-2 py-1.5 rounded-lg border border-red-500/40 bg-red-500/10 text-[var(--settings-danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-3)]">
                    <span className="px-2 py-0.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)]">
                      {server.transport.toUpperCase()}
                    </span>
                    <span
                      data-testid={`mcp-status-${server.id}`}
                      className={`px-2 py-0.5 rounded-md border font-medium ${
                        server.status === 'connected'
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-[var(--accent-emerald)]'
                          : server.status === 'error'
                            ? 'border-rose-500/40 bg-rose-500/10 text-[var(--settings-danger)]'
                            : 'border-[var(--border)] bg-[var(--surface-2)]'
                      }`}
                    >
                      {statusLabel}
                      {typeof server.latencyMs === 'number' ? ` · ${server.latencyMs}ms` : ''}
                      {server.tools?.length ? ` · ${server.tools.length} tool(s)` : ''}
                    </span>
                    <span>Auth: {maskMcpAuthSecret(server.authSecret)}</span>
                  </div>
                  {server.statusMessage && (
                    <p className="text-[11.5px] text-[var(--ink-dim)] leading-snug">
                      {server.statusMessage}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </SettingsCard>
  );
};

interface HealthEnvStatus {
  geminiApiKey?: boolean;
  appUrl?: boolean;
  aiAdminToken?: boolean;
  supabaseUrl?: boolean;
  supabaseServiceRoleKey?: boolean;
  viteSupabaseUrl?: boolean;
  viteSupabasePublishableKey?: boolean;
  googleClientId?: boolean;
  googleClientSecret?: boolean;
  githubClientId?: boolean;
  githubClientSecret?: boolean;
}

interface LiveCheckResult {
  geminiChat: { ok: boolean; message: string };
  geminiTts: { ok: boolean; message: string };
  supabase: { ok: boolean; message: string };
}

const DeploymentConnectionDiagnosticsCard: React.FC = () => {
  const [envStatus, setEnvStatus] = useState<HealthEnvStatus | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [liveCheck, setLiveCheck] = useState<LiveCheckResult | null>(null);
  const [runningLiveCheck, setRunningLiveCheck] = useState(false);

  const clientViteSupabaseUrl = Boolean(
    typeof import.meta !== 'undefined' &&
      (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_SUPABASE_URL
  );
  const clientViteSupabaseKey = Boolean(
    typeof import.meta !== 'undefined' &&
      (import.meta as unknown as { env?: Record<string, string> }).env
        ?.VITE_SUPABASE_PUBLISHABLE_KEY
  );

  const fetchEnvStatus = async () => {
    setLoadingHealth(true);
    try {
      const res = await fetch('/api/health');
      const data = await res.json();
      if (data && typeof data === 'object') {
        setEnvStatus(
          data.envStatus || {
            geminiApiKey: Boolean(data.geminiConfigured),
            appUrl: Boolean(data.appUrlConfigured),
            aiAdminToken: Boolean(data.adminTokenConfigured),
          }
        );
      }
    } catch {
      setEnvStatus(null);
    } finally {
      setLoadingHealth(false);
    }
  };

  const runLiveDiagnostics = async () => {
    setRunningLiveCheck(true);
    try {
      const res = await fetch('/api/health/live-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (data?.checks) {
        setLiveCheck(data.checks as LiveCheckResult);
      }
    } catch {
      setLiveCheck({
        geminiChat: { ok: false, message: 'সার্ভারের সাথে সংযোগ করা যায়নি' },
        geminiTts: { ok: false, message: 'সার্ভারের সাথে সংযোগ করা যায়নি' },
        supabase: { ok: false, message: 'সার্ভারের সাথে সংযোগ করা যায়নি' },
      });
    } finally {
      setRunningLiveCheck(false);
    }
  };

  useEffect(() => {
    void fetchEnvStatus();
  }, []);

  const items: Array<{
    id: string;
    label: string;
    ok: boolean;
    fixBn: string;
  }> = [
    {
      id: 'GEMINI_API_KEY',
      label: 'GEMINI_API_KEY (সার্ভার AI ও ভয়েস)',
      ok: Boolean(envStatus?.geminiApiKey),
      fixBn:
        'হোস্টিং/সার্ভার ড্যাশবোর্ডের Environment Variables / Secrets-এ GEMINI_API_KEY সেট করুন।',
    },
    {
      id: 'APP_URL',
      label: 'APP_URL (ডেপ্লয় ডোমেইন ও OAuth রিডাইরেক্ট)',
      ok: Boolean(envStatus?.appUrl),
      fixBn:
        'সার্ভার Environment Variables-এ APP_URL (যেমন https://your-site.app) সেট করুন যাতে OAuth কলব্যাক সঠিক ঠিকানায় ফেরে।',
    },
    {
      id: 'AI_ADMIN_TOKEN',
      label: 'AI_ADMIN_TOKEN (প্রোডাকশন অ্যাডমিন সুরক্ষা)',
      ok: Boolean(envStatus?.aiAdminToken),
      fixBn:
        'প্রোডাকশনে /api/ai/health ও kill-switch সুরক্ষিত রাখতে সার্ভার Secrets-এ AI_ADMIN_TOKEN সেট করুন।',
    },
    {
      id: 'SUPABASE_URL',
      label: 'SUPABASE_URL ও SUPABASE_SERVICE_ROLE_KEY (সার্ভার প্রিভিউ ও ডাটাবেস)',
      ok: Boolean(envStatus?.supabaseUrl && envStatus?.supabaseServiceRoleKey),
      fixBn:
        'শেয়ার্ড ওয়েবসাইট প্রিভিউ (/preview/:id) এবং সার্ভার ডাটাবেস কাজের জন্য SUPABASE_URL ও SUPABASE_SERVICE_ROLE_KEY সেট করুন।',
    },
    {
      id: 'VITE_SUPABASE',
      label: 'VITE_SUPABASE_URL ও VITE_SUPABASE_PUBLISHABLE_KEY (ক্লায়েন্ট ক্লাউড সিঙ্ক)',
      ok: Boolean(
        (clientViteSupabaseUrl && clientViteSupabaseKey) ||
          (envStatus?.viteSupabaseUrl && envStatus?.viteSupabasePublishableKey)
      ),
      fixBn:
        'VITE_SUPABASE_URL ও VITE_SUPABASE_PUBLISHABLE_KEY বিল্ডের সময় বান্ডেলে ঢুকে—সেট করার পর অবশ্যই নতুন করে বিল্ড ও রিডেপ্লয় (Redeploy) করুন।',
    },
    {
      id: 'GOOGLE_OAUTH',
      label: 'GOOGLE_CLIENT_ID ও GOOGLE_CLIENT_SECRET (Google OAuth)',
      ok: Boolean(envStatus?.googleClientId && envStatus?.googleClientSecret),
      fixBn:
        'Google লগইন/ড্রাইভ সংযোগের জন্য সার্ভার Secrets-এ GOOGLE_CLIENT_ID ও GOOGLE_CLIENT_SECRET দিন এবং Google Console-এ কলব্যাক URL যোগ করুন।',
    },
    {
      id: 'GITHUB_OAUTH',
      label: 'GITHUB_CLIENT_ID ও GITHUB_CLIENT_SECRET (GitHub OAuth)',
      ok: Boolean(envStatus?.githubClientId && envStatus?.githubClientSecret),
      fixBn:
        'GitHub OAuth-এর জন্য সার্ভার Secrets-এ GITHUB_CLIENT_ID ও GITHUB_CLIENT_SECRET দিন এবং GitHub OAuth App-এ /api/auth/github/callback যোগ করুন।',
    },
  ];

  return (
    <SettingsCard>
      <div
        data-testid="settings-connection-check"
        className="space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--ink)]">
              সংযোগ পরীক্ষা (Deployment & Server Diagnostics)
            </h3>
            <p className="text-[11.5px] text-[var(--ink-dim)]">
              সার্ভার ও ডেপ্লয় এনভায়রনমেন্ট ভেরিয়েবল এবং লাইভ সার্ভিস স্ট্যাটাস (কোনো গোপন কী দেখানো হয় না — শুধু ✓ / ✗)
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="connection-check-refresh-btn"
              disabled={loadingHealth}
              onClick={() => void fetchEnvStatus()}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-xs font-medium text-[var(--text-2)] hover:text-[var(--text)] inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingHealth ? 'animate-spin' : ''}`} />
              <span>রিফ্রেশ</span>
            </button>
            <button
              type="button"
              data-testid="connection-check-live-btn"
              disabled={runningLiveCheck}
              onClick={() => void runLiveDiagnostics()}
              className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--settings-on-accent)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {runningLiveCheck ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : null}
              <span>লাইভ সংযোগ পরীক্ষা চালান</span>
            </button>
          </div>
        </div>

        <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-xl overflow-hidden bg-[var(--surface-2)]/40">
          {items.map((item) => (
            <div
              key={item.id}
              data-testid={`diag-env-${item.id}`}
              className="px-3 py-2.5 flex flex-col gap-1"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-[var(--ink)]">
                  {item.label}
                </span>
                <span
                  data-testid={`diag-status-${item.id}`}
                  className={`px-2 py-0.5 rounded-md text-xs font-bold inline-flex items-center gap-1 ${
                    item.ok
                      ? 'bg-emerald-500/15 text-[var(--accent-emerald)] border border-emerald-500/30'
                      : 'bg-rose-500/15 text-[var(--settings-danger)] border border-rose-500/30'
                  }`}
                >
                  {item.ok ? '✓ সংযুক্ত' : '✗ অনুপস্থিত'}
                </span>
              </div>
              {!item.ok && (
                <p className="text-[11.5px] text-amber-400/90 leading-snug">
                  করণীয়: {item.fixBn}
                </p>
              )}
            </div>
          ))}
        </div>

        {liveCheck && (
          <div
            data-testid="connection-live-results"
            className="p-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] space-y-2"
          >
            <div className="text-xs font-semibold text-[var(--ink)]">
              লাইভ সার্ভিস পরীক্ষার ফলাফল:
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <div className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-2">
                <span className="font-medium">Gemini Chat:</span>
                <span
                  data-testid="live-check-gemini-chat"
                  className={
                    liveCheck.geminiChat.ok
                      ? 'text-[var(--accent-emerald)] font-bold'
                      : 'text-[var(--settings-danger)] font-bold'
                  }
                >
                  {liveCheck.geminiChat.ok ? '✓ সচল' : '✗ ব্যর্থ'}
                </span>
              </div>
              <div className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-2">
                <span className="font-medium">Gemini TTS ভয়েস:</span>
                <span
                  data-testid="live-check-gemini-tts"
                  className={
                    liveCheck.geminiTts.ok
                      ? 'text-[var(--accent-emerald)] font-bold'
                      : 'text-[var(--settings-danger)] font-bold'
                  }
                >
                  {liveCheck.geminiTts.ok ? '✓ সচল' : '✗ ব্যর্থ'}
                </span>
              </div>
              <div className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-2">
                <span className="font-medium">Supabase DB:</span>
                <span
                  data-testid="live-check-supabase"
                  className={
                    liveCheck.supabase.ok
                      ? 'text-[var(--accent-emerald)] font-bold'
                      : 'text-[var(--settings-danger)] font-bold'
                  }
                >
                  {liveCheck.supabase.ok ? '✓ সচল' : '✗ ব্যর্থ'}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </SettingsCard>
  );
};

