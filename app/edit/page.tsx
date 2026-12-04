import EditorWorkspace from './EditorWorkspace';
import { isVercelProduction } from '../lib/isVercelProduction';

export default function EditPage() {
  const top = process.env.ADSENSE_EDITOR_TOP_SLOT?.trim() ?? '';
  const bottom = process.env.ADSENSE_EDITOR_BOTTOM_SLOT?.trim() ?? '';
  const isSlotId = (id: string) => /^\d{10}$/.test(id);

  // Configure these only after applying the editor's Auto Ads page exclusions in AdSense.
  const adSlots = isVercelProduction() && isSlotId(top) && isSlotId(bottom) && top !== bottom
    ? { top, bottom }
    : null;

  return <EditorWorkspace adSlots={adSlots} />;
}
