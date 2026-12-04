import { NextRequest, NextResponse } from 'next/server';
import { defaultLocale, detectPreferredLocale, isSupportedLocale, normalizeLocale } from './i18n/config';
import { matchEditorPathname } from './app/lib/editorRoute';

const LOCALE_AWARE_SECTIONS = new Set([
	'about', 'contact', 'tools', 'edit', 'how-it-works', 'blog',
	'faq', 'terms', 'privacy-policy', 'your-files-stay-private',
]);

// URLs previously published in guides, and the original metadata-tool slug.
const LEGACY_PATHS = new Map([
	['/images-to-pdf', '/tools/images-to-pdf'],
	['/deletepages', '/tools/delete-pages'],
	['/digital-signature', '/tools/sign'],
	['/duplicate-pages', '/tools/duplicate-pages'],
	['/extractpages', '/tools/extract-pages'],
	['/insert-blank-pages', '/tools/insert-blank'],
	['/redact', '/tools/redact'],
	['/reverse-page-order', '/tools/reverse-order'],
	['/split-by-bookmarks', '/tools/split-by-bookmarks'],
	['/blog/how-to-convert-pdf-to-html-online', '/blog/pdf-to-html'],
	['/tools/edit-metadata', '/tools/metadata'],
]);

const CRAWLER = /bot|crawler|spider|slurp|bingpreview|facebookexternalhit|yandex|yeti|sogou|ahrefs|mj12/i;

export function middleware(req: NextRequest) {
	const { pathname } = req.nextUrl;
	const segment = pathname.split('/', 2)[1];
	const editor = matchEditorPathname(pathname);
	const pathLocale = editor?.locale ?? (isSupportedLocale(segment) ? normalizeLocale(segment) : undefined);
	const subPath = pathLocale ? pathname.slice(segment.length + 1) : pathname;
	// Canonical editor URLs must match the Auto Ads exclusions.
	const canonicalPath = editor && (!editor.locale || pathname !== `/${editor.locale}/edit`)
		? '/edit'
		: LEGACY_PATHS.get(subPath.toLowerCase());

	if (pathLocale && !canonicalPath && pathLocale === segment) {
		const headers = new Headers(req.headers);
		headers.set('x-locale', pathLocale);
		headers.set('x-pathname', pathname);
		return NextResponse.next({ request: { headers } });
	}
	if (!pathLocale && !canonicalPath && pathname !== '/' && !LOCALE_AWARE_SECTIONS.has(segment)) return;

	const isCrawler = CRAWLER.test(req.headers.get('user-agent') ?? '');
	const cookieLocale = req.cookies.get('NEXT_LOCALE')?.value;
	const locale = pathLocale ?? (isCrawler
		? defaultLocale
		: isSupportedLocale(cookieLocale)
			? normalizeLocale(cookieLocale)
			: detectPreferredLocale(req.headers.get('accept-language')));

	const destination = req.nextUrl.clone();
	const targetPath = canonicalPath ?? subPath;
	destination.pathname = `/${locale}${targetPath === '/' ? '' : targetPath}`;
	const response = NextResponse.redirect(destination, pathLocale || isCrawler ? 308 : 307);
	if (!pathLocale) {
		response.headers.set('Cache-Control', 'private, no-store');
		response.headers.set('Vary', 'Accept-Language, Cookie, User-Agent');
	}
	return response;
}

export const config = {
	matcher: ['/((?!api|_next|static|.*\\..*).*)'],
};
