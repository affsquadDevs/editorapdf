import type { MetadataRoute } from 'next'
import { supportedLocales, type AppLocale } from '../i18n/config'
import { MIGRATED_BLOG_SLUGS } from './data/blog/migrated'
import { ENGLISH_ONLY_POSTS, getBlogPost } from './data/blog/registry'
import { toolsMeta } from './data/toolsMeta'
import { localeAlternates, siteUrl } from './lib/seo'

const mainPaths = [
  '',
  '/tools',
  '/how-it-works',
  '/about',
  '/faq',
  '/contact',
  '/blog',
  '/privacy-policy',
  '/terms',
  '/your-files-stay-private',
]

function localizedEntries(path: string, getLastModified?: (locale: AppLocale) => string | undefined): MetadataRoute.Sitemap {
  return supportedLocales.map((locale) => {
    const { canonical, languages } = localeAlternates(locale, path)
    const lastModified = getLastModified?.(locale)
    return {
      url: canonical,
      alternates: { languages },
      ...(lastModified ? { lastModified } : {}),
    }
  })
}

export default function sitemap(): MetadataRoute.Sitemap {
  const blogEntries = MIGRATED_BLOG_SLUGS.flatMap((slug) => {
    const post = getBlogPost(slug)
    if (!post) return []

    return localizedEntries(`/blog/${slug}`, (locale) => {
      const article = post.schemas(locale).find((schema) => typeof schema.dateModified === 'string')
      return typeof article?.dateModified === 'string' ? article.dateModified : undefined
    })
  })

  // The noindex editor (/edit) is intentionally excluded.
  return [
    ...mainPaths.flatMap((path) => localizedEntries(path)),
    ...Object.keys(toolsMeta).flatMap((toolId) => localizedEntries(`/tools/${toolId}`)),
    ...blogEntries,
    ...Object.keys(ENGLISH_ONLY_POSTS).map((slug) => ({ url: `${siteUrl}/en/blog/${slug}` })),
    { url: `${siteUrl}/site-index` },
  ]
}
