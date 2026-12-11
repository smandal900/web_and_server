import { useState } from 'react';
import { LANGUAGES, t } from '../../../i18n';
import { Select, Switch } from '../../../components/ui/Fields';
import { usePreferenceDraft } from '../../../hooks/usePreferenceDraft';
import { useLanguage } from '../../../state/I18nProvider';
import { useTheme, type ThemeChoice } from '../../../state/ThemeProvider';
import { SaveBar } from '../SaveBar';

export default function AppSettings() {
  const { choice, setChoice } = useTheme();
  const { language, setLanguage } = useLanguage();
  // Theme and language are device settings: like the preferences they are only applied when Save is pressed.
  const [themeEdit, setThemeEdit] = useState<ThemeChoice>();
  const [languageEdit, setLanguageEdit] = useState<string>();
  const theme = themeEdit ?? choice;
  const lang = languageEdit ?? language;
  const { draft, set, dirty, save, discard } = usePreferenceDraft({
    dirty: theme !== choice || lang !== language,
    apply: () => {
      if (theme !== choice) setChoice(theme);
      if (lang !== language) setLanguage(lang);
      setThemeEdit(undefined);
      setLanguageEdit(undefined);
    },
    discard: () => {
      setThemeEdit(undefined);
      setLanguageEdit(undefined);
    },
  });
  return (
    <div className="flex flex-col gap-4">
      <Select
        label={t('Theme')}
        value={theme}
        onChange={(v) => setThemeEdit(v as ThemeChoice)}
        options={[
          { value: 'system', label: t('Follow system') },
          { value: 'light', label: t('Light') },
          { value: 'dark', label: t('Dark') },
        ]}
      />
      <Select label={t('Language')} value={lang} onChange={setLanguageEdit} options={LANGUAGES.map((l) => ({ value: l.code, label: l.name }))} />
      <Select
        label={t('Default album order')}
        value={draft.albums.defaultAssetOrder}
        onChange={(v) => set({ albums: { defaultAssetOrder: v } })}
        options={[
          { value: 'desc', label: t('Newest first') },
          { value: 'asc', label: t('Oldest first') },
        ]}
      />
      <Switch label={t('Show "Recently added" in the sidebar')} checked={draft.recentlyAdded.sidebarWeb} onChange={(v) => set({ recentlyAdded: { sidebarWeb: v } })} />
      <SaveBar dirty={dirty} onSave={save} onDiscard={discard} />
    </div>
  );
}
