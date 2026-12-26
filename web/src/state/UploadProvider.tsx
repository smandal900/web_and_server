// The upload queue. Add files from anywhere with `useUpload().addFiles(files)`.
//
// Every file goes through: hash (SHA-1, worker) -> duplicate check -> upload.
//   small file  -> one multipart request
//   large file  -> resumable chunks (a failed upload keeps its session, "retry" sends only missing chunks)
// When the connection drops, the upload waits ("Waiting for connection") and carries on by itself when it is back (lib/reconnect.ts).
// How many files run at the same time is the admin's choice (System settings > Uploads), followed while the queue runs.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, errorMessage } from '../api/client';
import { addAssetsToAlbum } from '../api/library';
import {
  bulkUploadCheck,
  completeChunked,
  createChunked,
  deleteChunked,
  forgetDeleted,
  getChunked,
  metaFromFile,
  putChunk,
  uploadSingle,
  type ChunkedSession,
  type UploadResult,
} from '../api/uploads';
import { useMediaTypes, useServerConfig } from '../hooks/useServer';
import { chunkRange, missingChunks, shouldChunk } from '../lib/chunks';
import { isRateLimited, retryWhenOnline } from '../lib/reconnect';
import { sha1Hex } from '../lib/sha1';
import { uid } from '../lib/uid';
import { useAuth } from './AuthProvider';
import { useToast } from './ToastProvider';

export type UploadStatus = 'queued' | 'hashing' | 'checking' | 'uploading' | 'waiting' | 'done' | 'duplicate' | 'deleted' | 'error' | 'canceled';
export interface UploadItem {
  id: string;
  file: File;
  status: UploadStatus;
  progress: number; // 0..1
  error?: string;
  /** While 'waiting': the server refused because of a request limit (429), not because the connection is down. */
  limited?: boolean;
  assetId?: string;
  albumId?: string;
}

interface UploadApi {
  items: UploadItem[];
  addFiles: (files: File[], options?: { albumId?: string }) => void;
  retry: (id: string) => void;
  /** For a file deleted for good earlier: upload it after all. Not there on a shared-link page, only the owner may decide that. */
  uploadAgain?: (id: string) => void;
  cancel: (id: string) => void;
  clearFinished: () => void;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
}
const UploadContext = createContext<UploadApi>(null!);
export const useUpload = () => useContext(UploadContext);

const DEFAULT_PARALLEL = 2; // until the server has said how many; kept low because every running upload also costs the server memory
const CONFIG_REFRESH_MS = 10_000; // while files are queued or running, so a change the admin makes elsewhere is picked up
const ACTIVE: UploadStatus[] = ['hashing', 'checking', 'uploading', 'waiting']; // 'waiting' = waiting for the connection, still running

/** With `shareKey` (a public shared-link page), uploads are allowed by the link instead of by a login. */
export function UploadProvider({ children, shareKey }: { children: ReactNode; shareKey?: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const mediaTypes = useMediaTypes().data;
  const [items, setItems] = useState<UploadItem[]>([]);
  const [panelOpen, setPanelOpen] = useState(false);
  const working = items.some((i) => i.status === 'queued' || ACTIVE.includes(i.status));
  const { data: serverConfig, refetch: refetchServerConfig } = useServerConfig(working ? CONFIG_REFRESH_MS : false);
  const chunkSize = useRef(0); // the server's chunk size, a ref so a running queue sees it without restarting
  chunkSize.current = serverConfig?.chunkSize ?? 0;
  const maxParallel = serverConfig?.parallelUploads ?? DEFAULT_PARALLEL;
  // ask at once when uploading starts: what is cached may be from before the admin changed it
  useEffect(() => {
    if (working) void refetchServerConfig();
  }, [working, refetchServerConfig]);

  // A running upload is the user's work even though nothing is touched: it keeps a login made without "remember me" from timing out.
  const { markActive } = useAuth();
  useEffect(() => {
    if (!working) return;
    markActive();
    const timer = setInterval(markActive, 30_000);
    return () => clearInterval(timer);
  }, [working, markActive]);
  const controllers = useRef(new Map<string, AbortController>());
  const sessions = useRef(new Map<string, ChunkedSession>()); // chunk sessions kept for resume
  const checksums = useRef(new Map<string, string>()); // so a retry does not read a big file again just to hash it

  const patch = useCallback((id: string, changes: Partial<UploadItem>) => {
    setItems((list) => list.map((item) => (item.id === id ? { ...item, ...changes } : item)));
  }, []);

  /** The whole life of one upload. Never throws: failures become the item's `error`. */
  const process = useCallback(
    async (item: UploadItem) => {
      const controller = new AbortController();
      controllers.current.set(item.id, controller);
      const { file, id } = item;
      let phase: UploadStatus = 'hashing'; // what the row shows while it is not waiting for the connection
      const stage = (status: UploadStatus) => {
        phase = status;
        patch(id, { status });
      };
      /** A step that waits for the connection and runs again, instead of failing, when the network drops. */
      const reconnecting = <T,>(step: (progressed: () => void) => Promise<T>) =>
        retryWhenOnline(step, {
          signal: controller.signal,
          onWait: (error) => patch(id, { status: 'waiting', error: undefined, limited: isRateLimited(error) }),
          onRetry: () => patch(id, { status: phase, limited: false }),
        });
      try {
        patch(id, { progress: 0, error: undefined });
        let checksum = checksums.current.get(id); // a retry of an upload that already started has it
        if (!checksum) {
          stage('hashing');
          const hashed = await sha1Hex(file);
          stage('checking');
          const check = (await reconnecting(() => bulkUploadCheck([{ id, checksum: hashed }], shareKey))).results[0];
          if (check?.action === 'reject') {
            const deleted = check.reason === 'deleted';
            if (deleted) checksums.current.set(id, hashed); // "Upload again" needs it
            patch(id, { status: deleted ? 'deleted' : 'duplicate', progress: 1, assetId: check.assetId });
            return;
          }
          checksum = hashed;
          checksums.current.set(id, checksum);
        }

        stage('uploading');
        const meta = metaFromFile(file);
        let result: UploadResult;
        if (!shouldChunk(file.size, chunkSize.current)) {
          result = await reconnecting(() => uploadSingle(file, meta, (p) => patch(id, { progress: p }), controller.signal, shareKey));
        } else {
          // Every try, also the one after a lost connection, first asks the server what it has: only the missing pieces are sent.
          result = await reconnecting(async (progressed) => {
            let session = sessions.current.get(id);
            if (session) {
              session = await getChunked(session.uploadId).catch((error) => {
                if (error instanceof ApiError && error.status === 404) return undefined; // removed from the server; any other error is for the retry to handle
                throw error;
              });
              if (!session) {
                // It may have finished although its answer was lost (the connection dropped while the server was joining the
                // pieces): look in the library before sending the whole file again.
                const again = (await bulkUploadCheck([{ id, checksum: checksum! }], shareKey)).results[0];
                if (again?.action === 'reject' && again.assetId) return { id: again.assetId, status: 'duplicate' } as UploadResult;
                if (again?.reason === 'deleted') return { id: '', status: 'deleted' } as UploadResult;
              }
            }
            if (!session) session = await createChunked(file, meta, shareKey);
            sessions.current.set(id, session);
            const todo = missingChunks(session.totalChunks, session.receivedChunks);
            let sent = session.totalChunks - todo.length;
            patch(id, { progress: sent / session.totalChunks });
            for (const index of todo) {
              const { start, end } = chunkRange(index, file.size, session.chunkSize);
              await putChunk(session, index, file.slice(start, end), controller.signal, shareKey);
              patch(id, { progress: ++sent / session.totalChunks });
              progressed();
            }
            const finished = await completeChunked(session.uploadId, shareKey);
            sessions.current.delete(id);
            return finished;
          });
        }

        if (result.status === 'deleted') {
          patch(id, { status: 'deleted', progress: 1 });
          return;
        }
        checksums.current.delete(id);
        patch(id, { status: result.status === 'duplicate' ? 'duplicate' : 'done', progress: 1, assetId: result.id });
        if (item.albumId) await addAssetsToAlbum(item.albumId, [result.id]).catch(() => undefined);
        qc.invalidateQueries({ queryKey: ['timeline'] });
      } catch (error) {
        if ((error as Error).name === 'AbortError') patch(id, { status: 'canceled' });
        else patch(id, { status: 'error', error: errorMessage(error) });
      } finally {
        controllers.current.delete(id);
      }
    },
    [patch, qc, shareKey],
  );

  // Start queued items whenever a slot is free. When the number is raised more start at once; when it is lowered the running ones
  // finish and no new one starts until there is room.
  useEffect(() => {
    const running = items.filter((i) => ACTIVE.includes(i.status)).length;
    const queued = items.filter((i) => i.status === 'queued').slice(0, Math.max(0, maxParallel - running)); // never negative: slice() would count from the end
    for (const item of queued) {
      patch(item.id, { status: 'hashing' }); // claim it so it is not started twice
      void process(item);
    }
  }, [items, patch, process, maxParallel]);

  const addFiles = useCallback(
    (files: File[], options: { albumId?: string } = {}) => {
      const allowed = new Set([...(mediaTypes?.image ?? []), ...(mediaTypes?.video ?? [])]);
      const accepted: UploadItem[] = [];
      let skipped = 0;
      for (const file of files) {
        const ext = `.${file.name.split('.').pop()?.toLowerCase()}`;
        if (allowed.size > 0 && !allowed.has(ext)) {
          skipped++;
          continue;
        }
        accepted.push({ id: uid(), file, status: 'queued', progress: 0, albumId: options.albumId });
      }
      if (skipped) toast.error(`${skipped} file(s) skipped: unsupported type`);
      if (accepted.length) {
        setItems((list) => [...list, ...accepted]);
        setPanelOpen(true);
      }
    },
    [mediaTypes, toast],
  );

  const retry = useCallback((id: string) => patch(id, { status: 'queued', progress: 0, error: undefined }), [patch]);
  const uploadAgain = useCallback(
    async (id: string) => {
      const checksum = checksums.current.get(id);
      if (!checksum) return;
      try {
        await forgetDeleted(checksum);
        retry(id);
      } catch (error) {
        toast.error(errorMessage(error));
      }
    },
    [retry, toast],
  );
  const cancel = useCallback(
    (id: string) => {
      controllers.current.get(id)?.abort();
      const session = sessions.current.get(id);
      if (session) deleteChunked(session.uploadId).catch(() => undefined);
      sessions.current.delete(id);
      checksums.current.delete(id);
      patch(id, { status: 'canceled' });
    },
    [patch],
  );
  const clearFinished = useCallback(
    () => setItems((list) => list.filter((i) => i.status === 'queued' || ACTIVE.includes(i.status))),
    [],
  );

  const value = useMemo(
    () => ({ items, addFiles, retry, uploadAgain: shareKey ? undefined : uploadAgain, cancel, clearFinished, panelOpen, setPanelOpen }),
    [items, addFiles, retry, uploadAgain, shareKey, cancel, clearFinished, panelOpen],
  );
  return <UploadContext.Provider value={value}>{children}</UploadContext.Provider>;
}
