import { getToolFaq } from '../data/toolFaq';
import { getMessages } from '../i18n/messages';
import type { AppLocale } from '../../i18n/config';
import { Chevron } from './FAQ';

export default function ToolFAQ({ toolId, locale }: { toolId: string; locale: AppLocale }) {
  const items = getToolFaq(toolId, locale);
  if (!items.length) return null;

  const heading = getMessages(locale)['faq.title'];

  return (
    <section className="w-full max-w-3xl mx-auto mt-12 px-6" aria-labelledby="tool-faq-heading">
      <h2 id="tool-faq-heading" className="mb-6 text-xl md:text-2xl font-bold text-white">
        {heading}
      </h2>
      <div className="space-y-3">
        {items.map(({ question, answer }) => (
          <details key={question} name="tool-faq" className="group card overflow-hidden">
            <summary className="flex cursor-pointer list-none items-start justify-between gap-4 px-5 py-4 text-sm md:text-base font-semibold text-white hover:bg-surface-800/30 [&::-webkit-details-marker]:hidden">
              {question}
              <Chevron />
            </summary>
            <p className="px-5 pb-4 pt-2 text-sm text-surface-400 leading-relaxed border-t border-surface-700/50">
              {answer}
            </p>
          </details>
        ))}
      </div>
    </section>
  );
}
