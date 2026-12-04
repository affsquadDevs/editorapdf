import type { Metadata } from 'next'
import Link from 'next/link'
import Image from 'next/image'
import Header from '../../../components/Header'
import BlogByline from '../../../components/BlogByline'
import { getMessages } from '../../../i18n/messages'
import { localeAlternates, getOgLocale } from '../../../lib/seo'
import type { AppLocale } from '../../../../i18n/config'
import { TRANSLATIONS } from './how-to-convert-pdf-to-csv-online.i18n'

const siteUrl = 'https://editorapdf.com'
const slug = 'how-to-convert-pdf-to-csv-online'
const postPath = `/blog/${slug}`
const heroImage = '/og/og-image.png'
const heroImageUrl = new URL(heroImage, siteUrl).href
const datePublished = '2026-02-22'
const dateModified = '2026-02-22'

const postUrl = (locale: AppLocale) => `${siteUrl}/${locale}${postPath}`

const englishTitle = 'How to Convert PDF to CSV Online for Free'
const englishDescription = 'Extract tables with selectable text from a PDF and download a CSV. Choose which pages to convert and check the results before importing into Excel or Google Sheets.'
const englishContent = {
  metaTitle: englishTitle,
  metaDesc: englishDescription,
  ogTitle: englishTitle,
  ogDesc: englishDescription,
  twTitle: englishTitle,
  twDesc: englishDescription,
  bcLeaf: 'How to Convert PDF to CSV',
  heroTitle: englishTitle,
  heroSubtitle: 'Turn selectable PDF tables into a CSV for Excel, Google Sheets, or a data import.',
  artHeadline: englishTitle,
  artDesc: englishDescription,
}

function content(locale: AppLocale): Record<string, string> {
  return locale === 'en' ? englishContent : TRANSLATIONS[locale]
}

export function meta(locale: AppLocale): Metadata {
  const c = content(locale)
  const url = postUrl(locale)
  return {
    title: c.metaTitle,
    description: c.metaDesc,
    openGraph: {
      type: 'article',
      locale: getOgLocale(locale),
      title: c.ogTitle,
      description: c.ogDesc,
      url,
      siteName: 'EditoraPDF',
      images: [{ url: heroImageUrl, width: 1200, height: 630, alt: 'EditoraPDF' }],
    },
    twitter: {
      card: 'summary_large_image',
      title: c.twTitle,
      description: c.twDesc,
      images: [heroImageUrl],
    },
    alternates: localeAlternates(locale, postPath),
  }
}

export function schemas(locale: AppLocale): Record<string, unknown>[] {
  const c = content(locale)
  const url = postUrl(locale)
  const m = getMessages(locale)
  const breadcrumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    '@id': `${url}#breadcrumbs`,
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: m['blog.bcHome'] || 'Home', item: `${siteUrl}/${locale}` },
      { '@type': 'ListItem', position: 2, name: m['blog.bcBlog'] || 'Blog', item: `${siteUrl}/${locale}/blog` },
      { '@type': 'ListItem', position: 3, name: c.bcLeaf, item: url },
    ],
  }
  const articleSchema = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    '@id': `${url}#article`,
    headline: c.artHeadline,
    description: c.artDesc,
    image: heroImageUrl,
    inLanguage: locale,
    author: { '@type': 'Organization', name: 'EditoraPDF Team', url: siteUrl },
    publisher: {
      '@type': 'Organization',
      name: 'EditoraPDF',
      logo: { '@type': 'ImageObject', url: `${siteUrl}/logo.svg` },
    },
    datePublished,
    dateModified: locale === 'en' ? '2026-12-04' : dateModified,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
  }
  if (locale === 'en') return [breadcrumbSchema, articleSchema]

  const faqSchema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': `${url}#faq`,
    mainEntity: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
      '@type': 'Question',
      name: c[`fq${n}q`],
      acceptedAnswer: { '@type': 'Answer', text: c[`fq${n}a`] },
    })),
  }
  return [faqSchema, breadcrumbSchema, articleSchema]
}

export function Article({ locale }: { locale: AppLocale }) {
  const c = content(locale)
  const m = getMessages(locale)
  const t = (k: string, fb: string) => (m[k] && m[k].trim() ? m[k] : fb)
  const L = (p: string) => `/${locale}${p}`

  return (
    <main className="min-h-screen flex flex-col">
      <Header />

      {/* Breadcrumbs */}
      <nav className="bg-surface-800/30 border-b border-surface-700/30" aria-label="Breadcrumb">
        <div className="max-w-4xl mx-auto px-6 py-3">
          <ol className="flex items-center gap-2 text-sm text-surface-400">
            <li>
              <Link href={L('')} className="hover:text-primary-400 transition-colors">{t('blog.bcHome', 'Home')}</Link>
            </li>
            <li>/</li>
            <li>
              <Link href={L('/blog')} className="hover:text-primary-400 transition-colors">{t('blog.bcBlog', 'Blog')}</Link>
            </li>
            <li>/</li>
            <li className="text-surface-300">{c.bcLeaf}</li>
          </ol>
        </div>
      </nav>

      {/* Hero Image with Title Overlay */}
      <div className="relative w-full h-[400px] md:h-[500px] overflow-hidden bg-surface-800">
        <Image fill priority sizes="100vw"
          src={heroImage}
          alt=""
          className="w-full h-full object-cover shadow-[inset_0_0_200px_100px_rgba(0,0,0,0.8),0_0_100px_50px_rgba(0,0,0,0.6)]"
          style={{
            boxShadow: 'inset 0 0 200px 100px rgba(0,0,0,0.8), 0 0 100px 50px rgba(0,0,0,0.6)'
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-t from-surface-900/90 via-surface-900/50 to-surface-900/30" />

        {/* Title Overlay */}
        <div className="absolute inset-0 flex items-end">
          <div className="w-full max-w-4xl mx-auto px-6 pb-8 md:pb-12">
            <h1 className="text-4xl md:text-5xl lg:text-6xl font-bold text-white mb-4 leading-tight drop-shadow-[0_4px_12px_rgba(0,0,0,0.8)]">
              {c.heroTitle}
            </h1>
            <p className="text-lg md:text-xl text-surface-200 leading-relaxed max-w-3xl drop-shadow-[0_2px_8px_rgba(0,0,0,0.6)]">
              {c.heroSubtitle}
            </p>
            <BlogByline locale={locale} datePublished={datePublished} />
          </div>
        </div>
      </div>

      {/* Main Content */}
      <article className="flex-1 py-12">
        <div className="max-w-4xl mx-auto px-6">
          {locale === 'en' ? <EnglishGuide /> : <LocalizedGuide locale={locale} />}

          {/* Back to Blog Link */}
          <div className="mt-12 pt-8 border-t border-surface-700/50">
            <Link
              href={L('/blog')}
              className="inline-flex items-center gap-2 text-primary-400 hover:text-primary-300 transition-colors"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
              </svg>
              {t('blog.backToBlog', 'Back to Blog')}
            </Link>
          </div>
        </div>
      </article>

      {/* Background */}
      <div className="fixed inset-0 bg-mesh -z-10" aria-hidden="true" />
      <div className="fixed inset-0 bg-grid opacity-30 -z-10" aria-hidden="true" />
    </main>
  )
}

function LocalizedGuide({ locale }: { locale: Exclude<AppLocale, 'en'> }) {
  const c = TRANSLATIONS[locale]
  const relatedHeading = getMessages(locale)['blog.relatedArticles'] || 'Related Articles'
  const L = (path: string) => `/${locale}${path}`

  return (
    <>
      {/* Article Intro */}
      <div className="mb-8">
        <p className="text-xl text-surface-300 leading-relaxed mb-4">
          {c.intro1}
        </p>
        <p className="text-lg text-surface-400">
          {c.intro2}
        </p>
      </div>

      {/* Article Content */}
      <div className="prose prose-invert prose-lg max-w-none">
        <section className="mb-8">
          <h2 className="text-3xl font-bold text-white mb-4">{c.s1h}</h2>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s1p1}
          </p>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s1p2}
          </p>
          <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
            <li><strong className="text-white">{c.s1l1s}</strong>{c.s1l1t}</li>
            <li><strong className="text-white">{c.s1l2s}</strong>{c.s1l2t}</li>
            <li><strong className="text-white">{c.s1l3s}</strong>{c.s1l3t}</li>
            <li><strong className="text-white">{c.s1l4s}</strong>{c.s1l4t}</li>
            <li><strong className="text-white">{c.s1l5s}</strong>{c.s1l5t}</li>
            <li><strong className="text-white">{c.s1l6s}</strong>{c.s1l6t}</li>
          </ul>
          <p className="text-surface-300 leading-relaxed">
            {c.s1p3}
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-3xl font-bold text-white mb-4">{c.s2h}</h2>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s2p1}
          </p>
          <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
            <li><strong className="text-white">{c.s2l1s}</strong>{c.s2l1t}</li>
            <li><strong className="text-white">{c.s2l2s}</strong>{c.s2l2t}</li>
            <li><strong className="text-white">{c.s2l3s}</strong>{c.s2l3t}</li>
            <li><strong className="text-white">{c.s2l4s}</strong>{c.s2l4t}</li>
            <li><strong className="text-white">{c.s2l5s}</strong>{c.s2l5t}</li>
            <li><strong className="text-white">{c.s2l6s}</strong>{c.s2l6t}</li>
            <li><strong className="text-white">{c.s2l7s}</strong>{c.s2l7t}</li>
            <li><strong className="text-white">{c.s2l8s}</strong>{c.s2l8t}</li>
          </ul>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s2p2}
          </p>
          <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
            <li>{c.s2m1}</li>
            <li>{c.s2m2}</li>
            <li>{c.s2m3}</li>
            <li>{c.s2m4}</li>
            <li>{c.s2m5}</li>
          </ul>
          <p className="text-surface-300 leading-relaxed">
            {c.s2p3}
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-3xl font-bold text-white mb-4">{c.s3h}</h2>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s3p1}
          </p>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s3p2}
          </p>
          <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
            <li><strong className="text-white">{c.s3l1s}</strong>{c.s3l1t}</li>
            <li><strong className="text-white">{c.s3l2s}</strong>{c.s3l2t}</li>
            <li><strong className="text-white">{c.s3l3s}</strong>{c.s3l3t}</li>
            <li><strong className="text-white">{c.s3l4s}</strong>{c.s3l4t}</li>
            <li><strong className="text-white">{c.s3l5s}</strong>{c.s3l5t}</li>
            <li><strong className="text-white">{c.s3l6s}</strong>{c.s3l6t}</li>
            <li><strong className="text-white">{c.s3l7s}</strong>{c.s3l7t}</li>
          </ul>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s3p3}
          </p>
          <p className="text-surface-300 leading-relaxed">
            {c.s3p4a}<Link href={L('/tools/pdf-to-csv')} className="text-primary-400 hover:text-primary-300 underline">{c.s3p4link}</Link>{c.s3p4b}
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-3xl font-bold text-white mb-4">{c.s4h}</h2>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s4p1}
          </p>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s4st1h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s4st1p1a}<Link href={L('/tools/pdf-to-csv')} className="text-primary-400 hover:text-primary-300 underline">{c.s4st1p1link}</Link>{c.s4st1p1b}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s4st2h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s4st2p1}
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s4st2l1}</li>
              <li>{c.s4st2l2}</li>
              <li>{c.s4st2l3}</li>
              <li>{c.s4st2l4}</li>
              <li>{c.s4st2l5}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s4st2p2}
            </p>
            <p className="text-surface-300 leading-relaxed">
              <strong className="text-white">{c.s4st2p3s}</strong>{c.s4st2p3t}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s4st3h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s4st3p1}
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s4st3l1}</li>
              <li>{c.s4st3l2}</li>
              <li>{c.s4st3l3}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s4st3p2}
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li><strong className="text-white">{c.s4st3m1s}</strong>{c.s4st3m1t}</li>
              <li><strong className="text-white">{c.s4st3m2s}</strong>{c.s4st3m2t}</li>
              <li><strong className="text-white">{c.s4st3m3s}</strong>{c.s4st3m3t}</li>
              <li><strong className="text-white">{c.s4st3m4s}</strong>{c.s4st3m4t}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed">
              <strong className="text-white">{c.s4st3p3s}</strong>{c.s4st3p3t}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s4st4h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s4st4p1}
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s4st4l1}</li>
              <li>{c.s4st4l2}</li>
              <li>{c.s4st4l3}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed">
              {c.s4st4p2}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s4st5h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s4st5p1}
            </p>
            <ol className="list-decimal list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s4st5o1}</li>
              <li>{c.s4st5o2}</li>
              <li>{c.s4st5o3}</li>
              <li>{c.s4st5o4}</li>
              <li>{c.s4st5o5}</li>
              <li>{c.s4st5o6}</li>
            </ol>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s4st5p2}
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s4st5m1}</li>
              <li>{c.s4st5m2}</li>
              <li>{c.s4st5m3}</li>
              <li>{c.s4st5m4}</li>
              <li>{c.s4st5m5}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed">
              {c.s4st5p3}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s4st6h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s4st6p1}
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li><strong className="text-white">{c.s4st6l1s}</strong>{c.s4st6l1t}</li>
              <li><strong className="text-white">{c.s4st6l2s}</strong>{c.s4st6l2t}</li>
              <li><strong className="text-white">{c.s4st6l3s}</strong>{c.s4st6l3t}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s4st6p2}
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s4st6m1}</li>
              <li>{c.s4st6m2}</li>
              <li>{c.s4st6m3}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed mb-4">
              <strong className="text-white">{c.s4st6p3s}</strong>{c.s4st6p3t}
            </p>
            <p className="text-surface-300 leading-relaxed mb-4">
              <strong className="text-white">{c.s4st6p4s}</strong>{c.s4st6p4t}
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s4st6n1}</li>
              <li>{c.s4st6n2}</li>
              <li>{c.s4st6n3}</li>
              <li>{c.s4st6n4}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed">
              {c.s4st6p5}
            </p>
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-3xl font-bold text-white mb-4">{c.s5h}</h2>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s5p1}
          </p>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s5st1h}</h3>
            <p className="text-surface-300 leading-relaxed">
              {c.s5st1p1}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s5st2h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s5st2p1}
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s5st2l1}</li>
              <li>{c.s5st2l2}</li>
              <li>{c.s5st2l3}</li>
              <li>{c.s5st2l4}</li>
              <li>{c.s5st2l5}</li>
              <li>{c.s5st2l6}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed">
              {c.s5st2p2}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s5st3h}</h3>
            <p className="text-surface-300 leading-relaxed">
              {c.s5st3p1}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s5st4h}</h3>
            <p className="text-surface-300 leading-relaxed">
              {c.s5st4p1}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s5st5h}</h3>
            <p className="text-surface-300 leading-relaxed">
              {c.s5st5p1}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s5st6h}</h3>
            <p className="text-surface-300 leading-relaxed">
              {c.s5st6p1}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s5st7h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s5st7p1}
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s5st7l1}</li>
              <li>{c.s5st7l2}</li>
              <li>{c.s5st7l3}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed">
              {c.s5st7p2}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s5st8h}</h3>
            <p className="text-surface-300 leading-relaxed">
              {c.s5st8p1}
            </p>
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-3xl font-bold text-white mb-4">{c.s6h}</h2>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s6p1}
          </p>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s6st1h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              <strong className="text-white">{c.s6st1lead}</strong>
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s6st1l1}</li>
              <li>{c.s6st1l2}</li>
              <li>{c.s6st1l3}</li>
              <li>{c.s6st1l4}</li>
              <li>{c.s6st1l5}</li>
              <li>{c.s6st1l6}</li>
              <li>{c.s6st1l7}</li>
              <li>{c.s6st1l8}</li>
              <li>{c.s6st1l9}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed mb-4">
              <strong className="text-white">{c.s6st1lead2}</strong>
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s6st1n1}</li>
              <li>{c.s6st1n2}</li>
              <li>{c.s6st1n3}</li>
              <li>{c.s6st1n4}</li>
              <li>{c.s6st1n5}</li>
              <li>{c.s6st1n6}</li>
              <li>{c.s6st1n7}</li>
              <li>{c.s6st1n8}</li>
              <li>{c.s6st1n9}</li>
              <li>{c.s6st1n10}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed">
              <strong className="text-white">{c.s6st1verds}</strong>{c.s6st1verdt}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s6st2h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              <strong className="text-white">{c.s6st2lead}</strong>
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s6st2l1}</li>
              <li>{c.s6st2l2}</li>
              <li>{c.s6st2l3}</li>
              <li>{c.s6st2l4}</li>
              <li>{c.s6st2l5}</li>
              <li>{c.s6st2l6}</li>
              <li>{c.s6st2l7}</li>
              <li>{c.s6st2l8}</li>
              <li>{c.s6st2l9}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed mb-4">
              <strong className="text-white">{c.s6st2lead2}</strong>
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s6st2n1}</li>
              <li>{c.s6st2n2}</li>
              <li>{c.s6st2n3}</li>
              <li>{c.s6st2n4}</li>
              <li>{c.s6st2n5}</li>
              <li>{c.s6st2n6}</li>
              <li>{c.s6st2n7}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed">
              <strong className="text-white">{c.s6st2verds}</strong>{c.s6st2verdt}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s6st3h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s6st3p1}
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s6st3l1}</li>
              <li>{c.s6st3l2}</li>
              <li>{c.s6st3l3}</li>
              <li>{c.s6st3l4}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed">
              <strong className="text-white">{c.s6st3verds}</strong>{c.s6st3verdt}
            </p>
          </div>

          <div className="mb-6">
            <h3 className="text-2xl font-semibold text-white mb-3">{c.s6st4h}</h3>
            <p className="text-surface-300 leading-relaxed mb-4">
              {c.s6st4p1}
            </p>
            <p className="text-surface-300 leading-relaxed mb-4">
              <strong className="text-white">{c.s6st4lead}</strong>
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s6st4l1}</li>
              <li>{c.s6st4l2}</li>
              <li>{c.s6st4l3}</li>
              <li>{c.s6st4l4}</li>
              <li>{c.s6st4l5}</li>
              <li>{c.s6st4l6}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed mb-4">
              <strong className="text-white">{c.s6st4lead2}</strong>
            </p>
            <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
              <li>{c.s6st4n1}</li>
              <li>{c.s6st4n2}</li>
              <li>{c.s6st4n3}</li>
              <li>{c.s6st4n4}</li>
              <li>{c.s6st4n5}</li>
              <li>{c.s6st4n6}</li>
            </ul>
            <p className="text-surface-300 leading-relaxed">
              <strong className="text-white">{c.s6st4verds}</strong>{c.s6st4verdt1}<Link href={L('/tools/pdf-to-excel')} className="text-primary-400 hover:text-primary-300 underline">{c.s6st4verdlink}</Link>{c.s6st4verdt2}
            </p>
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-3xl font-bold text-white mb-4">{c.faqh}</h2>

          <div className="space-y-6">
            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv1q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv1a1}<Link href={L('/tools/pdf-to-csv')} className="text-primary-400 hover:text-primary-300 underline">{c.fv1alink}</Link>{c.fv1a2}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv2q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv2a}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv3q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv3a}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv4q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv4a1}<Link href={L('/tools/split')} className="text-primary-400 hover:text-primary-300 underline">{c.fv4alink}</Link>{c.fv4a2}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv5q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv5a}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv6q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv6a}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv7q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv7a1}<Link href={L('/tools/pdf-to-excel')} className="text-primary-400 hover:text-primary-300 underline">{c.fv7alink}</Link>{c.fv7a2}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv8q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv8a}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv9q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv9a1}<Link href={L('/tools/ocr')} className="text-primary-400 hover:text-primary-300 underline">{c.fv9alink}</Link>{c.fv9a2}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv10q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv10a}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv11q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv11a}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv12q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv12a1}<Link href={L('/edit')} className="text-primary-400 hover:text-primary-300 underline">{c.fv12alink}</Link>{c.fv12a2}
              </p>
            </div>

            <div>
              <h3 className="text-xl font-semibold text-white mb-2">{c.fv13q}</h3>
              <p className="text-surface-300 leading-relaxed">
                {c.fv13a}
              </p>
            </div>
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-3xl font-bold text-white mb-4">{c.s8h}</h2>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s8p1}
          </p>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s8p2}
          </p>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s8p3}
          </p>
          <ul className="list-disc list-inside text-surface-300 space-y-2 mb-4 ml-4">
            <li>{c.s8l1}</li>
            <li>{c.s8l2}</li>
            <li>{c.s8l3}</li>
            <li>{c.s8l4}</li>
            <li>{c.s8l5}</li>
            <li>{c.s8l6}</li>
            <li>{c.s8l7}</li>
          </ul>
          <p className="text-surface-300 leading-relaxed mb-4">
            {c.s8p4a}<Link href={L('/tools/pdf-to-csv')} className="text-primary-400 hover:text-primary-300 underline">{c.s8p4link1}</Link>{c.s8p4b}<Link href={L('/edit')} className="text-primary-400 hover:text-primary-300 underline">{c.s8p4link2}</Link>{c.s8p4c}<Link href={L('/tools/compress')} className="text-primary-400 hover:text-primary-300 underline">{c.s8p4link3}</Link>{c.s8p4d}<Link href={L('/tools/merge')} className="text-primary-400 hover:text-primary-300 underline">{c.s8p4link4}</Link>{c.s8p4e}
          </p>
          <p className="text-surface-300 leading-relaxed">
            {c.s8p5}
          </p>
        </section>
      </div>

      {/* Related Articles */}
      <div className="mt-12 pt-8 border-t border-surface-700/50">
        <h3 className="text-2xl font-bold text-white mb-6">{relatedHeading}</h3>
        <div className="grid md:grid-cols-2 gap-4">
          <Link
            href={L('/blog/how-to-convert-pdf-to-excel-online')}
            className="group p-4 rounded-lg border border-surface-700/50 hover:border-primary-500/50 transition-all"
          >
            <h4 className="text-lg font-semibold text-white mb-2 group-hover:text-primary-400 transition-colors">
              {c.relTitle1}
            </h4>
            <p className="text-surface-400 text-sm">
              {c.relDesc1}
            </p>
          </Link>
          <Link
            href={L('/blog/how-to-merge-pdf-files-online')}
            className="group p-4 rounded-lg border border-surface-700/50 hover:border-primary-500/50 transition-all"
          >
            <h4 className="text-lg font-semibold text-white mb-2 group-hover:text-primary-400 transition-colors">
              {c.relTitle2}
            </h4>
            <p className="text-surface-400 text-sm">
              {c.relDesc2}
            </p>
          </Link>
          <Link
            href={L('/blog/how-to-split-pdf-files-online')}
            className="group p-4 rounded-lg border border-surface-700/50 hover:border-primary-500/50 transition-all"
          >
            <h4 className="text-lg font-semibold text-white mb-2 group-hover:text-primary-400 transition-colors">
              {c.relTitle3}
            </h4>
            <p className="text-surface-400 text-sm">
              {c.relDesc3}
            </p>
          </Link>
          <Link
            href={L('/blog/how-to-edit-a-pdf-online')}
            className="group p-4 rounded-lg border border-surface-700/50 hover:border-primary-500/50 transition-all"
          >
            <h4 className="text-lg font-semibold text-white mb-2 group-hover:text-primary-400 transition-colors">
              {c.relTitle4}
            </h4>
            <p className="text-surface-400 text-sm">
              {c.relDesc4}
            </p>
          </Link>
        </div>
      </div>
    </>
  )
}

function EnglishGuide() {
  const linkClass = 'text-primary-400 underline underline-offset-4 hover:text-primary-300'
  const headingClass = 'text-2xl font-bold text-white mb-3'

  return (
    <div className="space-y-8 text-surface-300 leading-relaxed">
      <section>
        <h2 className={headingClass}>Convert a PDF table to CSV</h2>
        <p>Start by trying to highlight and copy a few cells in the PDF. If you can select the text, open the free EditoraPDF converter. It uses the positions of that text to approximate rows and columns. The file stays in your browser, and you can convert without an account.</p>
        <Link href="/en/tools/pdf-to-csv" className="btn-primary mt-4 inline-flex">
          Open the PDF to CSV converter
        </Link>
        <ol className="mt-5 list-decimal space-y-3 pl-6">
          <li><strong className="text-white">Add one PDF.</strong> Choose a file or drop it into the converter.</li>
          <li><strong className="text-white">Choose the pages with tables.</strong> Enter a page number, a range, or both, such as <code>2-4,7</code>. Leave the field blank for all pages.</li>
          <li><strong className="text-white">Set the CSV options.</strong> Keep the default comma and double quotes for a standard CSV. Match the delimiter and quote character to the settings of your spreadsheet or import tool if it expects something different.</li>
          <li><strong className="text-white">Select Extract to CSV, then Download CSV Files.</strong> The default is one combined CSV with page markers when several pages are exported. Choose one CSV per page to keep tables with different columns apart. Several files download together as a ZIP.</li>
        </ol>
      </section>

      <section>
        <h2 className={headingClass}>Check the CSV before importing</h2>
        <p>Compare the first and last few rows with the PDF. Check that values line up with their headers, especially after blank or merged cells. Wraps and uneven spacing can split a row or shift data into another column. If a page has no detectable table, its text may come out one line per row.</p>
        <p className="mt-3">For example, if pages 2–4 contain a price list, export just those pages and compare item codes, quantities, and prices with the original. Remove page markers and repeated headings before importing the combined file into a database.</p>
        <p className="mt-3">If everything opens in one column, use your spreadsheet’s text import dialog and select the delimiter you exported with. Import columns such as ZIP codes and account IDs as text to keep leading zeros.</p>
      </section>

      <section>
        <h2 className={headingClass}>What if the PDF is a scan?</h2>
        <p>Image-only pages need a selectable text layer first. Run optical character recognition (OCR) with a tool that exports a searchable PDF. Check that you can copy text from the table in the new PDF, then convert it to CSV. Compare important values with the scan because OCR can misread digits or punctuation.</p>
      </section>

      <section>
        <h2 className={headingClass}>When should you use CSV or Excel?</h2>
        <p>CSV stores plain-text rows and columns and drops layout, colors, and fonts. Choose CSV for data imports or for working in Google Sheets or Excel. If you need an <code>.xlsx</code> workbook for editing, use the <Link className={linkClass} href="/en/tools/pdf-to-excel">PDF to Excel converter</Link>.</p>
      </section>
    </div>
  )
}
