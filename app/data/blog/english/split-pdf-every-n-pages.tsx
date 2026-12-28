import type { Metadata } from 'next'
import Link from 'next/link'
import Header from '../../../components/Header'
import BlogByline from '../../../components/BlogByline'
import { siteUrl } from '../../../lib/seo'

export const slug = 'split-pdf-every-n-pages'
const url = `${siteUrl}/en/blog/${slug}`
const title = 'How to Split a PDF Every N Pages'
const description = 'Split an 11-page PDF every 3 pages into four files. Check the two-page final download, spot missing pages and adjust the ranges for a cover sheet.'
const datePublished = '2026-12-28'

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
          To split an 11-page PDF every three pages, open <Link className={link} href="/en/tools/split">Split PDF</Link>,
          choose your file and enter <strong>3</strong> under <strong>Split every N pages</strong>. Click <strong>Apply</strong>.
          You should see four ranges covering pages 1–3, 4–6, 7–9 and 10–11. The last two pages stay together in their own PDF.
        </p>

        <h2 className={heading}>Choose the number of pages per file</h2>
        <p>
          Suppose a scanner saved three complete three-page forms and a two-page note as one packet.
          You want each form intact and the note on its own. Entering 4 because you expect four downloads
          would put the first page of the second form in with the first. The number you enter is the length
          of a full form.
        </p>
        <p>
          To predict the file count, divide the total pages by the group length and round up.
          Here, three full groups take nine pages. The two remaining pages make a fourth file.
          If the packet ended at page 9, you would get exactly three files.
        </p>

        <h2 className={heading}>Check the four ranges and download the PDFs</h2>
        <p>
          After you click <strong>Apply</strong>, check the <strong>From page</strong> and <strong>To page</strong> values
          on each file card. Both endpoints count. The next card should begin one page after the previous card ends.
          Confirm that the summary shows four files, then click <strong>Split PDF</strong> and <strong>Download Split Files</strong>.
        </p>
        <p>
          We labeled the pages of <strong>packet.pdf</strong> from P1 through P11 and read the labels back
          from each download. Here are the filenames and pages we got.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-base">
            <thead>
              <tr><th scope="col" className="py-2">Downloaded PDF</th><th scope="col">Page labels in order</th></tr>
            </thead>
            <tbody className="divide-y divide-surface-700">
              <tr><td className="py-2 pr-3">packet_pages_1-3.pdf</td><td>P1, P2, P3</td></tr>
              <tr><td className="py-2 pr-3">packet_pages_4-6.pdf</td><td>P4, P5, P6</td></tr>
              <tr><td className="py-2 pr-3">packet_pages_7-9.pdf</td><td>P7, P8, P9</td></tr>
              <tr><td className="py-2 pr-3">packet_pages_10-11.pdf</td><td>P10, P11</td></tr>
            </tbody>
          </table>
        </div>
        <p>
          The browser saves separate PDFs in sequence. If you see only one, check for a prompt to allow multiple downloads
          and look in your downloads list before trying again. Open the file ending in <strong>10-11.pdf</strong>.
          It can appear next to the first file when sorted alphabetically. Check that it starts with the note and ends
          with the last page of the original.
        </p>

        <h2 className={heading}>What if page 1 is a cover sheet?</h2>
        <p>
          Count from the first PDF page, including any unnumbered cover. If the first form starts on PDF page 2,
          an automatic cut after page 3 leaves its signature page in the next file.
          For an 11-page scan with a cover, three forms and a closing sheet, change the cards to
          <strong> 1–1, 2–4, 5–7 and 8–10</strong>. Choose <strong>Add another range</strong> for <strong>11–11</strong>.
          Now the cover and closing sheet each have their own file.
        </p>
        <p>
          Check the name or reference number on both sides of each cut before sharing the files.
          If a form has an extra attachment, adjust the end of that form and the start of the next one.
          A total of 11 pages alone cannot tell you whether a signature went to the wrong recipient.
        </p>
        <p>
          For other ways to divide a document, see the <Link className={link} href="/en/blog/how-to-split-pdf-files-online">general splitting guide</Link>.
          You can also <Link className={link} href="/en/blog/separate-odd-and-even-pages-in-a-scanned-pdf">separate alternating fronts and backs</Link>,
          follow <Link className={link} href="/en/tools/split-by-bookmarks">chapter bookmarks</Link> or
          use <Link className={link} href="/en/tools/split-by-size">Split by Size</Link> for an upload limit.
          Three pages of photos can take up far more space than three pages of text.
        </p>
      </article>
    </main>
  )
}
