export const supportedLocales = [
	'en', 'uk', 'de', 'es', 'fr', 'it'
] as const;
export type AppLocale = typeof supportedLocales[number];

export const defaultLocale: AppLocale = 'en';

export const localeMeta: Record<AppLocale, { label: string; nativeLabel: string; flag: string }> = {
	en: { label: 'English', nativeLabel: 'English', flag: '🇺🇸' },
	uk: { label: 'Ukrainian', nativeLabel: 'Українська', flag: '🇺🇦' },
	de: { label: 'German', nativeLabel: 'Deutsch', flag: '🇩🇪' },
	es: { label: 'Spanish', nativeLabel: 'Español', flag: '🇪🇸' },
	fr: { label: 'French', nativeLabel: 'Français', flag: '🇫🇷' },
	it: { label: 'Italian', nativeLabel: 'Italiano', flag: '🇮🇹' },
};

export function isSupportedLocale(input?: string | null): input is AppLocale {
	if (!input) return false;
	return (supportedLocales as readonly string[]).includes(input.toLowerCase());
}

export function normalizeLocale(input?: string | null): AppLocale {
	if (!input) return defaultLocale;
	const lower = input.toLowerCase().trim();
	const base = lower.split('-')[0];
	if (isSupportedLocale(base)) return base;
	// Common alias
	if (base === 'ua') return 'uk';
	return defaultLocale;
}

/** Base code of one Accept-Language entry mapped to our locale id, or null when unsupported. */
function supportedBase(code?: string | null): AppLocale | null {
	if (!code) return null;
	const base = code.toLowerCase().trim().split('-')[0];
	const mapped = base === 'ua' ? 'uk' : base;
	return isSupportedLocale(mapped) ? mapped : null;
}

export function detectPreferredLocale(acceptLanguageHeader?: string | null): AppLocale {
	if (!acceptLanguageHeader) return defaultLocale;
	// Parse the q-weighted header ("pl-PL,pl;q=0.9,uk;q=0.8,en;q=0.7"): sort by q, then return the
	// first entry we support. normalizeLocale() must not be used here - it maps unsupported codes to
	// the default, which made the loop stop at the first unsupported language.
	const entries = acceptLanguageHeader
		.split(',')
		.map((part, index) => {
			const [code, ...params] = part.trim().split(';');
			const qParam = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
			const q = qParam ? Number(qParam.slice(2)) : 1;
			return { code: code?.trim(), q: Number.isFinite(q) ? q : 0, index };
		})
		.sort((a, b) => b.q - a.q || a.index - b.index);
	for (const entry of entries) {
		const locale = supportedBase(entry.code);
		if (locale) return locale;
	}
	return defaultLocale;
}

