import { useCallback } from 'react';
import { downloadAssets } from '../lib/download';
import { t } from '../i18n';
import { useToast } from '../state/ToastProvider';
import { useRun } from './useRun';

/**
 * Download pictures and tell the user what is going on: "preparing" while the server gets ready (the first zip after a quiet
 * spell takes a few seconds), and what happened when the photos came as several zips or one by one. Errors show as a toast.
 */
export function useDownload() {
  const run = useRun();
  const toast = useToast();
  return useCallback(
    async (ids: string[], key?: string) => {
      const result = await run(() =>
        downloadAssets(ids, key, {
          preparing: () => toast.info(t('Preparing your download…')),
          split: (zips) => toast.info(t('Too big for one zip file, so it downloads as {count} zip files.', { count: zips })),
        }),
      );
      if (result.ok && result.data === 'each') toast.info(t('The server cannot make zip files yet, so files are downloaded one by one.'));
      return result;
    },
    [run, toast],
  );
}
