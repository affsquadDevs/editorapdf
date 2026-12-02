/**
 * SHELL AUDIT - static checks of the shared ToolView.tsx mechanics (handleFiles / handleRemoveFile /
 * handleReset / handleDownload). ToolView is a 5.8k-line JSX client component that pulls the whole PDF
 * stack, so it is analysed as text here; the behaviour itself is exercised in
 * tests/e2e/shell-upload.e2e.test.ts and tests/e2e/shell-state.e2e.test.ts.
 *
 * The checks follow one level of helper calls, so a fix that moves the resets into e.g.
 * `resetPerFileState()` still satisfies them.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const src = fs.readFileSync(path.join(ROOT, 'app/components/ToolView.tsx'), 'utf8');

function between(start: string, end: string): string {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error(`markers not found: ${start} .. ${end}`);
  return src.slice(a, b);
}

/** Body of `const <name> = (...) => {` / `function <name>(` up to the next top-level component declaration. */
function helperBody(name: string): string {
  const m = new RegExp(`\\n  (?:const ${name} = |function ${name}\\()`).exec(src);
  if (!m) return '';
  const rest = src.slice(m.index + 1);
  const next = rest.slice(10).search(/\n  (?:const \w+ = |function \w+\()/);
  return next < 0 ? rest : rest.slice(0, next + 10);
}

/** Handler text plus the bodies of the local helpers it calls (one level). */
function withHelpers(body: string): string {
  const called = new Set([...body.matchAll(/\b(reset\w*|clear\w*)\(/g)].map((m) => m[1]));
  return body + [...called].map(helperBody).join('\n');
}

const states = [...src.matchAll(/const \[(\w+), (set\w+)\] = useState/g)].map((m) => ({ name: m[1], setter: m[2] }));
const handleFiles = withHelpers(between('const handleFiles = useCallback', 'const handleDrop = useCallback'));
const handleRemoveFile = withHelpers(between('const handleRemoveFile = ', '// Validate page range in real-time'));
const handleReset = withHelpers(between('const handleReset = () => {', 'const handleDownload = async'));
const handleDownload = between('const handleDownload = async', 'const formatFileSize = ');

describe('parsing sanity', () => {
  it('finds the useState hooks and the handlers', () => {
    expect(states.length).toBeGreaterThan(60);
    expect(handleFiles).toContain('setFiles');
    expect(handleRemoveFile).toContain('setFiles');
    expect(handleReset).toContain('setFiles([])');
  });
});

describe('handleReset ("Start Over")', () => {
  // transient UI flag / deliberately persisted (localStorage) state
  const EXEMPT = new Set(['isDragging', 'watermarks']);

  it('resets EVERY per-run state hook (via resetToolState)', () => {
    const forgotten = states.filter((s) => !EXEMPT.has(s.name) && !handleReset.includes(`${s.setter}(`)).map((s) => s.name);
    expect(forgotten).toEqual([]);
  });

  it('clears every result buffer, the file list and the error', () => {
    for (const setter of [
      'setFiles', 'setIsComplete', 'setIsProcessing', 'setMergedPdfBytes', 'setSplitPdfResults',
      'setProcessedPdfBytes', 'setProcessedText', 'setProcessedCsvFiles', 'setImageResults', 'setError',
    ]) {
      expect(handleReset, setter).toContain(`${setter}(`);
    }
  });
});

describe('handleFiles', () => {
  it('production builds strip console.log', () => {
    const cfg = fs.readFileSync(path.join(ROOT, 'next.config.js'), 'utf8');
    expect(cfg).toMatch(/removeConsole:\s*process\.env\.NODE_ENV === 'production'/);
  });

  it('has no stray debug output (console.log(1))', () => {
    expect(handleFiles).not.toMatch(/console\.log\(1\)/);
  });

  it('validates by extension and magic bytes, never by File.type', () => {
    expect(handleFiles).toContain('isAcceptedFile(');
    expect(src).toContain('matches: hasPdfHeader');
    expect(handleFiles).not.toMatch(/\.type === 'application\/pdf'/);
  });

  it('uses one shared loader (loadPdfLib via loadPageCount) for the page-count tools', () => {
    expect(handleFiles).toContain('loadPageCount(');
    expect(src).toMatch(/const loadPageCount = useCallback[\s\S]*?loadPdfLib\(/);
    expect(handleFiles).not.toContain('PDFDocument.load(');
  });

  it('ignores new files while a run is in flight and resets the file input value', () => {
    expect(handleFiles).toContain('isProcessingRef.current');
    expect(src).toContain("e.target.value = '';");
  });

  it('page-count loading does not depend on File.type', () => {
    const gated = handleFiles.match(/validFiles\[0\]\.type === 'application\/pdf'/g) ?? [];
    expect(gated.length).toBe(0);
  });
});

describe('handleRemoveFile', () => {
  it('clears the error banner that belonged to the removed file', () => {
    expect(handleRemoveFile).toContain('setError(');
  });
});

describe('handleDownload', () => {
  it('has a branch for every catalogue tool (no alert("This is a stub") for a visible tool)', () => {
    const panel = fs.readFileSync(path.join(ROOT, 'app/components/ToolsPanel.tsx'), 'utf8');
    const ids = [...panel.matchAll(/id: '([a-z0-9-]+)', title: '/g)].map((m) => m[1]);
    expect(ids.length).toBe(46);
    expect(ids.filter((id) => !handleDownload.includes(`tool.id === '${id}'`))).toEqual([]);
  });

  it('strips the source extension case-insensitively for PDF inputs (Report.PDF -> Report_x.pdf)', () => {
    const insensitive = handleDownload.match(/name\.replace\(\/\\\.pdf\$\/i, ''\)/g) ?? [];
    const caseSensitive = handleDownload.match(/name\.replace\(\/\\\.pdf\$\/, ''\)/g) ?? [];
    expect(insensitive.length).toBeGreaterThan(10);
    expect(caseSensitive.length).toBe(0);
  });
});
