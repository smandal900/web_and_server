# Architecture and memory

## Folders in `src/`

| Folder | What is in it |
| --- | --- |
| `index.js` | the server (entry): socket.io, `/api/health`, `/api/server/ping`, starts the housekeeping jobs, forwards requests to the children |
| `core/` | base the rest builds on: `paths`, `db`, `schema`, `log` (error log), `util`, `error-handler`, `system-config`, `version` |
| `auth/` | who is who and who may do what: `auth` (login, tokens), `access` (visibility, ownership) |
| `realtime/` | socket.io: `socket` (main process), `notify` (`emitToUser`, also from a child) |
| `assets/` | the asset domain: `assets` (DTOs, `ingestAsset`), `asset-filter` (WHERE clause), `purge`, `chunk-sweep` (chunked uploads), `similar` (groups of similar photos) |
| `faces/` | face recognition (loaded only by the job "Recognize faces" and the people routes): `models` (ONNX models), `detect`, `embed`, `people` (grouping), `picture` (decode, person crops) |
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
after the admin setting `processes.idleSeconds` (System settings > Server processes; default 120, 0 = never; one value for both) without requests, and are replaced on the next request if they die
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
  (the admin setting `processes.idleSeconds`, the same one as the transfer child's) for both. The connections to the child (`service.js` agent) drop after 10 s idle, before the child's own
  `keepAliveTimeout` (30 s) closes them, so a POST is never sent on a connection that is closing (`proxy.js` retries only bodyless requests).
- **Telling the processes apart:** the server prints `[app] child started (pid 1234)` (also transfer, jobs; and `child stopped, it was idle`) when a
  child starts or leaves, so the pid in `top` / Task Manager can be matched to a name. On Linux every child also names itself with
  `process.title` (`photo:app`, `photo:transfer`, `photo:jobs`: shown by `top`, `htop`, `ps`; `nameProcess` in `children/worker.js`).
  Not on Windows (the title only renames the shared console window; Task Manager > Details > "Command line" shows `app-worker.js` etc.), and
  never on the main process: `deploy/pi-fresh-install.sh` finds it with `pkill -f 'node src/index.js'`, which a new title would stop matching.
- **Transfer child** (`children/transfer.js`, entry `transfer-worker.js`, groups `TRANSFER_GROUPS` = `media,upload`, passed in `ROUTE_GROUPS`): ONE process for uploads and
  downloads: `POST /assets`, `POST /assets/bulk-upload-check`, `/assets/chunked/**` and `/download/**` (zips) (`isTransferRequest`).
  `GET /assets/:id/original` and `/assets/:id/video/playback` are deliberately NOT here: the app child answers single files, so
  watching a video or opening an original does not start `photo:transfer`. **It is replaced after every N
  finished files (admin setting `upload.transferRestartAfter`, System settings > Uploads: whole files, 0 to 1000, default 10, 0 = never)**, so a long backup that never
  lets it idle still gives its memory back (the Pi has 1 GB). Only this child has it. Read when a file finishes, so a change counts without restarting the server;
  `PUT /admin/config` answers 400 for a value outside the range. The environment variable `TRANSFER_CHILD_RESTART_AFTER` only gives the starting value
  (`DEFAULT_ADMIN_CONFIG` in `core/system-config.js`): what the admin saves wins, and the admin page saves the whole config, so after any save the variable no longer
  matters. `createChildService` takes `restartAfter` and `idleSeconds` as a number or a function (`transfer.js` passes `transferRestartAfter` / `childIdleSeconds`); a read that
  fails keeps the last good value, because it runs inside a request's close handler, where a throw would end the server. Its idle stop is the one setting
  for all children (see "Idle stop for every child" below). A "file" is an upload the server answered 2xx: `POST /assets` or `POST /assets/chunked/:id/complete` (`isFileUpload` in `transfer.js`; a duplicate answer
  is a 200 and counts, a refused upload does not); the chunks (`PUT .../chunks/:n`), creating a chunked upload and the checksum checks never
  count. The swap is the idle stop (`retire` in `service.js`), so it happens only at a moment when no request is in flight and the next
  request starts the new child (`[transfer] child stopped, it finished 10 files`); with parallel uploads it can be a few seconds late, but never
  cuts a request (the worker force-exits 4 s after `disconnect`, so a swap with a request running would). Overlapping uploads never leave such a moment by themselves, so once a restart is due
  the NEW requests wait in `ensure(ticket)` (tickets from `begin()`/`end()`, held ones are not counted as running) for at most `holdMs` (4 s) until the running ones are over, then go to the new child;
  if the running ones last longer (a big zip) the wait gives up and nobody waits for `holdPauseMs` (30 s). So a child finishes N files or a few more before it goes. Measured on the Pi: a swap stalls
  requests 1 to 2 s (the new child needs about 1 s), so 1 or 2 is about 3 times slower for bursts of tiny files, 10 costs about 1.4 s per 10 files; the first request after an idle stop takes about 1.7 s (app) / 1.1 s (transfer). Half-received chunked uploads
  are folders in `tmp/`, so the new child carries on with them (`test/transfer-restart.test.js`). A request without credentials gets a 401 from the main process, so anonymous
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
  similar photos are worked out again (`jobs/similar.js`, see "Similar photos" below), the missing previews are created (`createMissingPreviews` in `jobs/previews.js`: every photo / video not in the trash without a
  preview in either format, rendered like the thumbnail route does; only while `image.previewOnDemand.enabled` is false,
  otherwise it returns a "Skipped" note, because the delete job above would remove them again; a file that cannot be rendered is
  reported when the job ends and does not stop the others), and, last of all, the faces of the photos not looked at yet are found and
  grouped into people (`jobs/faces.js`, see "Face recognition" below). A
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
- **System scheduler** (cron on Linux/macOS, Task Scheduler on Windows; `jobs/os-schedule.js`, set up with
  `npm run jobs:schedule -- install [HH:MM] | remove | status`, i.e. `scripts/jobs-schedule.js`). The entry starts `scripts/run-jobs.js`,
  which reserves a run (`claimRun`) and runs the jobs in its own process, exactly like the jobs child but with no running server (the
  admin page shows its progress and Stop works, both live in the database). The admin's `jobs.startTime` stays the one place the time
  is set: `install` without a time takes it from there, and `PUT /api/admin/config` moves the system entry when it changes (before
  saving, so a refusal saves nothing). While the entry exists the settings row `jobs-os-schedule` says so and the server's own timer
  (`jobs/schedule.js`) does not start the jobs; at server start `verifyOsSchedule` deletes that row when the entry is gone, so the
  timer takes over again. Linux: a marked line in the user's crontab (`# immich-web-jobs`, other lines untouched; output goes to
  `data/jobs-cron.log`). Windows: a task `ImmichWebJobs` made through PowerShell (not `schtasks`, which cannot set these): it runs
  after a missed time (`StartWhenAvailable`), on battery, with no time limit, only while the user is logged on. `.env` is read by the
  script itself (`scripts/load-env.js`), so the scheduler needs no environment. The pi deploy script (`pi-fresh-install.sh`) installs
  it. Known limits: cron has no catch-up for a run that fell due while the machine was off (Windows has); a server restart while a
  scheduled run goes marks that run failed (`abortRun` at start) although the script carries on with its current job (the later jobs
  of that run are skipped, `startJob` refuses them); a run cut off by a power loss stays "running" until the server starts.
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
  (`realtimeTranscoding`). hls.js (loaded lazily) plays the playlist wherever the browser has `MediaSource`; the browser's own HLS player
  is used only where it has none (iPhone). Chrome's own HLS player must not be used: every segment is its own ffmpeg run, so the time
  stamps at the joins overlap by a few ms (measured on mypi's static ffmpeg 7.0.2: video 7.4046 s then 7.400 s, audio 37 ms) and Chrome
  stops with "Parsed buffers not in DTS sequence", after which the page fell back to the big original (the PC's ffmpeg 9 happened to be
  clean, so this only showed on the Pi). hls.js re-times them; ExoPlayer (Android) tolerates them. A fatal hls.js media error is retried
  once; any other failure, including the 404, falls back to the original. `VideoView` passes `onRebuffering`, which makes the player
  wait for a buffer (`lib/buffering.ts`) before it starts and whenever it
  runs dry, with the spinner on. How long is the admin's choice, System settings > FFmpeg > "Buffer before playing"
  (`ffmpeg.realtime.bufferSeconds`: 5, 10, 15, 20, 25 or 30; default 20; `STREAM_BUFFER_CHOICES` and `streamBufferSeconds()` in
  `core/system-config.js`; `PUT /admin/config` answers 400 for any other value). `GET /server/features` sends it as
  `realtimeBufferSeconds`; the web app reads it with the features (cached 5 min) and the Android app with its own 5 min copy of the
  `realtimeTranscoding` answer (`ImmichApi.streamBufferMs()`, set as ExoPlayer's `bufferForPlaybackMs` and
  `bufferForPlaybackAfterRebufferMs` for a converted video only), so a change reaches the players within a few minutes: the Pi converts at about 1.1x, so without it the picture stopped for 0.7 s at every 6 s boundary.

## Memory measures

- `sharp`, `exifr`, `thumbhash` are imported lazily (`src/media/media.js`), so sharp is only loaded when a thumbnail is missing.
  (`assets/similar.js` imports the few-KB `thumbhash` decoder statically: regrouping stays synchronous, and it decodes a hash
  only for photos taken within a minute of each other.)
- Image / ffmpeg jobs are gated (`MEDIA_JOBS`, default 1 at a time per process); sharp cache off, 1 thread. Uploads are
  processed in the transfer child, so at most `MEDIA_JOBS` thumbnails / ffmpeg runs happen at once, whatever the number of uploads.
- SQLite: 1 MiB page cache, no mmap, temp tables on disk. The schema is migrated when `core/db.js` is imported.
- Uploads and files are streamed; nothing is buffered in RAM.
- Abandoned chunked uploads are swept once a day by the housekeeping jobs (`assets/chunk-sweep.js`).
- **Idle stop for every child:** ONE admin setting, `processes.idleSeconds` (System settings > Server processes, 0 to 86400 seconds, default 120, 0 = never),
  stops the app child and the transfer child after that long without a request; the next request starts them again. The jobs child is not in it (it exits when its
  run is done). `core/system-config.js` `childIdleSeconds` is what `children/app.js` and `children/transfer.js` hand to `createChildService`. It is asked at the end of EVERY
  request the two children answer (hundreds a second while a timeline loads thumbnails), in the front process, so without a config at hand it reads the database at most
  every 5 s (`CHILD_IDLE_CACHE_MS`). A save counts at once: `children/idle-setting.js` (a pass-through middleware, mounted first in `index.js`) sees a successful
  `PUT /api/admin/config` finish (in the app child or, with `APP_CHILD=0`, in this process), calls `forgetChildIdle()` and `rewatchIdle()` (`service.js`), and a child that is
  already idle arms its timer with the new time counted from the end of its last request (also 0 to a number; before this a child waiting under 0 stayed until another request ended).
  `PUT /admin/config` answers 400 outside 0 to 86400. Before
  this there was an idle time per child (`APP_CHILD_IDLE_SECONDS`, `TRANSFER_CHILD_IDLE_SECONDS`); they now only give the starting value (the transfer one first).
  Tests: `test/transfer-restart.test.js`.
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
- Chunked uploads live only in `tmp/<uploadId>/` (`assets/chunk-sweep.js`), **never in the database** (the `chunked_uploads`
  table is dropped at start): the pieces `<n>.part` (`<n>.part.tmp` while one arrives; a request for a piece that is already
  arriving REPLACES the earlier one: it aborts it, hangs up on its socket and waits for it to remove its `.tmp` file, because a
  sender that lost its network leaves a request that never ends, `requestTimeout` is 0, and the retry must not be refused with
  409 for ever; the replaced request gets a quiet 409 nobody reads) and `session.json`, written when the upload is created (owner, file name and size, chunk size and
  count, dates). **The server empties the whole of `tmp/` at its start, as its first task** (`clearTmp` in `chunk-sweep.js`, no age or other
  check; called in `index.js` right after `app.disable('x-powered-by')`, before the routes load and before it listens, never from
  `paths.js` which every child loads): an unfinished upload does not survive a restart of the
  server (or the exit after an uncaught exception), its device starts that file again; it does survive a child stopping idle or being replaced after N files.
  `getUpload` reads it; an id that is not a UUID, a missing file or another owner's upload is a 404. Receiving a
  chunk writes nothing but the piece. There is no resume window setting: the daily job removes every unfinished folder, except one
  whose newest file changed within the last hour (`ACTIVE_MS`, a fixed safety so a backup that runs at the hour of the job is not
  cut off), which also covers a folder a crash left without `session.json`. A stored `upload.resumeWindowMinutes` of an older
  server is dropped by the config merge. There is no timestamp any more: a client that still sends `timestamp` in the body or `x-chunk-timestamp` on a chunk is simply ignored.
- The web app resumes by itself when the connection drops (`web/src/lib/reconnect.ts`, used by `state/UploadProvider.tsx`): a
  network error, 408, 409, 429 or 502-504 puts the file in "Waiting for connection" and the step is tried again after 2, 5, 10,
  20, then every 30 s (sooner when the browser fires `online`), for 30 minutes without a piece getting through. Every try of a
  chunked upload first asks the server which pieces it has (`GET /assets/chunked/:id`); only a 404 there means the upload is
  gone (then the library is checked by checksum before the file is sent again, because the answer of `complete` may have been
  lost). A manual Retry keeps the checksum, so a big file is not read again. The Android app does not do this yet.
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

## Face recognition (the People page)

Faces are found and grouped **on this server**, by the job "Recognize faces" (`jobs/faces.js`, last in `jobs/list.js`, so after the
previews it reads): once a day with the other jobs, or "Run job" under System settings > Jobs. A new upload is not scanned when it
arrives (the models next to the web server would not fit the Pi's 1 GB comfortably). Settings: System settings > Face recognition
(`machineLearning.facialRecognition.*`: `enabled`, `modelName`, `minScore`, `maxDistance`, `minFaces`; `machineLearning.enabled`
must stay true, there is no switch for it); both are on by default.
- Models: InsightFace's, the files Immich uses. `buffalo_s` by default (SCRFD 500M detector 2.5 MB + MobileFaceNet 13 MB); `buffalo_l`
  is more exact and needs about 200 MB more. Run with ONNX Runtime (`onnxruntime-node`, a normal dependency; the deploy scripts
  delete the binaries of the other systems, about 270 MB). The two `model.onnx` files are fetched on first use into `data/models/<name>/{detection,recognition}/`
  (from `FACE_MODELS_URL`, default `https://huggingface.co/immich-app`; copy them there by hand to work offline). Nothing else leaves the server.
  `faces/models.js` loads them lazily and the job releases them at the end, so only the jobs child ever holds them
  (about 100 MB for the whole job on a PC). `FACE_THREADS` (default 2) = ONNX threads.
- Pipeline per photo (`faces/`): `picture.js` decodes the preview (or the original, shrunk) to at most 1440 px, upright, raw RGB;
  `detect.js` runs SCRFD on it letter-boxed to 640 x 640 and decodes boxes and five landmarks (anchor grids 8/16/32, NMS 0.4, `minScore`);
  faces under 36 px (`MIN_FACE_PX`) are dropped as too blurred; `embed.js` warps each face onto the 112 x 112 ArcFace template with a
  least-squares similarity transform and the recognition network answers 512 numbers, scaled to length 1 and stored as **signed bytes**
  (+-127, `asset_faces.embedding`, 512 bytes a face). Distance between two faces = 1 - dot product.
- Tables: `asset_faces` (box in the pixels of `image_width x image_height`, `score`, `embedding`, `model`, `person_id`, `excluded`,
  `grouped`, `source` = `machine-learning` | `manual`), `assets.faces_scanned_at` (a photo is scanned once; NULL = to do; a photo
  that cannot be decoded is also marked, and the job reports it), `people.face_id` (the face whose crop is the person's picture).
  `person_assets` is only a copy of "which person is on which photo", kept by three triggers on `asset_faces` (`core/schema.js`): change faces, never `person_assets`.
- Grouping (`faces/people.js`, DBSCAN like Immich's job, all in memory per owner): a face within `maxDistance` (0.5) of one of the 12 surest faces of an
  existing person joins that person; else a face (or a neighbour of it) with at least `minFaces - 1` (3 - 1) neighbours among the faces nobody owns starts a new
  person with them, and the person grows through every member that has enough neighbours itself. Everything else stays with nobody and is looked at again when a
  later photo brings it a neighbour (`grouped` = 1 once a face was a candidate, so a run only starts from new faces, but old loose ones still count as neighbours).
  It is brute force, (new faces) x (loose faces) x 512 multiplications (a PC: 5,000 loose faces all new at once 17 s; 100 new among 5,000 loose 2.6 s; the Pi is several
  times slower, not measured). The job groups every 150 photos, so the work is spread over the scan, people appear while it scans, and Stop ends at a safe
  point (between photos, between faces of the grouping); what was saved stays.
- The person's round picture is the face cut out of its photo with room around it (`picture.js makePersonThumbnail`, 250 px webp in
  `data/thumbs/people/<id>.webp`, served by `GET /people/:id/thumbnail` with `no-cache`, `updated_at` changes when it is remade); a person made by hand and
  never given a face falls back to the whole photo. The job's last step (`tidyPeople`) deletes unnamed people with no photo left and makes the missing pictures.
- What the user does wins over the machine: deleting a person sets `excluded = 1` on their faces (they are not grouped into a new person the next night);
  taking a face off (`DELETE /faces/:id`) does the same; `PUT /faces/:id` gives a face to a person; a face drawn by hand (`POST /faces`, source `manual`) has no
  embedding. Merging moves the faces. Editing a photo (crop / rotate / mirror) forgets its faces and scans it again (the boxes belong to the old picture).
  Photos in the trash and the locked folder are not scanned.
- API (`routes/organize.js`): `GET/POST /people`, `PUT /people` (bulk, the "Show & hide people" page), `GET/PUT/DELETE /people/:id`, `POST /people/:id/merge`,
  `GET /people/:id/statistics`, `GET /people/:id/thumbnail`, and `GET /faces?id=<asset>`, `POST /faces`, `PUT/DELETE /faces/:id`. The list is favourites first, then named,
  then by number of photos; a person is listed when it has a name or a photo. An asset DTO's `people[]` carries each person's `faces` (boxes) in that photo; hidden people are left out.
  **Not done:** sharing people with a cluster group (`GET/PUT /people/:id/users`), merge suggestions, a "reset and scan everything again" button
  (to redo everything: delete `asset_faces` and `people`, set `assets.faces_scanned_at` to NULL, run the job).
- Tests: `test/faces.test.js` (`npm test`) covers alignment, crops, grouping and the triggers without the neural networks.

## Duplicate photos (Utilities > Review duplicates)

The page finds photos that **look the same** (a resized copy, one saved again or sent through a messenger, a lightly edited one). There is no
machine-learning model behind it: a photo gets a 128-bit **difference hash** (`assets/duplicates.js`): shrunk to 9 x 9 grey pixels, one bit for
"darker than the right neighbour" (64) and one for "darker than the one below" (64). Two photos are one picture when at most `maxDifference` bits
differ (default 8 of 128; a resized or re-encoded copy differs in 0-4) **and** their thumbhashes have the same shape and a mean colour difference
of at most 20 (stops two flat pictures with the same few bits from joining). The same file twice cannot exist (same checksum is refused at upload).
- Job "Find duplicate photos" (`jobs/duplicates.js`, after "Group similar photos" in `jobs/list.js`): fingerprints every photo that has none (from the
  250 px thumbnail, the original when there is none; once per photo, an unreadable one is marked `''` and not tried again), then works the groups of
  every owner out again from the stored fingerprints (no picture is read, so a changed setting counts the next night; it can be stopped at any photo).
  New uploads are looked at by the nightly run or "Run job"; nothing runs at upload time.
- Columns: `assets.dup_hash` (32 hex characters; NULL = to do, `''` = unreadable), `assets.duplicate_id` (the id of the group's oldest photo, NULL = no
  duplicate). Table `duplicate_dismissals(asset_a, asset_b)` (ids in order; cascade with the photos): the pairs the user called "not duplicates", never
  grouped again. A photo joins the first group leader it is close to and is only compared with that leader, so a chain of near copies cannot drift.
  It is brute force, (photos)^2 / 2 pairs of four 32-bit words (a PC: 7,000 photos well under a second; 100,000 would be minutes on the Pi, still a nightly job).
  Photos in the trash, the locked folder, hidden ones and videos are not looked at.
- Settings: System settings > Duplicate detection (`machineLearning.duplicateDetection.{enabled, maxDifference}`, on by default; `GET /server/features`
  `duplicateDetection` follows `ml.enabled && enabled`). A config saved by an older server holds `{ enabled: false, maxDistance }` (a switch that had no engine):
  `getAdminConfig` ignores it until a setting with `maxDifference` is saved.
- API (`routes/duplicates.js`): `GET /duplicates` (the 200 groups with the newest photos, each `{ duplicateId, assets }`, biggest file first, photos in the trash left
  out, a group with fewer than two photos left is not listed), `POST /duplicates/resolve` (`{ groups: [{ duplicateId, keepAssetIds, trashAssetIds }] }`: all checked first,
  at least one photo kept, every id must be in that group; trashed photos go where every deleted photo goes, `removeAssets` in `assets/purge.js`: the trash, or away for
  good when the trash is off), `DELETE /duplicates/:id` ("not duplicates"). Resolving or dismissing frees the whole group (`duplicate_id` NULL).
  **Not done:** album membership and favourites of a trashed copy are not carried over to the kept one (the copy stays in the trash for the trash days, so it can be restored).
- Tests: `test/duplicates.test.js` (`npm test`): fingerprints of real (generated) pictures, grouping rules, the database side, the settings migration. The routes were
  checked end to end against a throwaway server (import, job through the admin API, list, refused requests, resolve, dismiss, next night's run).
- **Not tuned on a real library:** 8 bits is a first guess from generated pictures. After the first run on the Pi look at the groups; shots taken one after another can
  fall inside it. Lower the setting for fewer, surer groups.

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

`MEDIA_JOBS`, `FACE_THREADS`, `FACE_MODELS_URL`, `TRANSFER_CHILD`, `APP_CHILD`, `JOBS_CHILD`, and the starting values of two admin settings (the page wins once it was saved:
`TRANSFER_CHILD_IDLE_SECONDS`, else `APP_CHILD_IDLE_SECONDS`, for `processes.idleSeconds`; `TRANSFER_CHILD_RESTART_AFTER` for `upload.transferRestartAfter`), `SQLITE_CACHE_KB`, `STATUS_TOKEN`, `PORT`, `DB_PATH`, `WEB_BUILD_DIR`.
