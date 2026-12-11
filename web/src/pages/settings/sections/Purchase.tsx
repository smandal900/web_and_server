import { Link } from 'react-router';
import { Button } from '../../../components/ui/Button';
import { Switch } from '../../../components/ui/Fields';
import { usePreferenceDraft } from '../../../hooks/usePreferenceDraft';
import { t } from '../../../i18n';
import { SaveBar } from '../SaveBar';

/** Supporter badge options. This server is self-hosted, so there is nothing to buy; the page explains that. */
export default function Purchase() {
  const { draft, set, dirty, save, discard } = usePreferenceDraft();
  return (
    <div className="flex flex-col items-start gap-3">
      <Switch label={t('Show supporter badge')} checked={draft.purchase.showSupportBadge} onChange={(v) => set({ purchase: { showSupportBadge: v } })} />
      <SaveBar dirty={dirty} onSave={save} onDiscard={discard} />
      <Link to="/buy">
        <Button variant="outline">{t('About supporting')}</Button>
      </Link>
    </div>
  );
}
