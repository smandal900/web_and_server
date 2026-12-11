// Downloading originals. One file = a plain link. Several = a zip from the server (several zips when they do not fit
// in one), or one by one if the server cannot build zips yet.
import { downloadArchive, getDownloadInfo, originalUrl, saveFile } from '../api/assets';
import { NotSupportedError } from '../api/client';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Messages for the user while a download starts. Both are optional. */
export interface DownloadNotes {
  /** A zip is being built: the server may need a few seconds (its transfer process starts again after idling). */
  preparing?: () => void;
  /** The photos do not fit in one zip (4 GiB): they come as this many zip files. */
  split?: (zips: number) => void;
}

/** Save a zip the browser got as a blob. The link is freed after a minute, when the browser has surely started the download. */
function saveZip(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  saveFile(url, fileName);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** @returns 'zip' | 'single' | 'each' so the caller can tell the user what happened ('zip' also covers several zip files). */
export async function downloadAssets(ids: string[], key?: string, notes: DownloadNotes = {}): Promise<'zip' | 'single' | 'each'> {
  if (ids.length === 1) {
    saveFile(originalUrl(ids[0], key), ''); // empty name: the browser uses the server's file name
    return 'single';
  }
  notes.preparing?.();
  try {
    // Ask first how many zips the photos need. This also wakes the server's transfer process, so the wait happens here.
    const { archives } = await getDownloadInfo(ids);
    if (archives.length <= 1) {
      saveZip(await downloadArchive(ids), 'photos.zip');
      return 'zip';
    }
    notes.split?.(archives.length);
    for (const [index, archive] of archives.entries()) {
      saveZip(await downloadArchive(archive.assetIds), `photos-${index + 1}.zip`);
      await wait(400); // browsers drop downloads that start too quickly
    }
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
