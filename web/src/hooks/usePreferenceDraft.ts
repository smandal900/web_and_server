import { useMemo, useState } from 'react';
import type { Preferences } from '../api/types';
import { t } from '../i18n';
import { useToast } from '../state/ToastProvider';
import { deepMerge, usePreferences, type Json } from './usePreferences';

/** Device settings a section keeps next to the preferences (theme, language): they are applied on Save too. */
export interface DraftExtras {
  dirty: boolean;
  apply: () => void;
  discard: () => void;
}

/**
 * Preferences edited on a settings page WITHOUT saving on every change.
 *
 *   const { draft, set, dirty, save, discard } = usePreferenceDraft();
 *   <Switch checked={draft.memories.enabled} onChange={(enabled) => set({ memories: { enabled } })} />
 *   <SaveBar dirty={dirty} onSave={save} onDiscard={discard} />
 *
 * `draft` is what the section shows: the saved preferences with the user's edits laid over them. Nothing is stored until
 * `save()`, which stores only the groups (memories, download...) that really differ from the saved ones. Changing a value
 * back to the saved one makes the section clean again.
 */
export function usePreferenceDraft(extra?: DraftExtras) {
  const { preferences, update } = usePreferences();
  const toast = useToast();
  const [edits, setEdits] = useState<Json>({});

  const draft = useMemo(() => deepMerge(preferences, edits) as Preferences, [preferences, edits]);
  // the groups whose draft values differ from the saved ones
  const changes = useMemo(() => {
    const out: Json = {};
    for (const group of Object.keys(edits)) {
      if (JSON.stringify((draft as Json)[group]) !== JSON.stringify((preferences as Json)[group])) out[group] = (draft as Json)[group];
    }
    return out;
  }, [draft, preferences, edits]);
  const changed = Object.keys(changes).length > 0;

  const set = (patch: Json) => setEdits((e) => deepMerge(e, patch));
  const discard = () => {
    setEdits({});
    extra?.discard();
  };
  const save = async () => {
    extra?.apply();
    if (changed) await update(changes);
    setEdits({});
    toast.success(t('Settings saved'));
  };

  return { draft, set, dirty: changed || !!extra?.dirty, save, discard };
}
