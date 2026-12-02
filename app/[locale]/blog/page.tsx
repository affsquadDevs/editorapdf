import type { Metadata } from 'next'
import BlogIndex from '../../components/BlogIndex'
import { localeAlternates, pageOpenGraph } from '../../lib/seo'
import { getMessages } from '../../i18n/messages'
import { TRANSLATIONS } from '../../data/blog/indexContent'
import { supportedLocales, normalizeLocale, type AppLocale } from '../../../i18n/config'

const siteUrl = 'https://editorapdf.com'

export function generateStaticParams() {
  return supportedLocales.map((locale) => ({ locale }))
}

export function generateMetadata({ params }: { params: { locale: string } }): Metadata {
  const locale = normalizeLocale(params.locale)
  const title = TRANSLATIONS[locale]?.pageTitle ?? 'Blog & Resources'
  const description = TRANSLATIONS[locale]?.pageSubtitle ?? 'Tips, tutorials, and guides to help you master PDF editing.'
  return {
    title,
    description,
    openGraph: pageOpenGraph(locale, '/blog', title, description),
    twitter: { card: 'summary_large_image', title, description, images: ['/og/og-image.png'] },
    alternates: localeAlternates(locale, '/blog'),
  }
}

export default function LocaleBlogPage({ params }: { params: { locale: string } }) {
  const locale: AppLocale = normalizeLocale(params.locale)
  const m = getMessages(locale)
  const t = (k: string, f: string) => (m[k] && m[k].trim() ? m[k] : f)
  const url = `${siteUrl}/${locale}/blog`

  const breadcrumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    '@id': `${url}#breadcrumbs`,
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: t('nav.home', 'Home'), item: `${siteUrl}/${locale}` },
      { '@type': 'ListItem', position: 2, name: t('nav.blog', 'Blog'), item: url },
    ],
  }

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbSchema) }}
      />
      <BlogIndex locale={locale} />
    </>
  )
}
