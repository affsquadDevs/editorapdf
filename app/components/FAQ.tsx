import { getFaq } from '../data/faq';
import { getMessages } from '../i18n/messages';
import type { AppLocale } from '../../i18n/config';

export default function FAQ({ locale }: { locale: AppLocale }) {
  const messages = getMessages(locale);

  return (
    <section className="w-full max-w-4xl mx-auto" aria-labelledby="faq-heading">
      <div className="text-center mb-12">
        <h2 id="faq-heading" className="text-3xl md:text-4xl font-bold text-white mb-4">
          {messages['faq.title']}
        </h2>
        <p className="text-lg text-surface-400">{messages['faq.subtitle']}</p>
      </div>

      <div className="space-y-4">
        {getFaq(locale).map(({ question, answer }) => (
          <details key={question} name="site-faq" className="group card overflow-hidden">
            <summary className="flex cursor-pointer list-none items-start justify-between gap-4 px-6 py-4 font-semibold text-white hover:bg-surface-800/30 [&::-webkit-details-marker]:hidden">
              {question}
              <Chevron />
            </summary>
            <p className="px-6 pb-4 pt-2 text-surface-400 leading-relaxed border-t border-surface-700/50">
              {answer}
            </p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function Chevron() {
  return (
    <svg
      aria-hidden="true"
      className="w-5 h-5 shrink-0 text-primary-400 transition-transform group-open:rotate-180"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
    </svg>
  );
}
