import type { Metadata } from 'next';
import Link from 'next/link';
import Script from 'next/script';
import Header from '../../components/Header';
import ToolsPanel from '../../components/ToolsPanel';
import { toolsMeta } from '../../data/toolsMeta';
import { supportedLocales, defaultLocale, normalizeLocale } from '../../../i18n/config';
import { getMessages } from '../../i18n/messages';
import { getOgLocale } from '../../lib/seo';

const siteUrl = 'https://editorapdf.com';

function EnglishToolComparison() {
  const toolLink = 'font-medium text-primary-300 underline underline-offset-2';

  return (
    <section aria-labelledby="choose-pdf-tool" className="mb-8 rounded-2xl border border-surface-700/50 bg-surface-800/40 p-5 sm:p-6">
      <h2 id="choose-pdf-tool" className="mb-4 text-lg font-semibold text-white">Choose a PDF tool by the result you need</h2>
      <div className="grid gap-5 md:grid-cols-3">
        <div>
          <h3 className="mb-2 font-semibold text-white">Share selected pages</h3>
          <p className="text-sm leading-relaxed text-surface-300">
            Use <Link className={toolLink} href="/en/tools/extract-pages">Extract Pages</Link> to put pages 2 and 5 in one PDF.
            Use <Link className={toolLink} href="/en/tools/split">Split PDF</Link> to save chapters as separate PDFs by page range or divide a document into equal page counts, with a shorter final part when needed.
            To save a scan as two PDFs, <Link className={toolLink} href="/en/blog/separate-odd-and-even-pages-in-a-scanned-pdf">group odd and even pages separately</Link>.
          </p>
        </div>
        <div>
          <h3 className="mb-2 font-semibold text-white">Reuse table data</h3>
          <p className="text-sm leading-relaxed text-surface-300">
            Use <Link className={toolLink} href="/en/tools/pdf-to-csv">PDF to CSV</Link> for an import file or <Link className={toolLink} href="/en/tools/pdf-to-excel">PDF to Excel</Link> for an XLSX workbook with a sheet per converted page.
            Both need selectable text. Run OCR on image-only scans first and check the exported columns against the PDF.
          </p>
        </div>
        <div>
          <h3 className="mb-2 font-semibold text-white">Prepare a reviewed PDF for sharing</h3>
          <p className="text-sm leading-relaxed text-surface-300">
            Use <Link className={toolLink} href="/en/tools/flatten">Flatten PDF</Link> to make filled form values or visible markups part of the page.
            Use <Link className={toolLink} href="/en/tools/remove-annotations">Remove Annotations</Link> when comments and highlights should disappear from the shared copy.
          </p>
        </div>
      </div>
    </section>
  );
}

export function generateMetadata({
  params,
}: {
  params: { locale: string };
}): Metadata {
  const locale = params.locale;
  const url = `${siteUrl}/${locale}/tools`;

  const hreflangAlternates: Record<string, string> = {
    'x-default': `${siteUrl}/${defaultLocale}/tools`,
    ...Object.fromEntries(
      supportedLocales.map((code) => [code, `${siteUrl}/${code}/tools`])
    ),
  };

  // Localized SEO title/description (was hardcoded English on every locale).
  const m = getMessages(normalizeLocale(locale));
  const metaTitle = (m['tools.indexMeta.title'] || 'Free Online PDF Tools — No Signup Required');
  const metaDesc = (m['tools.indexMeta.description'] || 'All free PDF tools in one place: merge, split, compress, convert, edit, sign, and more. No installation, no account. Files processed locally in your browser.');

  return {
    // Brand suffix is added once by the locale layout's title.template.
    title: metaTitle,
    description: metaDesc,
    openGraph: {
      type: 'website',
      url,
      title: `${metaTitle} | EditoraPDF`,
      description: metaDesc,
      siteName: 'EditoraPDF',
      locale: getOgLocale(locale),
      images: [{ url: `${siteUrl}/og/og-image.png`, width: 1200, height: 630, alt: 'EditoraPDF — Free PDF Tools' }],
    },
    twitter: {
      card: 'summary_large_image',
      title: `${metaTitle} | EditoraPDF`,
      description: metaDesc,
      images: [`${siteUrl}/og/og-image.png`],
      creator: '@editora_pdf',
      site: '@editora_pdf',
    },
    alternates: {
      canonical: url,
      languages: hreflangAlternates,
    },
    robots: { index: true, follow: true },
  };
}

export default function LocaleToolsPage({
  params,
}: {
  params: { locale: string };
}) {
  const locale = params.locale;
  const url = `${siteUrl}/${locale}/tools`;

  const breadcrumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    '@id': `${url}#breadcrumbs`,
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${siteUrl}/` },
      { '@type': 'ListItem', position: 2, name: 'PDF Tools', item: url },
    ],
  };

  const itemListSchema = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    '@id': `${url}#toollist`,
    name: 'Free Online PDF Tools',
    description: 'Complete list of free online PDF tools available on EditoraPDF',
    url,
    numberOfItems: Object.keys(toolsMeta).length,
    itemListElement: Object.values(toolsMeta).map((tool, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: tool.title,
      description: tool.description,
      url: `${siteUrl}/${locale}/tools/${tool.id}`,
    })),
  };

  return (
    <>
      <Script
        id="breadcrumb-schema"
        type="application/ld+json"
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbSchema) }}
      />
      <Script
        id="itemlist-schema"
        type="application/ld+json"
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(itemListSchema) }}
      />
      <main className="min-h-screen flex flex-col" role="main">
        <Header />
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-5xl w-full">
            <ToolsPanel>
              {locale === 'en' && <EnglishToolComparison />}
            </ToolsPanel>
          </div>
        </div>
      </main>
    </>
  );
}
