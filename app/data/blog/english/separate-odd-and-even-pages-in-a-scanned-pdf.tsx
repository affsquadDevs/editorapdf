import type { Metadata } from 'next'
import Link from 'next/link'
import Header from '../../../components/Header'
import BlogByline from '../../../components/BlogByline'
import { siteUrl } from '../../../lib/seo'

export const slug = 'separate-odd-and-even-pages-in-a-scanned-pdf'
const url = `${siteUrl}/en/blog/${slug}`
const title = 'How to Separate Odd and Even Pages in a Scanned PDF'
const description = 'Save odd pages in one PDF and even pages in another. Follow a six-page scan, handle an unpaired final page, and check both files for missing or misplaced scans.'
const datePublished = '2026-12-21'

export function meta(): Metadata {
  return {
    title, description,
    alternates: { canonical: url },
    openGraph: { type: 'article', title, description, url, publishedTime: datePublished },
    twitter: { card: 'summary', title, description },
  }
}

export function schemas() {
  return [{
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: title, description, datePublished, dateModified: datePublished,
    mainEntityOfPage: url, inLanguage: 'en',
    author: { '@type': 'Organization', name: 'EditoraPDF Team' },
    publisher: { '@type': 'Organization', name: 'EditoraPDF' },
  }]
}

const heading = 'text-2xl font-bold text-white pt-4'
const link = 'text-primary-300 underline underline-offset-4'

export function Article() {
  return (
    <main>
      <Header />
      <article className="max-w-3xl mx-auto px-6 py-12 space-y-6 text-lg leading-relaxed text-surface-200">
        <Link href="/en/blog" className={link}>Blog &amp; Resources</Link>
        <h1 className="text-4xl font-bold text-white">{title}</h1>
        <BlogByline locale="en" datePublished={datePublished} />
        <p>
          Open the original scan in <Link className={link} href="/en/tools/extract-pages">Extract Pages</Link> twice.
          Select 1, 3, 5 and so on for the first PDF, then 2, 4, 6 and so on for the second.
          Even an image-only scan works because you select whole pages by position. You can skip OCR.
        </p>

        <h2 className={heading}>Do the fronts and backs alternate?</h2>
        <p>
          Imagine three double-sided forms labeled A, B and C. Open the scan in a PDF viewer and check
          the order against this example. Count from the first PDF page, including any cover or blank side.
          Ignore numbers printed on the forms.
        </p>
        <table className="w-full text-left text-base">
          <caption className="text-left pb-3 font-semibold">Six scanned pages in reading order</caption>
          <thead><tr><th scope="col">PDF page</th><th scope="col">Scanned side</th><th scope="col">Save in</th></tr></thead>
          <tbody>
            {['A front', 'A back', 'B front', 'B back', 'C front', 'C back'].map((side, i) => (
              <tr key={side} className="border-t border-surface-700">
                <th scope="row" className="py-2">{i + 1}</th>
                <td>{side}</td><td>{i % 2 === 0 ? 'odd.pdf' : 'even.pdf'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          If the first three pages are A front, B front and C front, the scanner grouped the sides.
          Check whether the backs run C, B, A. For two groups in that order, use{' '}
          <Link className={link} href="/en/tools/split">Split PDF</Link> for ranges 1–3 and 4–6,
          then <Link className={link} href="/en/tools/reverse-order">reverse the back pages</Link> to match the fronts.
          Selecting every other page here would mix the sides.
        </p>

        <h2 className={heading}>Save the two PDFs</h2>
        <ol className="list-decimal pl-6 space-y-3">
          <li>Choose <strong>scan.pdf</strong> in Extract Pages. Click page numbers <strong>1, 3 and 5</strong> in the grid.</li>
          <li>Click <strong>Extract Pages</strong>, then <strong>Download Extracted PDF</strong>. Rename <strong>scan_extracted.pdf</strong> to <strong>odd.pdf</strong> before the next download.</li>
          <li>Click <strong>Start Over</strong> and choose the original six-page <strong>scan.pdf</strong> again. If you see only three pages, check which file you opened.</li>
          <li>Select <strong>2, 4 and 6</strong>. Extract and download again. The suggested name is the same both times, so rename this copy <strong>even.pdf</strong>.</li>
        </ol>
        <p>
          Why use extraction? In our six-page test, entering three separate ranges in Split PDF
          (1–1, 3–3 and 5–5) produced three one-page files. Extract Pages kept all three selections together in source order.
        </p>

        <h2 className={heading}>Check the last sheet and both downloads</h2>
        <p>
          Open both files side by side. Page 1 in each should show opposite sides of A, page 2 should
          pair B with B, and page 3 should pair C with C. Check that every source side appears exactly once.
          A duplicate side can hide a missing one even when the totals add up.
        </p>
        <p>
          If the scan ends with a seventh page, D front, select <strong>1, 3, 5, 7</strong> and <strong>2, 4, 6</strong>.
          We verified four pages in the odd file and three in the even file. Check the paper original
          before treating D as single-sided. If D has writing on the back, rescan that side.
        </p>
        <p>
          If the pairs stop matching halfway through, look for a skipped blank back. For example, removing
          B back moves C front to position 4. To keep the fronts together in that five-page scan, select
          1, 3 and 4 for fronts and 2 and 5 for backs. Keep a note that B has no saved back.
        </p>
      </article>
    </main>
  )
}
