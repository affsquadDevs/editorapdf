import { isSupportedLocale, type AppLocale } from '../../i18n/config'

export function matchEditorPathname(pathname: string | null): { locale?: AppLocale } | null {
  if (!pathname) return null

  try {
    const segments = decodeURIComponent(pathname).toLowerCase().split('/').filter(Boolean)
    if (segments.length === 0 || segments.length > 2) return null

    const name = segments[segments.length - 1]
    if (name !== 'edit' && name !== 'edit-pdf') return null
    if (segments.length === 1) return {}

    const locale = segments[0]
    return isSupportedLocale(locale) ? { locale } : null
  } catch {
    return null
  }
}

export function isEditorPathname(pathname: string | null) {
  return matchEditorPathname(pathname) !== null
}
