// Downloading originals. One file = a plain link. Several = ONE zip with ONE link: the server makes a link with a secret token and builds the
// zip while the browser reads it (nothing is stored on the server), and the link stops working once the zip has been delivered. The
// browser gets it as an ordinary download, so it shows in its download list with progress and can resume; or one by one if the server
// cannot build zips yet.
import { createDownloadLink, downloadZipUrl, originalUrl, saveFile, type DownloadSource } from '../api/assets';
import { NotSupportedError } from '../api/client';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Messages for the user while a download starts. Optional. */
export interface DownloadNotes {
  /** The link is being made: the server may need a few seconds (its transfer process starts again after idling). */
  preparing?: () => void;
}

/**
 * `source` says what the photos are (an album, "select all" of the main page) so the server names the zip after it; without it the zip is
 * named after the dates of the photos.
 * @returns 'zip' | 'single' | 'each' so the caller can tell the user what happened.
 */
export async function downloadAssets(ids: string[], key?: string, notes: DownloadNotes = {}, source?: DownloadSource): Promise<'zip' | 'single' | 'each'> {
  if (ids.length === 1) {
    saveFile(originalUrl(ids[0], key), ''); // empty name: the browser uses the server's file name
    return 'single';
  }
  notes.preparing?.();
  try {
    const { token } = await createDownloadLink(ids, source);
    saveFile(downloadZipUrl(token), ''); // a plain navigation to the link: the browser downloads it by itself, with the server's file name
    return 'zip';
  } catch (error) {
    if (!(error instanceof NotSupportedError)) throw error;
    for (const id of ids) {
      saveFile(originalUrl(id, key), '');
      await wait(400); // browsers drop downloads that start too quickly
    }
    return 'each';
  }
}
