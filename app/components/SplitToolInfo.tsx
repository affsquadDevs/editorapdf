import Link from 'next/link';

const linkClass = 'font-medium text-primary-300 underline underline-offset-2';

export default function SplitToolInfo() {
  return (
    <section
      aria-labelledby="split-choices-heading"
      className="mt-6 rounded-xl border border-surface-700/50 bg-surface-800/40 p-4 sm:p-6"
    >
      <h2 id="split-choices-heading" className="text-base font-semibold text-white">
        Choose how to split your PDF
      </h2>
      <p className="mt-1 text-sm text-surface-300">
        Here’s what you get from a five-page <strong>workshop.pdf</strong>.
      </p>

      <div className="mt-4 grid gap-4 text-sm leading-relaxed text-surface-300 sm:grid-cols-2 sm:gap-5">
        <div>
          <h3 className="font-semibold text-white">Split by page range</h3>
          <p>Use <strong>Add another range</strong> for pages 1–3 and again for 4–5. Each range makes its own PDF.</p>
        </div>
        <div>
          <h3 className="font-semibold text-white">Split every N pages</h3>
          <p>
            Set <strong>pages per file</strong> to 2 and select <strong>Apply</strong>. You get three PDFs with pages 1–2, 3–4 and 5.
            {' '}<Link className={linkClass} href="/en/blog/split-pdf-every-n-pages">See the fixed-page walkthrough</Link>.
          </p>
        </div>
        <div>
          <h3 className="font-semibold text-white">Keep selected pages in one PDF</h3>
          <p>Choose pages 2 and 5 in <Link className={linkClass} href="/en/tools/extract-pages">Extract Pages</Link> to get one PDF with both pages.</p>
        </div>
        <div>
          <h3 className="font-semibold text-white">Split at existing bookmarks</h3>
          <p>
            In <Link className={linkClass} href="/en/tools/split-by-bookmarks">Split by Bookmarks</Link>, choose the level with bookmarks on pages 2 and 4.
            You get three PDFs with page 1, pages 2–3 and pages 4–5.
          </p>
        </div>
      </div>
    </section>
  );
}
