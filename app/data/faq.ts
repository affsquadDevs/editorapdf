// SEO-optimized FAQ data - reusable across the application

import { faqDataUk } from './faq.uk';
import { faqDataDe } from './faq.de';
import { faqDataEs } from './faq.es';
import { faqDataFr } from './faq.fr';
import { faqDataIt } from './faq.it';
import type { AppLocale } from '../../i18n/config';

export interface FAQItem {
  question: string;
  answer: string;
}

export const faqData: FAQItem[] = [
  {
    question: 'How do I edit a PDF online for free?',
    answer: 'Simply visit EditoraPDF, click "Edit PDF" or drag and drop your PDF file into the browser. No installation or signup required. You can instantly start editing text, adding images, annotating, and modifying your PDF document completely free.',
  },
  {
    question: 'Do I need to install software to edit PDF files?',
    answer: 'No! EditoraPDF works entirely in your web browser. There\'s no software to download or install. Just open your browser, visit our website, and start editing PDFs instantly. It works on Windows, Mac, Linux, and even Chromebooks.',
  },
  {
    question: 'Do I need to create an account or sign up?',
    answer: 'No signup required! You can use EditoraPDF immediately without creating an account, logging in, or providing any personal information. Simply drop your PDF and start editing right away.',
  },
  {
    question: 'Is my PDF file safe? Where is it stored?',
    answer: 'PDF editing happens locally in your browser. The editor can save a recovery copy in browser storage on this device. Your PDF files are never sent to our servers.',
  },
  {
    question: 'What can I do with this PDF editor?',
    answer: 'You can edit PDF text, add or remove pages, reorder pages, rotate pages, annotate PDFs with highlights and notes, add shapes and stamps, insert images, fill forms, and export your edited PDF. All features are free and available without limits.',
  },
  {
    question: 'What file size limit does EditoraPDF support?',
    answer: 'EditoraPDF supports PDF files up to 25MB in size. For optimal performance, we recommend PDFs with fewer than 50 pages. All processing happens on your device, so larger files may take longer depending on your computer\'s performance.',
  },
  {
    question: 'Can I edit PDF files on my phone or tablet?',
    answer: 'Yes! EditoraPDF is fully responsive and works on mobile devices and tablets. However, for the best editing experience, we recommend using a desktop or laptop with a larger screen and mouse for precise editing.',
  },
  {
    question: 'Does EditoraPDF work offline?',
    answer: 'Yes, once the page is loaded, EditoraPDF works completely offline. All PDF processing happens locally in your browser without requiring an internet connection. You can edit PDFs even without WiFi.',
  },
  {
    question: 'What browsers are supported?',
    answer: 'EditoraPDF works in all modern browsers including Google Chrome, Mozilla Firefox, Microsoft Edge, Safari, Opera, and Brave. We recommend using the latest version of your browser for the best experience and performance.',
  },
  {
    question: 'Can I edit scanned PDF documents?',
    answer: 'You can add annotations, stamps, images, shapes, or text overlays to a scanned PDF. Use the OCR tool to recognize text in scanned pages.',
  },
  {
    question: 'How do I save my edited PDF?',
    answer: 'Click the "Export" button after making your changes. Your edited PDF will be downloaded to your device with all modifications applied. The export is instant and maintains the original PDF quality.',
  },
  {
    question: 'Is EditoraPDF really free? Are there hidden costs?',
    answer: 'Yes, EditoraPDF is completely free to use. There are no hidden fees, no premium tiers, no subscriptions, and no feature limitations. All editing tools are available to everyone at no cost.',
  },
  {
    question: 'Is EditoraPDF really free and open source?',
    answer: 'Yes! EditoraPDF is 100% free and open source under MIT License. The complete source code is available on GitHub at https://github.com/affsquadDevs/editorapdf. You can view, modify, and contribute to the code.',
  },
  {
    question: 'What is the best free open-source PDF editor?',
    answer: 'EditoraPDF is a leading free open-source PDF editor that works entirely in your browser. It offers text editing, image insertion, shape tools, page management, and more - all without requiring installation or signup. View the source code on GitHub to verify its open-source nature.',
  },
  {
    question: 'How to edit PDF without uploading to cloud?',
    answer: 'EditoraPDF processes all PDFs locally in your browser. Your files never leave your device and are never uploaded to any server. All editing happens client-side using PDF.js and pdf-lib libraries. This ensures complete privacy and security.',
  },
  {
    question: 'What is the most private PDF editor?',
    answer: 'EditoraPDF processes PDFs in your browser without sending them to a server. You can inspect the open-source code on GitHub to see how this works.',
  },
  {
    question: 'Is there an open source alternative to Adobe Acrobat?',
    answer: 'Yes! EditoraPDF is a free open-source alternative to Adobe Acrobat. While it may not have all enterprise features, it offers core PDF editing capabilities including text editing, image insertion, annotations, page management, and more - all for free with full source code available on GitHub.',
  },
];

const byLocale: Record<AppLocale, FAQItem[]> = {
  en: faqData, uk: faqDataUk, de: faqDataDe, es: faqDataEs, fr: faqDataFr, it: faqDataIt,
};

export function getFaq(locale: AppLocale) {
  return byLocale[locale] ?? faqData;
}

export function generateFAQSchema(locale: AppLocale) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: getFaq(locale).map((faq) => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.answer,
      },
    })),
  };
}
