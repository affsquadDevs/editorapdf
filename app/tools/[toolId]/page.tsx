import { notFound, permanentRedirect } from 'next/navigation';
import { defaultLocale } from '../../../i18n/config';
import { toolsMeta } from '../../data/toolsMeta';

export default function LegacyToolPage({ params }: { params: { toolId: string } }) {
  if (!Object.hasOwn(toolsMeta, params.toolId)) notFound();
  permanentRedirect(`/${defaultLocale}/tools/${params.toolId}`);
}
