import { Button } from '../../components/ui/Button';
import { t } from '../../i18n';

/** The buttons at the bottom of a settings section: nothing is stored until Save is pressed. */
export function SaveBar({ dirty, onSave, onDiscard }: { dirty: boolean; onSave: () => void; onDiscard: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button disabled={!dirty} onClick={onSave}>
        {t('Save')}
      </Button>
      <Button variant="ghost" disabled={!dirty} onClick={onDiscard}>
        {t('Discard')}
      </Button>
      {dirty && <span className="text-sm text-muted">{t('You have unsaved changes.')}</span>}
    </div>
  );
}
