import { NumberField, Switch } from '../../../components/ui/Fields';
import { usePreferenceDraft } from '../../../hooks/usePreferenceDraft';
import { t } from '../../../i18n';
import { SaveBar } from '../SaveBar';

/** Turn features on and off, and choose which of them also get a sidebar link. Nothing is stored until Save. */
export default function Features() {
  const { draft: p, set, dirty, save, discard } = usePreferenceDraft();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col divide-y divide-line">
        <div className="pb-3">
          <Switch label={t('Memories')} checked={p.memories.enabled} onChange={(enabled) => set({ memories: { enabled } })} />
          {p.memories.enabled && (
            <div className="mt-2 flex flex-col gap-2 pl-4">
              <Switch label={t('Show in the sidebar')} checked={!!p.memories.sidebarWeb} onChange={(sidebarWeb) => set({ memories: { sidebarWeb } })} />
              <NumberField label={t('Seconds per picture')} min={1} max={60} value={p.memories.duration} onChange={(duration) => set({ memories: { duration: duration ?? 5 } })} />
            </div>
          )}
        </div>
        <div className="py-3">
          <Switch label={t('People')} checked={p.people.enabled} onChange={(enabled) => set({ people: { enabled } })} />
          {p.people.enabled && <Switch label={t('Show in the sidebar')} checked={p.people.sidebarWeb} onChange={(sidebarWeb) => set({ people: { sidebarWeb } })} />}
        </div>
        <div className="py-3">
          <Switch label={t('Folders')} checked={p.folders.enabled} onChange={(enabled) => set({ folders: { enabled } })} />
          {p.folders.enabled && <Switch label={t('Show in the sidebar')} checked={p.folders.sidebarWeb} onChange={(sidebarWeb) => set({ folders: { sidebarWeb } })} />}
        </div>
        <div className="py-3">
          <Switch label={t('Tags')} checked={p.tags.enabled} onChange={(enabled) => set({ tags: { enabled } })} />
          {p.tags.enabled && <Switch label={t('Show in the sidebar')} checked={p.tags.sidebarWeb} onChange={(sidebarWeb) => set({ tags: { sidebarWeb } })} />}
        </div>
        <div className="py-3">
          <Switch label={t('Shared links')} checked={p.sharedLinks.enabled} onChange={(enabled) => set({ sharedLinks: { enabled } })} />
          {p.sharedLinks.enabled && <Switch label={t('Show in the sidebar')} checked={p.sharedLinks.sidebarWeb} onChange={(sidebarWeb) => set({ sharedLinks: { sidebarWeb } })} />}
        </div>
        <div className="py-3">
          <Switch label={t('Ratings')} help={t('Star ratings in the photo details')} checked={p.ratings.enabled} onChange={(enabled) => set({ ratings: { enabled } })} />
        </div>
        <div className="pt-3">
          <Switch label={t('Cast to Chromecast')} checked={p.cast.gCastEnabled} onChange={(gCastEnabled) => set({ cast: { gCastEnabled } })} />
        </div>
      </div>
      <SaveBar dirty={dirty} onSave={save} onDiscard={discard} />
    </div>
  );
}
