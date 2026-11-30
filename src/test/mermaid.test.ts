import { describe, it, expect } from 'vitest';
import {
  isMermaidLanguage,
  renderMermaidToSvg,
  sanitizeMermaidSource,
  MERMAID_INIT_CONFIG,
} from '../smfta/src/utils/mermaid';
import { SUPPORTED_ARTIFACT_EXTENSIONS } from '../smfta/src/services/artifactManager';
import {
  extractFileArtifacts,
  inferLanguageFromFilenameOrType,
} from '../smfta/src/utils/fileArtifacts';
import {
  isPreviewableLanguage,
  normalizePreviewLang,
} from '../smfta/src/components/ClaudeArtifactPanel';
import {
  buildChunkFetchPayload,
  buildOcrCoverageNote,
  buildQueryAwareDocumentPayload,
  indexDocumentIntoChunks,
  buildDocumentOutline,
  parseChunkFetchRequest,
  type ReadDocumentResult,
} from '../smfta/src/utils/documentReader';
import { CHAT_GUARD_LIMITS } from '../smfta/server/engine/requestGuard';
import { ENGINE_DEFAULTS } from '../smfta/server/engine/defaults';
import {
  CODE_BLOCK_COLLAPSE_CHAR_LIMIT,
  CODE_BLOCK_COLLAPSE_LINE_LIMIT,
} from '../smfta/src/utils/chatDisplay';

const SAMPLE_DIAGRAM = 'graph TD;\n  A[Start] --> B{Decision};\n  B -->|Yes| C[Done];';

describe('Mermaid render helper', () => {
  it('detects mermaid / mmd fence languages', () => {
    expect(isMermaidLanguage('mermaid')).toBe(true);
    expect(isMermaidLanguage('mmd')).toBe(true);
    expect(isMermaidLanguage('Mermaid')).toBe(true);
    expect(isMermaidLanguage(' mermaid ')).toBe(true);
    expect(isMermaidLanguage('js')).toBe(false);
    expect(isMermaidLanguage('html')).toBe(false);
    expect(isMermaidLanguage('')).toBe(false);
    expect(isMermaidLanguage(undefined)).toBe(false);
  });

  it('uses strict security + dark theme matching the Claude theme', () => {
    expect(MERMAID_INIT_CONFIG.securityLevel).toBe('strict');
    expect(MERMAID_INIT_CONFIG.theme).toBe('dark');
    expect(MERMAID_INIT_CONFIG.startOnLoad).toBe(false);
  });

  it('sanitises click directives pointing at external / script targets', () => {
    const dirty = [
      'graph TD;',
      '  A[Start] --> B[End];',
      '  click A href "https://evil.example/x"',
      "  click B call javascript:alert(1)",
      '  click C "http://evil.example/y"',
      '  <script>alert(1)</script>',
    ].join('\n');
    const clean = sanitizeMermaidSource(dirty);
    expect(clean).toContain('graph TD;');
    expect(clean).toContain('A[Start] --> B[End];');
    expect(clean).not.toContain('evil.example');
    expect(clean).not.toContain('javascript:');
    expect(clean).not.toContain('<script>');
  });

  it('keeps safe diagram syntax and safe click callbacks untouched', () => {
    const safe = [
      'sequenceDiagram;',
      '  Alice->>Bob: Hello;',
      '  click A call onNodeClick',
    ].join('\n');
    expect(sanitizeMermaidSource(safe)).toBe(safe);
  });

  it('falls back (never throws) when the mermaid package is unavailable', async () => {
    // mermaid is a declared dependency but not installed in this workspace
    // yet — the lazy dynamic import must fail cleanly into { ok: false }.
    const res = await renderMermaidToSvg(SAMPLE_DIAGRAM, 'test-diagram-1');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(typeof res.error).toBe('string');
      expect(res.error.length).toBeGreaterThan(0);
    }
  });

  it('rejects empty diagrams without loading mermaid', async () => {
    const res = await renderMermaidToSvg('   \n ', 'test-diagram-2');
    expect(res).toEqual({ ok: false, error: 'Empty mermaid diagram' });
  });
});

describe('Mermaid artifact support', () => {
  it('lists mermaid / mmd in SUPPORTED_ARTIFACT_EXTENSIONS', () => {
    expect(SUPPORTED_ARTIFACT_EXTENSIONS).toContain('mermaid');
    expect(SUPPORTED_ARTIFACT_EXTENSIONS).toContain('mmd');
  });

  it('infers mermaid language from .mmd filenames', () => {
    expect(inferLanguageFromFilenameOrType('diagram.mmd')).toBe('mermaid');
    expect(inferLanguageFromFilenameOrType('flow.mmd', 'mermaid')).toBe(
      'mermaid'
    );
  });

  it('extracts <file> mermaid artifacts with lang mermaid', () => {
    const input = `<file path="diagram.mmd" title="System Flow" type="mermaid">\n${SAMPLE_DIAGRAM}\n</file>`;
    const res = extractFileArtifacts(input);
    expect(res.artifacts).toHaveLength(1);
    expect(res.artifacts[0].filename).toBe('diagram.mmd');
    expect(res.artifacts[0].lang).toBe('mermaid');
    expect(res.artifacts[0].content).toContain('graph TD;');
    expect(res.processedText).toContain('[[SMFTA_ARTIFACT_0]]');
  });

  it('treats mermaid as a previewable language', () => {
    expect(isPreviewableLanguage('mermaid', SAMPLE_DIAGRAM)).toBe(true);
    expect(isPreviewableLanguage('mmd', SAMPLE_DIAGRAM)).toBe(true);
    expect(normalizePreviewLang('diagram.mmd')).toBe('mermaid');
    expect(normalizePreviewLang('mermaid')).toBe('mermaid');
  });
});

describe('Chunk-fetch on demand', () => {
  function makeDoc(): ReadDocumentResult {
    const lines = Array.from(
      { length: 300 },
      (_, i) =>
        `Line ${i + 1}: content for chunk testing — padding text to reach length.`
    );
    const text = lines.join('\n');
    const chunks = indexDocumentIntoChunks(text);
    return {
      name: 'test.txt',
      sizeBytes: text.length,
      type: 'TXT',
      charCount: text.length,
      summary: 'test',
      content: text,
      rawContent: text,
      readComplete: false,
      isTruncated: true,
      totalChars: text.length,
      includedChars: 4000,
      omittedChars: text.length - 4000,
      coverageRatio: 0.3,
      totalChunks: chunks.length,
      includedChunks: 1,
      chunks,
      structuralOutline: buildDocumentOutline(chunks),
    };
  }

  it('parses chunk requests in Bangla and English', () => {
    expect(parseChunkFetchRequest('chunk 12 দেখাও')).toEqual({
      kind: 'chunk',
      index: 12,
    });
    expect(parseChunkFetchRequest('chunk 12')).toEqual({
      kind: 'chunk',
      index: 12,
    });
    expect(parseChunkFetchRequest('show chunk 3 please')).toEqual({
      kind: 'chunk',
      index: 3,
    });
    expect(parseChunkFetchRequest('চাঙ্ক ২ দেখাও')).toEqual({
      kind: 'chunk',
      index: 2,
    });
    expect(parseChunkFetchRequest('লাইন ৪০-৮০ দেখাও')).toEqual({
      kind: 'lines',
      startLine: 40,
      endLine: 80,
    });
    expect(parseChunkFetchRequest('lines 120-200')).toEqual({
      kind: 'lines',
      startLine: 120,
      endLine: 200,
    });
    expect(parseChunkFetchRequest('line 57')).toEqual({
      kind: 'lines',
      startLine: 57,
      endLine: 57,
    });
  });

  it('ignores long prompts that merely mention a chunk number', () => {
    expect(parseChunkFetchRequest('hello')).toBeNull();
    expect(
      parseChunkFetchRequest(
        'Please explain chunk 12 of the document in detail and also summarise the whole thing for me, because I need to understand the architecture before the meeting tomorrow with the whole team, and please include examples from the second half as well as the key decisions.'
      )
    ).toBeNull();
  });

  it('sends only the requested chunk', () => {
    const doc = makeDoc();
    expect(doc.totalChunks).toBeGreaterThan(2);
    const payload = buildChunkFetchPayload(doc, 'chunk 2 দেখাও');
    expect(payload).not.toBeNull();
    expect(payload).toContain('[CHUNK FETCH:');
    expect(payload).toContain('chunk 2/');
    // Only chunk 2 content: line 1 (chunk 1) and a late line (chunk 3+) absent.
    expect(payload).not.toContain('Line 1:');
    expect(payload).not.toContain('Line 300:');
  });

  it('says so honestly when the chunk does not exist (never invents)', () => {
    const doc = makeDoc();
    const payload = buildChunkFetchPayload(doc, 'chunk 99');
    expect(payload).not.toBeNull();
    expect(payload).toContain('not found');
    expect(payload).toContain(`1–${doc.totalChunks}`);
  });

  it('trims a line-range request to exactly those lines', () => {
    const doc = makeDoc();
    const payload = buildChunkFetchPayload(doc, 'lines 10-12');
    expect(payload).not.toBeNull();
    expect(payload).toContain('Line 10:');
    expect(payload).toContain('Line 12:');
    expect(payload).not.toContain('Line 9:');
    expect(payload).not.toContain('Line 13:');
  });

  it('routes chunk requests through buildQueryAwareDocumentPayload', () => {
    const doc = makeDoc();
    const payload = buildQueryAwareDocumentPayload(doc, 'chunk 2');
    expect(payload.startsWith('[CHUNK FETCH:')).toBe(true);
    expect(payload).toContain('chunk 2/');
  });

  it('returns null for non chunk-fetch queries', () => {
    const doc = makeDoc();
    expect(buildChunkFetchPayload(doc, 'summarise this document')).toBeNull();
  });
});

describe('OCR coverage note', () => {
  it('labels OCR pages with language in the coverage report', () => {
    const note = buildOcrCoverageNote({
      ocrPages: [3, 7],
      ocrLang: 'ben',
      ocrFailedPages: [],
      ocrSkippedPages: [],
    });
    expect(note).toContain('[OCR:');
    expect(note).toContain('ben');
    expect(note).toContain('2 page(s)');
  });

  it('reports failed / skipped OCR pages honestly', () => {
    const note = buildOcrCoverageNote({
      ocrPages: [],
      ocrLang: null,
      ocrFailedPages: [5],
      ocrSkippedPages: [21, 22],
    });
    expect(note).toContain('page(s): 5');
    expect(note).toContain('NOT read');
    expect(note).toContain('21, 22');
  });

  it('is empty when OCR was never attempted', () => {
    expect(
      buildOcrCoverageNote({
        ocrPages: [],
        ocrLang: null,
        ocrFailedPages: [],
        ocrSkippedPages: [],
      })
    ).toBe('');
  });
});

describe('Raised message limits (v3, consistent across layers)', () => {
  it('request guard admits 120k per message / 480k total', () => {
    expect(CHAT_GUARD_LIMITS.maxMessageChars).toBe(120_000);
    expect(CHAT_GUARD_LIMITS.maxTotalChars).toBe(480_000);
  });

  it('engine default matches the guard', () => {
    expect(ENGINE_DEFAULTS.MAX_USER_MESSAGE_CHARS).toBe(120_000);
  });
});

describe('Chat code collapse limits unchanged (v1)', () => {
  it('keeps 50 lines / 4000 chars', () => {
    expect(CODE_BLOCK_COLLAPSE_LINE_LIMIT).toBe(50);
    expect(CODE_BLOCK_COLLAPSE_CHAR_LIMIT).toBe(4000);
  });
});
