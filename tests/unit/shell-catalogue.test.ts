/**
 * SHELL AUDIT - catalogue consistency.
 *
 * The tool catalogue is declared in several independent places that must agree:
 *   - app/components/ToolsPanel.tsx   allTools          (cards, GlobalSearch, ToolPageClient lookup)
 *   - app/data/toolsMeta.ts           toolsMeta         (generateStaticParams + dynamicParams=false => decides 200 vs 404!)
 *   - app/components/ToolView.tsx     toolConfigs       (labels / accept / steps; falls back to MERGE config when missing)
 *   - app/sitemap.ts                  tools[]
 *   - app/data/toolFaq.<locale>.ts    per-tool FAQ
 *   - app/data/toolBlogMap.ts         related posts
 *   - i18n/locales/<locale>.json      tools.items.<id>.*, tools.view.<id>.*
 *
 * ToolsPanel.tsx / ToolView.tsx are JSX modules that pull the whole PDF stack, so they are parsed as
 * text here; everything else is imported for real.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { toolsMeta } from '@/app/data/toolsMeta';
import { getToolFaq } from '@/app/data/toolFaq';
import { getRelatedPosts } from '@/app/data/toolBlogMap';
import { BLOG_POSTS } from '@/app/data/searchIndex';
import sitemap from '@/app/sitemap';
import { supportedLocales } from '@/i18n/config';
import { middleware } from '@/middleware';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

interface PanelTool { id: string; title: string; description: string }

function parseAllTools(): PanelTool[] {
  const src = read('app/components/ToolsPanel.tsx');
  return [...src.matchAll(/id: '([a-z0-9-]+)', title: '([^']+)', description: '([^']+)'/g)].map((m) => ({
    id: m[1],
    title: m[2],
    description: m[3],
  }));
}

function parseToolConfigIds(): string[] {
  const src = read('app/components/ToolView.tsx');
  const block = src.slice(src.indexOf('const toolConfigs'), src.indexOf('const OPTIMIZE_PROFILE_MAX_RES'));
  return [...block.matchAll(/^\s+'?([a-z0-9-]+)'?:\s*\{ acceptMultiple/gm)].map((m) => m[1]);
}

function sliceBetween(src: string, start: string, end: string): string {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error(`markers not found: ${start} .. ${end}`);
  return src.slice(a, b);
}

const allTools = parseAllTools();
const ids = allTools.map((t) => t.id);
const locales = [...supportedLocales];
const messages = Object.fromEntries(
  locales.map((l) => [l, JSON.parse(read(`i18n/locales/${l}.json`)) as Record<string, string>]),
);

describe('catalogue parsing sanity', () => {
  it('finds the 46 tools of ToolsPanel.allTools, without duplicates', () => {
    expect(ids.length).toBe(46);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('toolsMeta (drives generateStaticParams; dynamicParams=false => a missing id is a hard 404)', () => {
  it('every tool shown in ToolsPanel has a toolsMeta entry (a missing id is a hard 404)', () => {
    const missing = ids.filter((id) => !toolsMeta[id]);
    expect(missing).toEqual([]);
  });

  it('has no entries for tools that do not exist in ToolsPanel', () => {
    expect(Object.keys(toolsMeta).filter((id) => !ids.includes(id))).toEqual([]);
  });

  it('record key equals the entry id', () => {
    for (const [key, meta] of Object.entries(toolsMeta)) expect(meta.id).toBe(key);
  });

  it('titles are in sync with ToolsPanel ("Keep titles/descriptions in sync")', () => {
    const drift = allTools
      .filter((t) => toolsMeta[t.id] && toolsMeta[t.id].title !== t.title)
      .map((t) => `${t.id}: "${t.title}" vs "${toolsMeta[t.id].title}"`);
    expect(drift).toEqual([]);
  });
});

describe('ToolView.toolConfigs', () => {
  it('has a config for every tool (a missing one silently falls back to the MERGE config)', () => {
    const cfg = parseToolConfigIds();
    expect(cfg.length).toBeGreaterThanOrEqual(46);
    expect(ids.filter((id) => !cfg.includes(id))).toEqual([]);
  });

  it('every tool has its own branch in handleProcess (otherwise it hits the fake 2-second "stub" success)', () => {
    const src = read('app/components/ToolView.tsx');
    const block = sliceBetween(src, 'const handleProcess = async', 'const handleReset = ');
    expect(ids.filter((id) => !block.includes(`tool.id === '${id}'`))).toEqual([]);
  });

  it('every tool has its own branch in handleDownload (otherwise Download shows alert("This is a stub"))', () => {
    const src = read('app/components/ToolView.tsx');
    const block = sliceBetween(src, 'const handleDownload = async', 'const formatFileSize = ');
    expect(ids.filter((id) => !block.includes(`tool.id === '${id}'`))).toEqual([]);
  });
});

describe('sitemap.xml', () => {
  const urls = sitemap().map((e) => e.url);

  it('lists every tool for every locale', () => {
    const missing: string[] = [];
    for (const locale of locales) {
      for (const id of ids) {
        const u = `https://editorapdf.com/${locale}/tools/${id}`;
        if (!urls.includes(u)) missing.push(`/${locale}/tools/${id}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('lists no tool URL that is not in the catalogue', () => {
    const toolUrls = urls.filter((u) => /\/tools\/[^/]+$/.test(u));
    const unknown = toolUrls.filter((u) => !ids.includes(u.split('/').pop()!));
    expect(unknown).toEqual([]);
  });
});

describe('per-tool FAQ', () => {
  for (const locale of locales) {
    it(`${locale}: every tool has FAQ entries`, () => {
      const missing = ids.filter((id) => getToolFaq(id, locale).length === 0);
      expect(missing).toEqual([]);
    });
  }
});

describe('related blog posts', () => {
  it('every tool resolves to at least one existing post', () => {
    expect(ids.filter((id) => getRelatedPosts(id).length === 0)).toEqual([]);
  });

  it('every slug referenced by TOOL_BLOG_MAP exists in BLOG_POSTS', () => {
    const src = read('app/data/toolBlogMap.ts');
    const block = sliceBetween(src, 'const TOOL_BLOG_MAP', 'const FALLBACK_SLUGS');
    const slugs = new Set([...block.matchAll(/'([a-z0-9-]+)'(?=\s*[,\]])/g)].map((m) => m[1]));
    const known = new Set(BLOG_POSTS.map((p) => p.slug));
    expect([...slugs].filter((s) => !known.has(s))).toEqual([]);
  });
});

describe('i18n keys', () => {
  for (const locale of locales) {
    it(`${locale}: tools.items.<id>.title / .desc exist for every tool`, () => {
      const missing: string[] = [];
      for (const id of ids) {
        for (const k of [`tools.items.${id}.title`, `tools.items.${id}.desc`]) {
          if (!messages[locale][k]?.trim()) missing.push(k);
        }
      }
      expect(missing).toEqual([]);
    });
  }

  for (const locale of locales.filter((l) => l !== 'en')) {
    it(`${locale}: tools.view.<id>.uploadLabel / uploadDescription / actionLabel / resultLabel / steps.1-3 exist for every tool`, () => {
      const missing: string[] = [];
      for (const id of ids) {
        for (const leaf of ['uploadLabel', 'uploadDescription', 'actionLabel', 'resultLabel', 'steps.1', 'steps.2', 'steps.3']) {
          const k = `tools.view.${id}.${leaf}`;
          if (!messages[locale][k]?.trim()) missing.push(k);
        }
      }
      expect(missing).toEqual([]);
    });
  }

  for (const locale of locales.filter((l) => l !== 'en')) {
    it(`${locale}: every literal tr('key', …) used by ToolView for a catalogue tool is translated`, () => {
      const src = read('app/components/ToolView.tsx');
      const keys = new Set([...src.matchAll(/\btr\(\s*'([a-zA-Z0-9_.-]+)'/g)].map((m) => m[1]));
      // Settings panels of tools that are not in the catalogue (unreachable) do not matter to users.
      const unreachable = /^tools\.(stamp|batesNumbering|colorSpace|pdfStatistics|linearize|pdfA|pdfX|fillSign|validate)\./;
      const missing = [...keys].filter((k) => !unreachable.test(k) && !(k in messages[locale]));
      expect(missing).toEqual([]);
    });
  }
});

describe('links to tools from other content', () => {
  // Renamed IDs still appear in some legacy links.
  const REDIRECTED_IDS: Record<string, string> = { 'edit-metadata': 'metadata' };

  it('every hard-coded /tools/<id> link in app/ points at a tool that exists (or at a redirected legacy id)', () => {
    for (const [legacy, target] of Object.entries(REDIRECTED_IDS)) {
      const request = new NextRequest(`https://editorapdf.com/en/tools/${legacy}`);
      const response = middleware(request);
      expect(response?.status).toBe(308);
      expect(response?.headers.get('location')).toBe(`https://editorapdf.com/en/tools/${target}`);
      expect(ids, `redirect target /tools/${target}`).toContain(target);
    }
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (/\.(tsx?|json)$/.test(ent.name)) {
          const src = fs.readFileSync(p, 'utf8');
          for (const m of src.matchAll(/\/tools\/([a-z0-9]+(?:-[a-z0-9]+)*)/g)) {
            if (!ids.includes(m[1]) && !REDIRECTED_IDS[m[1]]) offenders.push(`${path.relative(ROOT, p)} -> /tools/${m[1]}`);
          }
        }
      }
    };
    walk(path.join(ROOT, 'app'));
    expect([...new Set(offenders)]).toEqual([]);
  });

  it('GlobalSearch computes the number of tools and articles instead of hard-coding it', () => {
    const src = read('app/components/GlobalSearch.tsx');
    expect(src).not.toMatch(/across \d+ tools and \d+ articles/);
    expect(src).toContain("'{tools}', String(allTools.length)");
    expect(src).toContain("'{articles}', String(BLOG_POSTS.length)");
    // and the English hint still reads naturally once filled in
    const hint = messages.en['search.hint'].replace('{tools}', String(ids.length)).replace('{articles}', String(BLOG_POSTS.length));
    expect(hint).toBe(`Type to search across ${ids.length} tools and ${BLOG_POSTS.length} articles`);
  });
});
