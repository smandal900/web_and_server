# Architecture and memory

## Folders in `src/`

| Folder | What is in it |
| --- | --- |
| `index.js` | the server (entry): socket.io, `/api/health`, `/api/server/ping`, starts the housekeeping jobs, forwards requests to the children |
| `core/` | base the rest builds on: `paths`, `db`, `schema`, `log` (error log), `util`, `error-handler`, `system-config`, `version` |
| `auth/` | who is who and who may do what: `auth` (login, tokens), `access` (visibility, ownership) |
| `realtime/` | socket.io: `socket` (main process), `notify` (`emitToUser`, also from a child) |
| `assets/` | the asset domain: `assets` (DTOs, `ingestAsset`), `asset-filter` (WHERE clause), `purge`, `chunk-sweep` (chunked uploads), `similar` (groups of similar photos) |
| `media/` | file and format work: `media` (sharp / ffmpeg / exif), `geocode` (offline places), `zip` |
| `routes/` | the HTTP routers, one file per area; `routes/index.js` is the table of groups |
| `jobs/` | housekeeping jobs (`jobs/index.js` runs them all), in the jobs child |
| `children/` | the child processes (app, transfer, jobs) and what they share |

Anything the mobile app calls on a timer must be answered in `index.js`, not in a child: `/api/server/ping` (every 4 s while the app runs, `ConnectionMonitor.kt`) would
keep the app child from ever idling out.

Rule for imports: `core` imports nothing from the other folders; everything else may import `core`.

`npm run dev` starts it so that it restarts by itself when a file in `src/` changes
(`node --watch-path=./src`; plain `--watch` only follows the files the main process imports, so it misses the routes and jobs
that only the children load). A restart ends a run of the jobs; the next start marks it failed (`jobs/status.js` `abortRun`).
`run-server.bat` (project root, Windows) does that too, and also keeps the web app built: it hands over to `run-server-watch.mjs`,
which runs the server (watching `src/`) plus `vite build --watch` in `web/` in one window, every output line marked
`[server]` or `[web]`. A change in `web/src` rebuilds `web/build`; after a rebuild reload the browser tab. A rebuild does not
type-check (`npm run build` does). `run-server.bat nowatch` turns all watching off. A server that starts while `web/build` is
missing serves the API only until it is restarted, which is why the bat builds the web app once before it starts.
`npm start` has no watcher. It runs the main Node process (`src/index.js`), a thin front: socket.io (`/api/socket.io`), `/api/health`,
two child processes that answer the requests (app, transfer), and one that runs the housekeeping jobs. There is no gateway. The two serving children start on demand, exit
after `<NAME>_CHILD_IDLE_SECONDS` (default 120, 0 = never) without requests, and are replaced on the next request if they die
(the requests they were serving get a 5xx); that lifecycle is `children/service.js`. Each can be switched off (`TRANSFER_CHILD=0`,
`APP_CHILD=0`): its work then runs in the next child, or in the main process.
- `ffmpeg` / `ffprobe` (`src/media/media.js`), separate programs started per video; they exit when done.
- All child code is in `src/children/`, one pattern for every serving child: a PARENT file `<name>.js` (runs in the server: the `<NAME>_CHILD`
  switch, `serve<Name>` middleware, `close<Name>Child`) and a CHILD entry `<name>-worker.js`. Shared: `service.js` (parent: start /
  idle / restart), `proxy.js` (parent: streaming proxy), `worker.js` (child: server on a random port, `ready`, shutdown, crash log).
- **App child** (`children/app.js`, entry `app-worker.js`, every group the transfer child does not take, `API_GROUPS` passed in `ROUTE_GROUPS`):
  ONE process for the API and the React app, with ONE rule for both: the main process forwards everything the transfer child does not
  take (`serveApp`), over the same kept-alive connections, and the child answers `/api/**` from the routers and everything else from
  `web/build` (SPA fallback, `children/web-files.js`, mounted after the `/api` routes). API: login, users, albums, timeline, search,
  sharing, thumbnails, admin... Anonymous requests start it (login). One switch (`APP_CHILD=0`) and one idle timeout
  (`APP_CHILD_IDLE_SECONDS`) for both. The connections to the child (`service.js` agent) drop after 10 s idle, before the child's own
  `keepAliveTimeout` (30 s) closes them, so a POST is never sent on a connection that is closing (`proxy.js` retries only bodyless requests).
- **Telling the processes apart:** the server prints `[app] child started (pid 1234)` (also transfer, jobs; and `child stopped, it was idle`) when a
  child starts or leaves, so the pid in `top` / Task Manager can be matched to a name. On Linux every child also names itself with
  `process.title` (`photo:app`, `photo:transfer`, `photo:jobs`: shown by `top`, `htop`, `ps`; `nameProcess` in `children/worker.js`).
  Not on Windows (the title only renames the shared console window; Task Manager > Details > "Command line" shows `app-worker.js` etc.), and
  never on the main process: `deploy/pi-fresh-install.sh` finds it with `pkill -f 'node src/index.js'`, which a new title would stop matching.
- **Transfer child** (`children/transfer.js`, entry `transfer-worker.js`, groups `TRANSFER_GROUPS` = `media,upload`, passed in `ROUTE_GROUPS`): ONE process for uploads and
  downloads: `POST /assets`, `POST /assets/bulk-upload-check`, `/assets/chunked/**` and `/download/**` (zips) (`isTransferRequest`).
  `GET /assets/:id/original` and `/assets/:id/video/playback` are deliberately NOT here: the app child answers single files, so
  watching a video or opening an original does not start `photo:transfer`. A request without credentials gets a 401 from the main process, so anonymous
  traffic never starts it. The heavy steps of an upload (hash, metadata, thumbnails in `ingestAsset`, joining chunks in
  `assembleChunks`) run here, so sharp's memory goes back to the OS when it idles out. A crash (a corrupt image that crashes
  libvips) fails the transfers in flight.
- **Jobs child** (`children/jobs.js`, entry `jobs-worker.js`, switch `JOBS_CHILD`): serves no requests, so it uses neither
  `service.js` nor `proxy.js`, only `exitOnCrash` from `worker.js`. Forked for one run (`jobs/index.js` `runJobs`: all jobs, or
  the job ids on its command line), it exits when they are done; no new run starts while one is going, and a shutdown kills it.
  The admin API runs in the app child, which cannot fork this one for the server: `jobs/trigger.js` `requestJobs` reserves the
  run in the database, then the server starts it (`setJobsStarter`), or, from the app child, a `{type:'run-jobs'}` message
  handled in `children/service.js` does (as `{type:'emit'}` does for socket.io).
- The two route children share `route-worker.js` (`startRouteWorker(name)`: mounts the routers of `ROUTE_GROUPS`, `routes/index.js`, so no route
  exists twice; the app child also mounts the web app after them), `proxy.js` (the streaming proxy: nothing is buffered, `x-forwarded-for` is set for the error log) and
  the same SQLite file (WAL, `busy_timeout`). Their middleware is mounted BEFORE `express.json()`: the child reads the body. A
  child sends socket.io events to the main process (`realtime/notify.js`: `setEmitter`; `{type:'emit'}` messages handled in
  `children/service.js`). Routes must not keep state in memory that another process needs (the chunk-upload `receiving` set is
  fine: only the transfer child runs those routes).

- Routes: the table in `src/routes/index.js` (each group is mounted by the child that answers it, or by the main process when
  that child is off).
- Database: `core/db.js` opens SQLite and migrates the schema (`core/schema.js`) as soon as it is imported.
- Realtime: `realtime/notify.js` `emitToUser()` calls socket.io (main process) or, in a child, sends the event to the main process.
- Housekeeping runs in the jobs child (in the server when `JOBS_CHILD=0`), one job at a time, once a day at the admin setting
  `jobs.startTime` (`HH:MM`, server's local time, default `02:00`; `jobs/schedule.js` reads it again every 30 s): abandoned chunked uploads are swept (`assets/chunk-sweep.js`), places are filled in
  (`jobs/places.js`), old trash is emptied (`jobs/trash.js`), old on-demand previews are deleted (`jobs/previews.js`), the groups of
  similar photos are worked out again (`jobs/similar.js`, see "Similar photos" below), and, last,
  the missing previews are created (`createMissingPreviews` in `jobs/previews.js`: every photo / video not in the trash without a
  preview in either format, rendered like the thumbnail route does; only while `image.previewOnDemand.enabled` is false,
  otherwise it returns a "Skipped" note, because the delete job above would remove them again; a file that cannot be rendered is
  reported when the job ends and does not stop the others). A
  failure is written to the error log. The jobs are listed in `jobs/list.js` (id, name, text, loader). A job may return a short
  text, saved as the `note` shown under it (`jobs/index.js`). The admin can also run all
  of them, or one, at any time (System settings > Jobs: `GET /api/admin/jobs`, `POST /api/admin/jobs/run`,
  `POST /api/admin/jobs/:id/run`, 409 while a run is going). Where each job stands (waiting / running / stopping / done / failed /
  stopped, when, why) is the settings row `jobs-status` (`jobs/status.js`), read by the admin page, written by whoever runs the jobs
  and by the app child on Stop (every change is one `BEGIN IMMEDIATE` transaction, so the two writers never overwrite each other);
  a run that was going when the server stopped, or whose child crashed, is marked failed.
- **Stop** (`POST /api/admin/jobs/stop` for the whole run, `POST /api/admin/jobs/:id/stop` for one; 409 when there is nothing to
  stop). It is cooperative, not a kill: a job that still *waits* is taken out of the run at once (state `stopped`, and `startJob` then
  refuses it); the job that *runs* is set to `stopping` in the status row, and the job itself reads that at its safe points
  (`checkStop()` in `jobs/control.js`, read at most every 250 ms: between two photos, batches, days or folders) and throws `JobStopped`,
  which `jobs/index.js` records as `stopped` with a note of what was done ("Created 22 previews before it was stopped"). So nothing is left
  half written (a preview is written whole or not at all), a stopped job picks up where it left off when it is run again, and it works
  the same in the jobs child and with `JOBS_CHILD=0`. The run then goes on with the jobs that were not stopped. A new job must call
  `checkStop()` inside its long loops, or "Stop" waits until it ends. A job stuck inside one call (a hung ffmpeg) is not killed by
  Stop; restarting the server marks it failed.
- A bug nothing caught is written to the error log. An unhandled rejection is logged and the server keeps running; an
  uncaught exception is logged and the process exits (run it under a service manager that restarts it).
- `GET /api/health` answers `{ status, uptime }`; with `?token=$STATUS_TOKEN` it also reports `rssMb`.

## Real-time transcoding (playing a video smaller)

Admin > System settings > FFmpeg > "Real-time transcoding" (`ffmpeg.realtime.enabled`). Nothing is stored and the original is never
touched. `GET /assets/:id/video/stream/index.m3u8` is an HLS playlist (VOD, 6 s segments) built from the `assets` row alone
(`duration_ms`, `width`, `height`, `file_size`: no ffprobe); `.../stream/<n>.ts` runs one `ffmpeg` for that segment and pipes it to the
response (`media/stream.js`). Segments are separate requests, so seeking works, and an abandoned request kills its ffmpeg.
- Which videos: `streamPlan()` converts a video whose shorter side is above `ffmpeg.targetResolution` or whose average bitrate is above
  `ffmpeg.maxBitrate`; every other video gets **404 from the playlist** and the client plays `/video/playback` (the original) as before.
  Settings used: `targetResolution`, `maxBitrate`, `crf`, `preset`, `threads`; always H.264 + AAC in MPEG-TS. The other `ffmpeg.*`
  settings (accel, tonemap, codecs, policy...) are Immich's stored-transcode settings and are not read, so the admin page
  (`web/src/pages/admin/settings/sections/Ffmpeg.tsx`) shows only the switch and these five (the five only while the switch is on).
  The server's config keeps the other keys with their defaults (the config JSON export/import and the Immich SDK shape stay as they were).
- Choosing a Target resolution in the admin page also fills in `maxBitrate` and `crf` for that size (`SIZE_DEFAULTS` in `Ffmpeg.tsx`:
  480 = 1500k/28, 720 = 2500k/28, 1080 = 5000k/26, 1440 = 8000k/25, 2160 = 16000k/24, original = 8000k/25; the preset stays ultrafast,
  threads are left alone). It is only the form: the server reads whatever is saved. The 720 row is `DEFAULT_ADMIN_CONFIG`'s default.
- Access is the same as `/video/playback` (`getReadable`: login or shared-link key). The playlist copies `key` / `slug` / `password`
  into every segment address, because a relative address does not inherit the playlist's query.
- Segments run through their own gate (`createGate` in `media.js`; `STREAM_JOBS`, default 2), apart from `MEDIA_JOBS`, so playing
  videos does not starve thumbnails. ffmpeg runs as a separate program: it adds no RAM to the app child.
- Clients: `web/src/components/viewer/StreamVideo.tsx` (used by the web viewer and the memories viewer) asks `/server/features`
  (`realtimeTranscoding`). Native HLS (Safari, newer Chrome) gets the playlist as `src`; other browsers load `hls.js` lazily. Any
  failure, including the 404, falls back to the original.

## Memory measures

- `sharp`, `exifr`, `thumbhash` are imported lazily (`src/media/media.js`), so sharp is only loaded when a thumbnail is missing.
  (`assets/similar.js` imports the few-KB `thumbhash` decoder statically: regrouping stays synchronous, and it decodes a hash
  only for photos taken within a minute of each other.)
- Image / ffmpeg jobs are gated (`MEDIA_JOBS`, default 1 at a time per process); sharp cache off, 1 thread. Uploads are
  processed in the transfer child, so at most `MEDIA_JOBS` thumbnails / ffmpeg runs happen at once, whatever the number of uploads.
- SQLite: 1 MiB page cache, no mmap, temp tables on disk. The schema is migrated when `core/db.js` is imported.
- Uploads and files are streamed; nothing is buffered in RAM.
- Abandoned chunked uploads are swept once a day by the housekeeping jobs (`assets/chunk-sweep.js`).
- Places (city / state / country of a photo): `src/media/geocode.js` looks the GPS position up in `geo/places.bin` (GeoNames, offline,
  nothing is sent out; see `geo/README.md`). The file is read into one Buffer on first use (about 8 MB, outside the V8 heap)
  and dropped after 30 s without a lookup. Uploads get their place in `ingestAsset`; older items get it from
  `jobs/places.js` (one of the daily housekeeping jobs, 500 items per batch, writes nothing once all are
  named). An item that was looked at has `exif.city` set (null when no place is within 100 km), which is what marks it as
  done; one that has the key but no value is looked up again and written only if a place is found. Web and app Places
  pages, search filters and suggestions read these fields.
- Thumbnails and previews: `<userId>/<name>_thumbnail.webp` and `<userId>/<name>_preview.webp` in `data/thumbs/`. The preview
  format is the admin setting `image.preview.format` (`webp` by default, `jpeg` possible → `_preview.jpg`); new previews
  use it. A preview in the other format (a library from before webp became the default) is served as it is and replaced
  when the photo is edited; `node scripts/convert-previews.js [--dry-run]` converts them all, one photo at a time.
  Deleting a photo removes its previews in every format.
- Videos: the GPS position of a video is the ISO 6709 `location` tag of the container (`+31.0871+077.1406/`, read with
  ffprobe in `readVideo`, `0,0` counts as no fix). Videos stored before this was read have no `exif.latitude` key; the
  places job reads their tag one ffprobe at a time (marks a video without GPS or with a missing file as `latitude: null`).
- Chunked uploads: the pieces wait in `tmp/<uploadId>/<n>.part` (`<n>.part.tmp` while one arrives; a set in memory refuses a
  second request for the same piece with 409). The **device** picks a `timestamp` (ISO 8601) when it starts the upload
  (`POST /assets/chunked`, required) and sends the same value in the `x-chunk-timestamp` header of every chunk. A chunk
  with a missing header is refused (400), one with another timestamp is ignored (409, nothing stored). The server never
  creates the timestamp, it only compares; the upload info returns it so a client that resumes keeps using it.
- A response that is sent before the request body is read (a refused chunk) is fine: Node answers and closes the connection
  cleanly, and `index.js` sets `requestTimeout = 0` so long uploads and video streams are not cut off.

## Similar photos (one tile for shots taken seconds apart that look alike)

The server decides once and stores it, so every client (web, Android app) shows the same groups and none of them decodes or
keeps thumbhashes. `assets.similar_id` = the id of the group's first (newest) photo, NULL for a photo that is alone. The timeline
(`GET /timeline/bucket`) sends it as the column `similarId` (null for a photo in a stack: it keeps its own tile); a client shows a
run of neighbours with the same id as one tile (`web/src/lib/similar.ts`, `Similar.kt`). A server older than this sends no
`similarId`, and the clients then simply show no groups. The "Group similar photos" switches of the apps only hide/show them.

Rules (`assets/similar.js`, tests in `server/test/similar.test.js`, `npm test`): same owner, same day of the photographer's clock
(`local_date_time`, the clock the timeline is ordered and bucketed by), photos only (a video ends a group); a photo joins when it is
within `GAP_MS` (60 s) of the previous photo of the group and differs at most `MAX_DIFFERENCE` (30, mean per colour channel 0-255 of the
decoded thumbhashes) from the group's FIRST photo. Trash, archive, favorites and stacks do not matter to the grouping (the timeline
hides what it must), so changing them never needs a regroup.

When it is worked out again, per owner and day (`regroupDay`: reads the day's rows, saves only what changed): after an upload
(`ingestAsset`), when the date of photos is changed (`PUT /assets`, old and new day), after an edit (`storeEdits`, the thumbhash changes)
and after photos are deleted for good (`purgeAssets`). The daily job "Group similar photos" (`jobs/similar.js`, `regroupAll`) does the whole
library: it fills in a library from before the column existed (until it has run once, nothing is grouped: press "Run job" under System
settings > Jobs after updating) and repairs what a crash left behind. Changing the constants means running that job.

Day headings on the apps use the same clock: web `dayKey` and Android `dayOf` take `fileCreatedAt` + `localOffsetHours` read as UTC, not
the device's time zone (otherwise a photo taken after 18:30 on a phone in India landed on the next day and cut groups at the wrong place).

## Big libraries: how the newer API groups stay inside the heap caps

Albums, shared links, search, map, memories, trash and the bulk actions all live in the existing groups (mostly `core`),
so they add no process. They follow these rules; keep them when adding endpoints (helpers are in `src/core/util.js`):

- **A list that can grow with the library is never built as one array.** `streamJsonList` writes it in pages of 500
  (`PAGE_SIZE`) and waits for slow clients: album photos (`GET /albums/:id`), shared-link photos (`/shared-links/me`,
  `/shared-links/:id`) and map markers. Lists and the reply to creating a link carry only a 100-photo preview.
- **Ids from a client are used in chunks of 500** (`chunks`) and the body limit is `BODY_LIMIT` (1 MB, ~25,000 ids),
  so "select all" works and the SQL / memory use does not grow with the selection. Bulk writes run in one transaction.
- **Hard caps on everything else:** search `size` <= 1000, "on this day" = 15 years x 50 photos, folder view 5000,
  zip download streams 64 KB at a time. Downloads load only the columns they need.
- No new always-on code: the new routers load lazily with their group; `sharp` is still only loaded to render a thumbnail
  (core and timeline have the same idle memory).

The big-library rules above were measured with the old multi-process server (about 20-25 MB peak heap for a 10,000-photo
album, 30,000 map markers or a 10,000-id bulk action); they are why none of these lists is built as one array.

## Error log (what the admin sees under Administration > Error log)

Every failure on the server is written to the `error_logs` table by `src/core/log.js`; the web page and `GET /api/error-logs` read it.

| Source | Section | What is logged |
|---|---|---|
| `api` | the first part of the URL (`albums`, `auth`, `assets` ...) | every failed request: 4xx as `warn`, 5xx as `error` (with its stack), unknown URLs, bad JSON, bodies over the size limit, refused logins (with the client address), a download or stream that breaks midway |
| `service` | `server` | an uncaught exception (`fatal`, with its stack; the process then exits) or an unhandled rejection (`error`) |
| `service` | `upload`, `media`, `jobs` | metadata or thumbnails that could not be created for an upload, a failed clean-up of abandoned uploads, a failed place-naming run |
| `web` | set by the page | errors the browser app reports |

Rules that keep it cheap (important on a small server):
- **No successful requests are logged**, only failures. Nothing is written while nothing goes wrong.
- The same failure repeating within 10 seconds is written once; the table keeps the newest 5,000 rows.
- Secrets in URLs (`key`, `password`, `token`, `slug`) are replaced by `***`; request bodies are never logged.
- A failure that is a normal answer (a user without a profile picture) is thrown as `new HttpError(404, msg, { log: false })`
  so it does not bury real problems. A new endpoint needs nothing else: throw `HttpError` and it is logged.

## Tuning (environment variables, see `.env.example`)

`MEDIA_JOBS`, `TRANSFER_CHILD`, `TRANSFER_CHILD_IDLE_SECONDS`, `APP_CHILD`, `APP_CHILD_IDLE_SECONDS`, `JOBS_CHILD`, `SQLITE_CACHE_KB`, `STATUS_TOKEN`, `PORT`, `DB_PATH`, `WEB_BUILD_DIR`.
