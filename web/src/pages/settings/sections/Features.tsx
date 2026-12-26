import { NumberField, Switch } from '../../../components/ui/Fields';
import { usePreferenceDraft } from '../../../hooks/usePreferenceDraft';
import { t } from '../../../i18n';
import { SaveBar } from '../SaveBar';

/** Turn features on and off; a feature that is on also gets a sidebar link. Nothing is stored until Save. */
export default function Features() {
  const { draft: p, set, dirty, save, discard } = usePreferenceDraft();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col divide-y divide-line">
        <div className="pb-3">
          <Switch label={t('Memories')} checked={p.memories.enabled} onChange={(enabled) => set({ memories: { enabled } })} />
          {p.memories.enabled && (
            <div className="mt-2 flex flex-col gap-2 pl-4">
              <NumberField label={t('Seconds per picture')} min={1} max={60} value={p.memories.duration} onChange={(duration) => set({ memories: { duration: duration ?? 5 } })} />
            </div>
          )}
        </div>
        <div className="py-3">
          <Switch label={t('People')} checked={p.people.enabled} onChange={(enabled) => set({ people: { enabled } })} />        </div>
        <div className="py-3">
          <Switch label={t('Folders')} checked={p.folders.enabled} onChange={(enabled) => set({ folders: { enabled } })} />        </div>
        <div className="pt-3">
          <Switch label={t('Shared links')} checked={p.sharedLinks.enabled} onChange={(enabled) => set({ sharedLinks: { enabled } })} />        </div>
      </div>
      <SaveBar dirty={dirty} onSave={save} onDiscard={discard} />
    </div>
  );
}
