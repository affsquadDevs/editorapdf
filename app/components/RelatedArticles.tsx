import Link from 'next/link';
import { BookOpen, ArrowRight } from 'lucide-react';
import { normalizeLocale } from '../../i18n/config';
import { TRANSLATIONS } from '../data/blog/indexContent';
import { getBlogPost } from '../data/blog/registry';
import { getRelatedPosts } from '../data/toolBlogMap';
import { getMessages } from '../i18n/messages';

interface RelatedArticlesProps {
  toolId: string;
  locale: string;
  limit?: number;
}

export default function RelatedArticles({ toolId, locale: routeLocale, limit = 3 }: RelatedArticlesProps) {
  const posts = getRelatedPosts(toolId, limit);
  if (posts.length === 0) return null;

  const locale = normalizeLocale(routeLocale);
  const heading = getMessages(locale)['blog.relatedArticles'];
  const readMore = TRANSLATIONS[locale]?.readMore ?? 'Read more';

  return (
    <section
      aria-labelledby={`related-articles-${toolId}`}
      className="w-full max-w-5xl mx-auto px-4 sm:px-6 pb-12 mt-2"
    >
      <div className="card p-6 md:p-8 bg-gradient-to-br from-surface-800/60 via-surface-800/40 to-surface-900/60 border-surface-700/50">
        <div className="flex items-center gap-2.5 mb-5">
          <div className="w-9 h-9 rounded-lg bg-primary-500/15 flex items-center justify-center text-primary-400">
            <BookOpen size={18} strokeWidth={1.75} aria-hidden="true" />
          </div>
          <h2
            id={`related-articles-${toolId}`}
            className="text-base md:text-lg font-semibold text-white"
          >
            {heading}
          </h2>
        </div>

        {locale === 'en' && (toolId === 'split' || toolId === 'split-by-size') && (
          <p className="mb-5 text-surface-200">
            Need a set number of pages per file?{' '}
            <Link className="text-primary-300 underline" href="/en/blog/split-pdf-every-n-pages">
              Split a PDF every three pages and check the shorter last file
            </Link>.
          </p>
        )}
        {locale === 'en' && (toolId === 'split' || toolId === 'extract-pages') && (
          <p className="mb-5 text-surface-200">
            Scanned both sides of a stack?{' '}
            <Link className="text-primary-300 underline" href="/en/blog/separate-odd-and-even-pages-in-a-scanned-pdf">
              Separate odd and even pages into two PDFs
            </Link>{' '}
            and check that each back matches its front.
          </p>
        )}
        <ul className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {posts.map((post) => {
            const metadata = getBlogPost(post.slug)?.meta(locale);
            const title = typeof metadata?.title === 'string' ? metadata.title : post.title;
            return (
              <li key={post.slug} className="h-full">
                <Link
                  href={`/${locale}/blog/${post.slug}`}
                  className="group h-full flex flex-col p-4 rounded-xl bg-surface-800/40 border border-surface-700/50 hover:border-primary-500/40 hover:bg-surface-800/60 transition-all duration-200"
                >
                  <h3 className="text-sm font-semibold text-white leading-snug mb-2 group-hover:text-primary-300 transition-colors line-clamp-2">
                    {title}
                  </h3>
                  <p className="text-xs text-surface-400 leading-relaxed line-clamp-2 mb-3 flex-1">
                    {metadata?.description ?? post.description}
                  </p>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-primary-400 group-hover:gap-1.5 transition-all mt-auto">
                    {readMore}
                    <ArrowRight size={12} strokeWidth={2.25} aria-hidden="true" />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
