import { NumberField, Switch } from '../../../components/ui/Fields';
import { usePreferenceDraft } from '../../../hooks/usePreferenceDraft';
import { t } from '../../../i18n';
import { SaveBar } from '../SaveBar';

const GIB = 1024 ** 3;

export default function Download() {
  const { draft, set, dirty, save, discard } = usePreferenceDraft();
  const { archiveSize, includeEmbeddedVideos } = draft.download;
  return (
    <div className="flex flex-col gap-4">
      <NumberField
        label={t('Archive size (GiB)')}
        help={t('Downloads of many files are split into zip files of at most this size.')}
        min={0.1}
        step={0.1}
        value={Number((archiveSize / GIB).toFixed(2))}
        onChange={(v) => set({ download: { archiveSize: Math.round((v ?? 4) * GIB) } })}
      />
      <Switch label={t('Include embedded videos')} help={t('Motion photos are downloaded with their video part')} checked={includeEmbeddedVideos} onChange={(v) => set({ download: { includeEmbeddedVideos: v } })} />
      <SaveBar dirty={dirty} onSave={save} onDiscard={discard} />
    </div>
  );
}
