/**
 * Reachability audit for the "hidden" tools (ToolView branch + lib exist, but the tool is not in the
 * catalogue). Static analysis only - the live-server counterpart is tests/e2e/hidden.routing.e2e.test.ts.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { toolsMeta } from '@/app/data/toolsMeta';
import { HIDDEN_TOOL_IDS } from './hidden.helpers';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(tsx?|json|mjs|js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** ids declared in ToolsPanel.tsx `allTools` (parsed textually: importing the component pulls in all of ToolView). */
function catalogueIds(): string[] {
  const src = read('app/components/ToolsPanel.tsx');
  return [...src.matchAll(/\bid:\s*'([a-z0-9-]+)',\s*title:/g)].map((m) => m[1]);
}

describe('hidden tools - reachability', () => {
  it('sanity: the catalogue parser finds the public tools', () => {
    const ids = catalogueIds();
    expect(ids).toContain('merge');
    expect(ids.length).toBeGreaterThan(40);
  });

  it('none of the 16 hidden tool ids is in ToolsPanel.allTools (so ToolPageClient renders "Tool Not Found")', () => {
    const ids = new Set(catalogueIds());
    expect(HIDDEN_TOOL_IDS.filter((id) => ids.has(id))).toEqual([]);
  });

  it('none of the 16 hidden tool ids is in toolsMeta (dynamicParams=false => /<locale>/tools/<id> is a hard 404)', () => {
    expect(HIDDEN_TOOL_IDS.filter((id) => id in toolsMeta)).toEqual([]);
    expect(read('app/[locale]/tools/[toolId]/page.tsx')).toMatch(/export const dynamicParams = false/);
  });

  it('every hidden tool still has a live handleProcess branch in ToolView.tsx (dead code shipped to every tool page)', () => {
    const src = read('app/components/ToolView.tsx');
    for (const id of HIDDEN_TOOL_IDS) {
      expect(src, id).toContain(`tool.id === '${id}'`);
    }
  });
});

describe('hidden tools - links pointing at them', () => {
  const valid = new Set(Object.keys(toolsMeta));
  const files = [...walk(path.join(ROOT, 'app')), ...walk(path.join(ROOT, 'i18n'))];
  const links: Array<{ file: string; line: number; id: string }> = [];
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((text, idx) => {
      for (const m of text.matchAll(/['"`(]\/(?:[a-z]{2}\/)?tools\/([a-z0-9-]+)['"`)#?]/g)) {
        links.push({ file: path.relative(ROOT, file), line: idx + 1, id: m[1] });
      }
    });
  }

  it('sanity: the scanner sees internal tool links', () => {
    expect(links.length).toBeGreaterThan(50);
    expect(links.some((l) => l.id === 'merge')).toBe(true);
  });

  it('BUG: no internal link may point at a /tools/<id> that does not exist (blog posts link to /tools/ocr and /tools/edit-metadata -> 404)', () => {
    const broken = links.filter((l) => !valid.has(l.id));
    expect(broken.map((l) => `${l.file}:${l.line} -> /tools/${l.id}`)).toEqual([]);
  });
});
