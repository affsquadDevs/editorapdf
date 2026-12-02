'use client';

import React, { createContext, useContext, useEffect, useMemo } from 'react';
import type { AppLocale } from '../../i18n/config';
import { defaultLocale } from '../../i18n/config';
import englishMessages from '../../i18n/locales/en.json';

type Messages = Record<string, string>;

type TranslationContextValue = {
	locale: AppLocale;
	messages: Messages;
	t: (key: string) => string;
};

const defaultMessages: Messages = englishMessages;
const TranslationContext = createContext<TranslationContextValue>({
	locale: defaultLocale,
	messages: defaultMessages,
	t: (key: string) => defaultMessages[key] ?? key,
});

export function TranslationProvider({
	locale,
	messages,
	children
}: {
	locale: AppLocale;
	messages: Messages;
	children: React.ReactNode;
}) {
	useEffect(() => {
		document.documentElement.lang = locale;
		return () => {
			document.documentElement.lang = defaultLocale;
		};
	}, [locale]);

	const value = useMemo<TranslationContextValue>(() => {
		return {
			locale,
			messages,
			t: (key: string) => messages[key] ?? key
		};
	}, [locale, messages]);

	return <TranslationContext.Provider value={value}>{children}</TranslationContext.Provider>;
}

export function useAppTranslations() {
	return useContext(TranslationContext);
}

