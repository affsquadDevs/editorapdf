/**
 * SHELL AUDIT - middleware.ts locale routing for tool URLs (+ i18n/config helpers it relies on).
 */
import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';
import { isEditorPathname } from '@/app/lib/editorRoute';
import { detectPreferredLocale, normalizeLocale, isSupportedLocale } from '@/i18n/config';

const ORIGIN = 'https://editorapdf.com';

function run(pathAndQuery: string, headers: Record<string, string> = {}) {
  const req = new NextRequest(`${ORIGIN}${pathAndQuery}`, { headers });
  const res = middleware(req);
  return {
    status: res?.status,
    location: res?.headers.get('location') ?? null,
    rewrite: res?.headers.get('x-middleware-rewrite') ?? null,
    xLocale: res?.headers.get('x-middleware-request-x-locale') ?? null,
    xPathname: res?.headers.get('x-middleware-request-x-pathname') ?? null,
  };
}

describe('legacy /tools/<id> URLs', () => {
  it('redirects to the default locale when nothing is known about the visitor (307)', () => {
    const r = run('/tools/merge');
    expect(r.status).toBe(307);
    expect(r.location).toBe(`${ORIGIN}/en/tools/merge`);
  });

  it('redirects /tools (index) too', () => {
    expect(run('/tools').location).toBe(`${ORIGIN}/en/tools`);
  });

  it('honours the NEXT_LOCALE cookie', () => {
    expect(run('/tools/merge', { cookie: 'NEXT_LOCALE=de' }).location).toBe(`${ORIGIN}/de/tools/merge`);
  });

  it('cookie wins over Accept-Language', () => {
    const r = run('/tools/split', { cookie: 'NEXT_LOCALE=it', 'accept-language': 'uk-UA,uk;q=0.9' });
    expect(r.location).toBe(`${ORIGIN}/it/tools/split`);
  });

  it('honours Accept-Language when the first entry is supported', () => {
    expect(run('/tools/merge', { 'accept-language': 'uk-UA,uk;q=0.9,en;q=0.8' }).location).toBe(`${ORIGIN}/uk/tools/merge`);
  });

  it('crawlers always get a permanent redirect to the default locale', () => {
    const r = run('/tools/merge', { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'accept-language': 'uk' });
    expect(r.status).toBe(308);
    expect(r.location).toBe(`${ORIGIN}/en/tools/merge`);
  });

  it('Accept-Language "pl-PL,pl;q=0.9,uk;q=0.8,en;q=0.7" picks uk (first SUPPORTED language)', () => {
    const r = run('/tools/merge', { 'accept-language': 'pl-PL,pl;q=0.9,uk;q=0.8,en;q=0.7' });
    expect(r.location).toBe(`${ORIGIN}/uk/tools/merge`);
  });

  it('the query string survives the locale redirect', () => {
    const r = run('/tools/merge?utm_source=newsletter&utm_campaign=spring');
    expect(r.location).toBe(`${ORIGIN}/en/tools/merge?utm_source=newsletter&utm_campaign=spring`);
  });
});

describe('locale-prefixed tool URLs', () => {
  for (const locale of ['en', 'uk', 'de', 'es', 'fr', 'it']) {
    it(`/${locale}/tools/merge passes through (no redirect, no rewrite) with x-locale=${locale}`, () => {
      const r = run(`/${locale}/tools/merge`, { 'accept-language': 'fr' });
      expect(r.location).toBeNull();
      expect(r.rewrite).toBeNull();
      expect(r.xLocale).toBe(locale);
      expect(r.xPathname).toBe(`/${locale}/tools/merge`);
    });
  }

  it('does not redirect-loop: the redirect target of a legacy URL is itself a pass-through', () => {
    const first = run('/tools/compress', { 'accept-language': 'es' });
    const target = new URL(first.location!);
    const second = run(target.pathname, { 'accept-language': 'es' });
    expect(second.location).toBeNull();
  });

  it('a tool whose id starts like a locale-aware prefix is not mangled (/en/tools/edit…)', () => {
    expect(run('/en/tools/extract-pages').location).toBeNull();
  });

  it('an unsupported locale prefix is left alone (the app answers 404)', () => {
    const r = run('/pt/tools/merge');
    expect(r.location).toBeNull();
  });

  it('permanently redirects a published guide alias in the same locale and keeps its query', () => {
    const r = run('/fr/reverse-page-order?utm_source=guide', { 'accept-language': 'en' });
    expect(r.status).toBe(308);
    expect(r.location).toBe(`${ORIGIN}/fr/tools/reverse-order?utm_source=guide`);
  });
});

describe('editor URLs', () => {
  it.each(['/fr/EDIT', '/fr/%65dit', '/%66r/edit', '/FR/edit', '/fr/edit-pdf', '/fr%2Fedit', '/fr/edit%2F'])('%s redirects to the exact localized editor URL', (alias) => {
    const response = run(`${alias}?tab=tools&ref=guide`, { cookie: 'NEXT_LOCALE=de' });
    expect(response.status).toBe(308);
    expect(response.location).toBe(`${ORIGIN}/fr/edit?tab=tools&ref=guide`);
    expect(isEditorPathname(alias)).toBe(true);
  });

  it.each(['/edit', '/EDIT', '/%65dit', '/edit-pdf'])('%s keeps locale negotiation for an unlocalized visit', (alias) => {
    const response = run(`${alias}?tab=tools`, { cookie: 'NEXT_LOCALE=de', 'accept-language': 'fr' });
    expect(response.status).toBe(307);
    expect(response.location).toBe(`${ORIGIN}/de/edit?tab=tools`);
  });

  it('passes through the exact editor URL and excludes unrelated paths from editor matching', () => {
    const response = run('/fr/edit?tab=tools');
    expect(response.location).toBeNull();
    expect(response.xLocale).toBe('fr');
    expect(isEditorPathname('/fr/tools/edit')).toBe(false);
    expect(isEditorPathname('/fr/%ZZedit')).toBe(false);
  });
});

describe('i18n/config.detectPreferredLocale', () => {
  it('returns the default for an empty header', () => {
    expect(detectPreferredLocale(null)).toBe('en');
    expect(detectPreferredLocale('')).toBe('en');
  });

  it('maps a region variant to its base locale', () => {
    expect(detectPreferredLocale('de-AT,de;q=0.9')).toBe('de');
  });

  it('skips unsupported languages instead of returning the default on the first one', () => {
    expect(detectPreferredLocale('ja,de;q=0.8')).toBe('de');
    expect(detectPreferredLocale('pl-PL,pl;q=0.9,uk;q=0.8,en;q=0.7')).toBe('uk');
  });

  it('honours the q weights (a later entry with a higher q wins)', () => {
    expect(detectPreferredLocale('fr;q=0.5,de;q=0.9')).toBe('de');
    expect(detectPreferredLocale('ua,en;q=0.5')).toBe('uk');
  });

  it('normalizeLocale / isSupportedLocale basics', () => {
    expect(normalizeLocale('UK-ua')).toBe('uk');
    expect(normalizeLocale('ua')).toBe('uk');
    expect(normalizeLocale('xx')).toBe('en');
    expect(isSupportedLocale('fr')).toBe(true);
    expect(isSupportedLocale('pt')).toBe(false);
  });
});
