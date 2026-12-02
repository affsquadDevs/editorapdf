import type { MetadataRoute } from 'next'
import { defaultLocale, supportedLocales } from '../i18n/config'
import { MIGRATED_BLOG_SLUGS } from './data/blog/migrated'
import { getBlogPost } from './data/blog/registry'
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

function localizedEntries(path: string, lastModified?: string): MetadataRoute.Sitemap {
  return supportedLocales.map((locale) => {
    const { canonical, languages } = localeAlternates(locale, path)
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

    const article = post.schemas(defaultLocale).find((schema) => typeof schema.dateModified === 'string')
    const lastModified = article?.dateModified
    return localizedEntries(`/blog/${slug}`, typeof lastModified === 'string' ? lastModified : undefined)
  })

  // The noindex editor (/edit) is intentionally excluded.
  return [
    ...mainPaths.flatMap((path) => localizedEntries(path)),
    ...Object.keys(toolsMeta).flatMap((toolId) => localizedEntries(`/tools/${toolId}`)),
    ...blogEntries,
    { url: `${siteUrl}/site-index` },
  ]
}
