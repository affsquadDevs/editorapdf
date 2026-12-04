import { isSupportedLocale } from '../../i18n/config'

export function isEditorPathname(pathname: string | null) {
  const segments = pathname?.split('/').filter(Boolean) ?? []
  const route = isSupportedLocale(segments[0]) ? segments.slice(1) : segments
  if (route.length !== 1) return false

  const name = route[0].toLowerCase()
  return name === 'edit' || name === 'edit-pdf'
}
