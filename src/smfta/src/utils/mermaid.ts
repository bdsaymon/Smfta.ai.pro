/**
 * SMFTA Pro — Mermaid diagram rendering helper (v3, 2026-11-30)
 *
 * Renders ```mermaid fenced blocks and .mmd artifacts as real diagrams.
 * The `mermaid` package is loaded lazily (dynamic import) ONLY when a
 * diagram is actually rendered, so chats without diagrams never pay for it.
 *
 * Safety: mermaid is initialised with securityLevel 'strict' (DOMPurify
 * sanitisation, no raw HTML) and the source is pre-sanitised here — any
 * `click` directive pointing at an external / javascript: URL and any
 * inline <script> is stripped before render, so a diagram can never fetch
 * an external resource or run script. On ANY failure (package missing,
 * parse error, no DOM) the caller falls back to the plain code view —
 * rendering never throws.
 *
 * NOTE: `mermaid` is a declared dependency (package.json ^11.4.0) but is
 * NOT installed in this workspace yet (no `bun install` run here) — the
 * dynamic import fails cleanly until install, and the fallback path covers
 * it. The ^11.4.0 range resolves to the latest 11.x (11.17.x at time of
 * writing), which is >= 11.16.1 where the known mermaid CVEs
 * (prototype pollution / CSS injection / DoS) are patched.
 */

export type MermaidRenderResult =
  | { ok: true; svg: string }
  | { ok: false; error: string };

/** Mermaid init config: strict sanitisation + Claude dark theme. */
export const MERMAID_INIT_CONFIG = {
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'dark',
  themeVariables: {
    // Claude warm dark theme: dark #1b1a18 surface, terracotta #d97757 accent.
    background: '#1b1a18',
    primaryColor: '#d97757',
    primaryBorderColor: '#d97757',
    primaryTextColor: '#f4f1ea',
    secondaryColor: '#26241f',
    tertiaryColor: '#26241f',
    lineColor: '#a8a29e',
    textColor: '#f4f1ea',
    fontFamily: 'inherit',
  },
} as const;

/** True for `mermaid` / `mmd` fence languages (case-insensitive). */
export function isMermaidLanguage(lang?: string): boolean {
  const l = String(lang || '')
    .trim()
    .toLowerCase();
  return l === 'mermaid' || l === 'mmd';
}

/**
 * Defence-in-depth sanitiser, run BEFORE mermaid sees the source
 * (mermaid's own strict/DOMPurify pass is the second layer):
 * - drops `click <node> <url>` lines whose target is an external URL or
 *   a javascript: URI (mermaid click directives can otherwise navigate);
 * - strips any literal <script / javascript: / on* = attribute text.
 * Diagram syntax itself (graph/flowchart/sequence/class/…) is untouched.
 */
export function sanitizeMermaidSource(source: string): string {
  const raw = String(source || '');
  return raw
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      // Any `click` directive mentioning an external URL or a javascript:
      // URI is dropped — mermaid click targets can otherwise navigate or
      // fetch when the diagram is clicked.
      if (/^click\b/i.test(trimmed) && /(https?:|javascript:|\/\/)/i.test(trimmed)) {
        return false;
      }
      return true;
    })
    .join('\n')
    .replace(/<\s*script[\s>]/gi, '')
    .replace(/<\/\s*script\s*>/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/\son\w+\s*=/gi, ' ');
}

type MermaidApi = {
  initialize: (config: Record<string, unknown>) => void;
  render: (
    id: string,
    text: string
  ) => Promise<{ svg: string; bindFunctions?: unknown }>;
};

let mermaidInit: Promise<MermaidApi> | null = null;

/** Lazy-loads mermaid once and initialises it; rejects if unavailable. */
function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidInit) {
    mermaidInit = (async (): Promise<MermaidApi> => {
      const mod = (await import('mermaid')) as unknown as {
        default?: MermaidApi;
      } & MermaidApi;
      const api: MermaidApi = (mod.default ?? mod) as MermaidApi;
      if (typeof api?.initialize !== 'function' || typeof api?.render !== 'function') {
        throw new Error('mermaid module does not expose initialize/render');
      }
      api.initialize({
        ...(MERMAID_INIT_CONFIG as unknown as Record<string, unknown>),
      });
      return api;
    })().catch((err: unknown) => {
      // Reset so a later retry can succeed (e.g. after `bun install`).
      mermaidInit = null;
      throw err;
    });
  }
  return mermaidInit;
}

/**
 * Renders mermaid source to an SVG string. Never throws — any failure
 * (missing package, parse error, no DOM) returns { ok: false, error } and
 * the caller must show the source as a code block instead.
 * `diagramId` must be unique per rendered diagram on the page.
 */
export async function renderMermaidToSvg(
  source: string,
  diagramId: string
): Promise<MermaidRenderResult> {
  const clean = sanitizeMermaidSource(source);
  if (!clean.trim()) {
    return { ok: false, error: 'Empty mermaid diagram' };
  }
  if (typeof document === 'undefined') {
    return { ok: false, error: 'No DOM available for mermaid rendering' };
  }
  try {
    const mermaid = await loadMermaid();
    const { svg } = await mermaid.render(diagramId, clean);
    if (!svg || !svg.includes('<svg')) {
      return { ok: false, error: 'Mermaid returned no SVG output' };
    }
    return { ok: true, svg };
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Mermaid render failed';
    return { ok: false, error: message };
  }
}
