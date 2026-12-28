# Architecture and memory

## Folders in `src/`

| Folder | What is in it |
| --- | --- |
| `index.js` | the entry (`npm start`, the service): checks `appsettings.json`, then starts `server.js`, or, when the file is missing or wrong, `settings-error.js` (a page with the errors and nothing else) |
| `server.js` | the server: socket.io, `/api/health`, `/api/server/ping`, starts the housekeeping jobs, forwards requests to the children |
| `core/` | base the rest builds on: `paths`, `db`, `schema`, `log` (error log), `util`, `error-handler`, `system-config`, `version`, `db-browser` (the read-only Database page) |
| `auth/` | who is who and who may do what: `auth` (login, tokens), `access` (visibility, ownership), `attempts` (limits on guessing sign-ins, passwords and PINs), `user-budget` (requests per minute of a user) |
| `realtime/` | socket.io: `socket` (main process), `notify` (`emitToUser`, also from a child) |
| `assets/` | the asset domain: `assets` (DTOs, `ingestAsset`), `asset-filter` (WHERE clause), `purge`, `chunk-sweep` (chunked uploads), `similar` (groups of similar photos) |
| `faces/` | face recognition (loaded only by the job "Recognize faces" and the people routes): `models` (ONNX models), `detect`, `embed`, `people` (grouping), `picture` (decode, person crops) |
| `media/` | file and format work: `media` (sharp / ffmpeg / exif), `geocode` (offline places), `zip` |
| `routes/` | the HTTP routers, one file per area; `routes/index.js` is the table of groups |
| `jobs/` | housekeeping jobs (`jobs/index.js` runs them all), in the jobs child |
| `children/` | the child processes (app, transfer, jobs) and what they share |

Anything the mobile app calls on a timer must be answered in `server.js`, not in a child: `/api/server/ping` (every 4 s while the app runs, `ConnectionMonitor.kt`) would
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
after `children.idleSeconds` of `appsettings.json` (shipped 120, 0 = never; one value for both) without requests, and are replaced on the next request if they die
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
  (`children.idleSeconds` of `appsettings.json`, the same one as the transfer child's) for both. The connections to the child (`service.js` agent) drop after 10 s idle, before the child's own
  `keepAliveTimeout` (30 s) closes them, so a POST is never sent on a connection that is closing (`proxy.js` retries only bodyless requests).
- **Telling the processes apart:** the server prints `[app] child started (pid 1234)` (also transfer, jobs; and `child stopped, it was idle`) when a
  child starts or leaves, so the pid in `top` / Task Manager can be matched to a name. On Linux every child also names itself with
  `process.title` (`photo:app`, `photo:transfer`, `photo:jobs`: shown by `top`, `htop`, `ps`; `nameProcess` in `children/worker.js`).
  Not on Windows (the title only renames the shared console window; Task Manager > Details > "Command line" shows `app-worker.js` etc.), and
  never on the main process: `deploy/pi-fresh-install.sh` finds it with `pkill -f 'node src/index.js'`, which a new title would stop matching.
- **Transfer child** (`children/transfer.js`, entry `transfer-worker.js`, groups `TRANSFER_GROUPS` = `media,upload`, passed in `ROUTE_GROUPS`): ONE process for uploads and
  downloads: `POST /assets`, `POST /assets/bulk-upload-check`, `/assets/chunked/**`, `POST /admin/import-files` (one file of Administration > Import files, router `admin-import.js`, counts as a file; the GET listing stays in the app child) and `/download/**` (zips) (`isTransferRequest`).
  `GET /assets/:id/original` and `/assets/:id/video/playback` are deliberately NOT here: the app child answers single files, so
  watching a video or opening an original does not start `photo:transfer`. **It is replaced after every N
  finished files (`upload.transferRestartAfter` in `appsettings.json`: whole files, 0 to 1000, shipped 10, 0 = never; no longer an admin setting, no longer an environment variable)**, so a long backup that never
  lets it idle still gives its memory back (the Pi has 1 GB). Only this child has it. Read once at start, so a change counts after a restart of the server.
  `createChildService` takes `restartAfter` and `idleSeconds` as plain numbers (`transfer.js` and `app.js` pass them from `appSettings`). Its idle stop is the one setting
  for all children (see "Idle stop for every child" below). A "file" is an upload the server answered 2xx: `POST /assets` or `POST /assets/chunked/:id/complete` (`isFileUpload` in `transfer.js`; a duplicate answer
  is a 200 and counts, a refused upload does not); the chunks (`PUT .../chunks/:n`), creating a chunked upload and the checksum checks never
  count. The swap is the idle stop (`retire` in `service.js`), so it happens only at a moment when no request is in flight and the next
  request starts the new child (`[transfer] child stopped, it finished 10 files`); with parallel uploads it can be a few seconds late, but never
  cuts a request (the worker force-exits 4 s after `disconnect`, so a swap with a request running would). Overlapping uploads never leave such a moment by themselves, so once a restart is due
  the NEW requests wait in `ensure(ticket)` (tickets from `begin()`/`end()`, held ones are not counted as running) for at most `holdMs` (4 s) until the running ones are over, then go to the new child;
  if the running ones last longer (a big zip) the wait gives up and nobody waits for `holdPauseMs` (30 s). So a child finishes N files or a few more before it goes. Measured on the Pi: a swap stalls
  requests 1 to 2 s (the new child needs about 1 s), so 1 or 2 is about 3 times slower for bursts of tiny files, 10 costs about 1.4 s per 10 files; the first request after an idle stop takes about 1.7 s (app) / 1.1 s (transfer). Half-received chunked uploads
  are folders in `tmp/`, so the new child carries on with them. A request without credentials gets a 401 from the main process, so anonymous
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
  (`jobs/places.js`), old trash is emptied (`jobs/trash.js`), the groups of
  similar photos are worked out again (`jobs/similar.js`, see "Similar photos" below), and, last of all, the faces of the photos not looked at yet are found and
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
  which `jobs/index.js` records as `stopped` with a note of what was done ("Deleted 22 items before it was stopped"). So nothing is left
  half written, a stopped job picks up where it left off when it is run again, and it works
  the same in the jobs child and with `JOBS_CHILD=0`. The run then goes on with the jobs that were not stopped. A new job must call
  `checkStop()` inside its long loops, or "Stop" waits until it ends. A job stuck inside one call (a hung ffmpeg) is not killed by
  Stop; restarting the server marks it failed.
- **Pause while uploading** (admin setting `jobs.pauseForUploads`, default on; System settings > Jobs). The uploads are answered by the
  transfer child and the jobs run in another process (or in cron's `scripts/run-jobs.js`), so the signal is the settings row
  `uploads-activity` `{ busy, at }` (`jobs/upload-activity.js`). The server front writes it (`trackUploads` in `children/transfer.js`,
  mounted in `server.js`: every upload request with credentials, i.e. `POST /assets`, `bulk-upload-check`, `/assets/chunked/**`, import-files,
  never downloads or GETs) when the first request starts and the last one ends, plus a heartbeat every 10 s; a "busy" older than 30 s counts
  as quiet. `checkStop()` then throws `JobPaused` (same safe points as Stop), `jobs/index.js` ends the job as state `paused`, marks the
  jobs still waiting `paused` too (`pauseWaiting`) and ends the run (the jobs child exits and gives its memory back; a job is also not
  started at all while an upload goes). `jobs/resume.js` (a 15 s timer in the server, `watchPausedJobs`) calls `requestJobs(<paused ids>)`
  once no upload was seen for 60 s (`QUIET_SECONDS`: a backup has short gaps between files), or at once when the setting is off. Stop on a
  paused job (no run is going then) makes it `stopped`, so it does not start again. Resuming needs the server to be running, which it is
  whenever files are uploaded.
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
- **Files uploaded at once** by the web app, per browser tab: admin setting `upload.parallelUploads` (System settings > Uploads, 1 to 6, default 2; 6 is
  what a browser sends to one server at a time over HTTP/1.1). `PUT /admin/config` answers 400 outside that. The web app reads it from `GET /server/config`
  and asks again every 10 s while it has files to send, so no restart or reload is needed; a lower number lets the running files finish first. The Android
  app does not use it.
- SQLite: 1 MiB page cache, no mmap, temp tables on disk. The schema is migrated when `core/db.js` is imported.
- Uploads and files are streamed; nothing is buffered in RAM.
- Abandoned chunked uploads are swept once a day by the housekeeping jobs (`assets/chunk-sweep.js`).
- **Idle stop for every child:** ONE setting, `children.idleSeconds` in `appsettings.json` (0 to 86400 seconds, shipped 120, 0 = never; no longer an admin
  setting, no longer an environment variable), stops the app child and the transfer child after that long without a request; the next request starts them again.
  The jobs child is not in it (it exits when its run is done). `children/app.js` and `children/transfer.js` hand the number to `createChildService`. It is read once at
  start, so a change counts after a restart of the server (before, the admin page changed it live; `children/idle-setting.js`, `forgetChildIdle` and `rewatchIdle` are gone).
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
  check; called in `server.js` right after `app.disable('x-powered-by')`, before the routes load and before it listens, never from
  `paths.js` which every child loads): an unfinished upload does not survive a restart of the
  server (or the exit after an uncaught exception), its device starts that file again; it does survive a child stopping idle or being replaced after N files.
  `getUpload` reads it; an id that is not a UUID, a missing file or another owner's upload is a 404. Receiving a
  chunk writes nothing but the piece. The daily job removes every unfinished folder, except one
  whose newest file changed within the last `upload.abandonedAfterMinutes` (`appsettings.json`, shipped 60, 1 to 10080, so a backup
  that runs at the hour of the job is not cut off), which also covers a folder a crash left without `session.json`. There is no timestamp any more: a client that still sends `timestamp` in the body or `x-chunk-timestamp` on a chunk is simply ignored.
- The web app resumes by itself when the connection drops (`web/src/lib/reconnect.ts`, used by `state/UploadProvider.tsx`): a
  network error, 408, 409, 429 or 502-504 puts the file in "Waiting for connection" and the step is tried again after 2, 5, 10,
  20, then every 30 s (sooner when the browser fires `online`), for 30 minutes without a piece getting through. Every try of a
  chunked upload first asks the server which pieces it has (`GET /assets/chunked/:id`); only a 404 there means the upload is
  gone (then the library is checked by checksum before the file is sent again, because the answer of `complete` may have been
  lost). A manual Retry keeps the checksum, so a big file is not read again. The Android app does not do this yet.
- A response that is sent before the request body is read (a refused chunk) is fine: Node answers and closes the connection
  cleanly, and `server.js` sets `requestTimeout = 0` so long uploads and video streams are not cut off.

## Similar photos (one tile for shots taken seconds apart that look alike)

The server decides once and stores it, so every client (web, Android app) shows the same groups and none of them decodes or
keeps thumbhashes. `assets.similar_id` = the id of the group's first (newest) photo, NULL for a photo that is alone. The timeline
(`GET /timeline/bucket`) sends it as the column `similarId` (null for a photo in a stack: it keeps its own tile); a client shows a
run of neighbours with the same id as one tile (`web/src/lib/similar.ts`, `Similar.kt`). A server older than this sends no
`similarId`, and the clients then simply show no groups. The "Group similar photos" switches of the apps only hide/show them.

Rules (`assets/similar.js`): same owner, same day of the photographer's clock
(`local_date_time`, the clock the timeline is ordered and bucketed by: a timestamp, so a day is the 86,400 seconds from its UTC midnight), photos only (a video ends a group); a photo joins when it is
within `GAP_MS` (60 s) of the previous photo of the group and differs at most `MAX_DIFFERENCE` (30, mean per colour channel 0-255 of the
decoded thumbhashes) from the group's FIRST photo. Trash, archive, favorites and stacks do not matter to the grouping (the timeline
hides what it must), so changing them never needs a regroup.

When it is worked out again, per owner and day (`regroupDay`: reads the day's rows, saves only what changed): after an upload
(`ingestAsset`), when the date of photos is changed (`PUT /assets`, old and new day), after an edit (`storeEdits`, the thumbhash changes)
and after photos are deleted for good (`purgeAssets`). The daily job "Group similar photos" (`jobs/similar.js`, `regroupAll`) does the whole
library: it fills in a library from before the column existed (until it has run once, nothing is grouped: press "Run job" under System
settings > Jobs after updating) and repairs what a crash left behind. Changing the constants means running that job.

Thumbhashes are stored whole, with their colour (28 characters for a 4:3 or 16:9 photo, 32 square, 24 for a tall phone screenshot):
comparing hashes without the colour judged other pictures wrongly, so do not shorten them to save space. Ones stored short (from
13 December 2026) are made again from the thumbnail by the same job, before it groups (`media/thumbhash-short.js`).

Day headings on the apps use the same clock: web `dayKey` and Android `dayOf` take `fileCreatedAt` + `localOffsetHours` read as UTC, not
the device's time zone (otherwise a photo taken after 18:30 on a phone in India landed on the next day and cut groups at the wrong place).

## Face recognition (the People page)

Faces are found and grouped **on this server**, by the job "Recognize faces" (`jobs/faces.js`, last in `jobs/list.js`; it reads a photo's preview when there is
one, otherwise the original): once a day with the other jobs, or "Run job" under System settings > Jobs. A new upload is not scanned when it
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
- The routes were checked end to end against a throwaway server (import, job through the admin API, list, refused requests, resolve, dismiss, next night's run).
- **Not tuned on a real library:** 8 bits is a first guess from generated pictures. After the first run on the Pi look at the groups; shots taken one after another can
  fall inside it. Lower the setting for fewer, surer groups.

## Big libraries: how the newer API groups stay inside the heap caps

Albums, shared links, search, map, memories, trash and the bulk actions all live in the existing groups (mostly `core`),
so they add no process. They follow these rules; keep them when adding endpoints (helpers are in `src/core/util.js`):

- **A list that can grow with the library is never built as one array.** `streamJsonList` writes it in pages of 500
  (`PAGE_SIZE`) and waits for slow clients: album photos (`GET /albums/:id`), shared-link photos (`/shared-links/me`,
  `/shared-links/:id`) and map markers. Lists and the reply to creating a link carry only a 100-photo preview.
- **Ids from a client are used in chunks of 500** (`chunks`) and the body limit is `BODY_LIMIT` (1 MB, ~25,000 ids; `api.jsonBodyLimit` in `appsettings.json`),
  so "select all" works and the SQL / memory use does not grow with the selection. Bulk writes run in one transaction.
- **Hard caps on everything else:** search `size` <= 1000, "on this day" = 15 years x 50 photos (`memories.*` in `appsettings.json`), folder view 5000,
  zip download streams 64 KB at a time. Downloads load only the columns they need.
- No new always-on code: the new routers load lazily with their group; `sharp` is still only loaded to render a thumbnail
  (core and timeline have the same idle memory).

The big-library rules above were measured with the old multi-process server (about 20-25 MB peak heap for a 10,000-photo
album, 30,000 map markers or a 10,000-id bulk action); they are why none of these lists is built as one array.

## Timestamps: every moment in the database is a Unix timestamp

Every time the database keeps is whole seconds since 1970-01-01 UTC in an `INTEGER` column (`1781284542`), never ISO text: `created_at`,
`updated_at`, `deleted_at`, `file_created_at`, `file_modified_at`, `local_date_time`, `faces_scanned_at`, `added_at`, `expires_at`,
`elevated_at` (the list is `TIME_COLUMNS` in `core/schema.js`). `local_date_time` is the wall clock where the photo was taken counted as if it
were UTC, so the year, month and day come out of `strftime('%Y-%m-%d', local_date_time, 'unixepoch')` (a month or a day in a query is a range
of seconds, which also lets `idx_assets_timeline` work). Two things stay text on purpose: `people.birth_date` (a calendar day, no time of
day) and the JSON in `assets.exif` (the camera's own words). The JSON rows `jobs-status` and `jobs-os-schedule` in `settings` hold timestamps too.
- **In code** (`core/util.js`): `nowSec()` for "now", `NOW_SQL` (`unixepoch()`) inside SQL, `toEpoch(value)` for what a client sends (ISO text, a
  Date, null when it is not a date) and `epochToIso(seconds)` for the few answers that are text on the wire (`exifInfo.dateTimeOriginal`,
  `modifyDate`, an album's `startDate`, `endDate`, `lastModifiedAssetTimestamp`). The wire is unchanged: `core/dates.js` already sent whole
  seconds, so a stored date goes out as it is. A new date column needs a line in `TIME_COLUMNS` and, if its answer key is not in `DATE_KEYS`
  (`core/dates.js`, and the web and Android lists that mirror it), either that or `epochToIso`.
- **Ordering at whole seconds**: two rows made in the same second tie, so an order that matters adds a tie-break (`id`, or `rowid` for a table
  with a text key: comments, sessions, shared links, albums).
- **An older database** (ISO text) is converted by `convertTimesToSeconds` at the end of `migrate()`, so at the first start of this version: each
  table with a TEXT time column is built again with INTEGER columns (the steps of sqlite.org/lang_altertable.html: new table from the old one's
  own CREATE statement, rows copied with their `rowid` and an AUTOINCREMENT number kept, old table dropped, new one renamed, indexes and
  triggers made again), in one `BEGIN IMMEDIATE` transaction with foreign keys off (restored after), so a failure leaves the database as it was
  and the server and a script opening the file at once take turns. A value that is not a date becomes NULL, or 0 where the column may not be
  empty. A start that finds nothing to convert touches nothing.
- **Going back** is not automatic: a database that was converted cannot be opened by the older server (its queries compare text). Keep the
  backup made before the update.

## Deleted files: a photo deleted for good is not uploaded again

- `deleted_assets` (owner, SHA-1, time, file name; the name is only for the admin to read) gets a row in `purgeAssets` (`assets/purge.js`), so from every permanent delete: delete forever,
  Empty trash, the trash job, and any delete while the trash is switched off. A photo still in Trash is not listed.
- `ingestAsset` then stores nothing and returns `{ deleted: true }`; the upload answers `{ status: 'deleted' }` (no id),
  `bulk-upload-check` answers `reject` / `deleted`, and the folder import leaves the file where it is.
- `GET /api/assets/deleted` lists the checksums (the phone marks those files as not backed up, so Free Up Space never offers them);
  `POST /api/assets/deleted/forget { checksums }` is behind "Back up again" (phone) and "Upload again" (web).
- Photos purged before this table existed are not in it.

## "Also delete from my phone" (web delete popups)

- `DELETE /api/assets { ids, force, deleteFromDevice }` sets `assets.delete_from_device`; `rememberDeleted` carries it to `deleted_assets.delete_from_device`;
  restoring from Trash clears it. On a delete for good a missing `deleteFromDevice` keeps the stored choice (the phone app, Empty
  trash, duplicates), `false` takes it back. `POST /api/assets/device-deletes/count { ids }` tells "Delete permanently" how many
  are ticked: the box starts ticked (all), mixed (some) or unticked (none), and the web sends the value only if the user clicks it.
- `GET /api/assets/device-deletes` -> `{ trashed, deleted }` checksums. The phone app (`BackupManager.syncDeviceDeletes`) moves its copies of `trashed` to its
  bin, deletes those of `deleted` for good, and takes back from the bin what it moved there once the photo is restored.
- Without the box the phone keeps its file and shows it: `GET /api/assets/deleted` also returns `trashed` (checksums in the trash, not ticked), and the
  app lists its own file for those on Photos, without a cloud icon (`LocalSnapshot.trashedKeys`). Permanently deleted ones are in `checksums` as before.
- The phone acts only while the app is open. Its bin empties itself after 30 days whatever "Days to keep" says.

## Database page (Administration > Database): every table, read-only

`GET /api/admin/database/tables` lists the tables (name, column count, row count) and `GET /api/admin/database/tables/:name?page=&size=` gives one
page of rows (`routes/admin.js`, so admin only; the logic is `core/db-browser.js`, which takes the database as an argument). Rules:
- **It only reads**: `SELECT` and `PRAGMA table_info`. The table name that reaches the SQL is one `sqlite_master` listed, never the text the
  browser sent (anything else is 404 "There is no such table"), and it is quoted. SQLite's own `sqlite_*` tables are left out.
- **A new table needs nothing**: the list comes from the database itself.
- Rows come oldest first (`ORDER BY rowid`), 100 a page by default, never more than 200 (a row can hold a stack trace or the system config).
  A BLOB is sent as `{ blob: bytes }`, never as bytes.
- **Search**: `?search=` (at most 200 characters) keeps the rows with that text in any column, ASCII letters in either case, `%` and `_`
  taken literally; `total` is then the number of matches. Secret columns and BLOBs are not looked in, so a hidden value cannot be guessed
  from what matches. `settings` is filtered after masking, for the same reason. It reads the whole table, and the request guard
  (`auth/injection-guard.js`) refuses a text that looks like an SQL injection.
- **Credentials are never sent.** `SECRET_COLUMNS` in `db-browser.js` names them (`users.password_hash`, `users.pin_hash`, `sessions.token_hash`,
  `shared_links.key`, `shared_links.password`): a value there arrives as `{ hidden: true }` (NULL stays NULL, so "no PIN set" is visible). In the
  `settings` table's JSON, a text under a key that ENDS in `secret`, `password`, `token`, `apikey` or `privatekey` is
  replaced by `(hidden)`; a key that merely contains the word (`tokenEndpointAuthMethod`) is shown.
- **Adding a column that holds a credential**: add it to `SECRET_COLUMNS` (a column whose name looks like a credential: password, token, secret, pin, salt, hash, key...
  must be hidden or listed in `HARMLESS`).
- The answer uses arrays of arrays (`rows[i][j]`, in the order of `columns`), so the wire format's date and yes/no rules (`core/dates.js`,
  `flags.js`, which work on key names) do not touch the data: a date column arrives as the number the database holds (a timestamp, see above).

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
- The same failure repeating within 10 seconds is written once; the table keeps the newest 5,000 rows (both are `errorLog.*` in `appsettings.json`).
- A mistake in `appsettings.json` is NOT written here: the server does not even open the database then (see "appsettings.json" below).
- Secrets in URLs (`key`, `password`, `token`, `slug`) are replaced by `***`; request bodies are never logged.
- A failure that is a normal answer (a user without a profile picture) is thrown as `new HttpError(404, msg, { log: false })`
  so it does not bury real problems. A new endpoint needs nothing else: throw `HttpError` and it is logged.

## Limits on guessing (`auth/attempts.js`, `auth/user-budget.js`; numbers: `rateLimit.*` in `appsettings.json`)

Four limits, all answered with `429` + a `Retry-After` header + a message the web login page shows as it is ("Too many sign-in attempts. Try again in 12 minutes.").
- **Sign-in per address** (`limitLoginByIp`, mounted in `server.js` on `/api/auth`, so it runs in the long-lived front BEFORE any child starts
  and before any password is hashed). `POST /auth/login` and `/auth/admin-sign-up`: 15 attempts per 15 minutes per address, every POST counts
  (an empty or broken body too), an answer below 400 gives that one attempt back (not the others: an address that owns an account must not
  win back the tries it spent guessing at other accounts). The block ends when the oldest counted attempt is 15 minutes old.
- **Password / PIN checks per user** (`guard(SECRET_RULE, user.id)` in `routes/auth.js`): `change-password`, `session/unlock`, and `PUT` / `DELETE`
  `pin-code` share ONE counter per user, 5 wrong per 15 minutes. A right answer clears the user's counter. Counted before the secret is
  checked, so a user over the limit learns nothing, not even that the next guess would have been right. This is the one that matters for
  the locked-folder PIN (4 to 6 digits): a stolen session token could otherwise try all 10,000.
- **Requests per minute per user** (`chargeUser` in `requireAuth`): a token bucket of 3000, in memory, counted only in the app child
  (`enableUserBudget`; not the transfer child, whose uploads and downloads are thousands of requests of their own). A flood guard, not a quota.
  **Thumbnails are not counted** (`isThumbnailRequest`: any `GET .../thumbnail`, photos and people): an `<img>` or the phone's image loader cannot
  try again after a 429, so a refused tile stayed grey until the page was reloaded (found on the phone, 2026-12-17). The rest of the API is counted.
- **Per kind of request** (`limitByClass` in `auth/route-limits.js`, mounted in `server.js` on `/api` right after `limitLoginByIp`, so it also
  runs in the front BEFORE any child starts: a flood of refusals never wakes the app or transfer child). `classify(method, path)` is the one
  table that says which class a URL belongs to; a URL in no class is the ordinary API (the per-user budget above). Classes (settings `rateLimit.*`,
  per minute): `anonymous` 60 per address (`GET /public/*`, `/server/config|features|version|about|media-types`), `errorReport` 20 per address
  (`POST /error-logs`), `heavy` 60 per user (`POST /search/smart|metadata`), `uploadFile` 200 per user (`POST /assets`, `/assets/chunked`,
  `.../complete`, `bulk-upload-check`), `uploadPiece` 2000 per user (`PUT /assets/chunked/:id/chunks/:n`), `download` 300 per user (`/download/**`,
  `GET /assets/:id/original|video/playback`), `admin` 120 per user (everything under `/admin`). A per-user class counts the signed-in user
  (`authenticate(req)`: one indexed lookup); a request with no valid session is counted under its address in the same class, so a made-up token
  gains nothing. Same token bucket as the per-user budget (`createBudget`, in memory). Not counted: thumbnails, `/api/health`, `/api/server/ping`
  (answered before this runs), `/auth/*` (its own rules above), reading the error log. A refusal carries `Retry-After` and `RateLimit-Limit`
  and writes ONE `warn` line per class and caller per minute (section `rate-limit`), not one per refused request. Both the web uploader
  (`isTransient`) and the Android `Uploader` already wait and retry on 429. Added 2026-12-17; the sign-in default became 15 per 15 minutes.
  **Every one of these keys is mandatory: a server started with an `appsettings.json` that lacks them shows the settings error page only**
  (add the seven keys to the Pi's copy BEFORE it gets this code).- **Where the counts live.** Sign-in and secret attempts are rows of the table `auth_attempts` (SQLite), so a restart of the server or the exit
  of an idle child gives an attacker no fresh start; rows older than their window are deleted (every 25th call). The per-minute budget is
  in memory on purpose (losing it costs nothing).
- **Which address.** The address of the TCP connection, NEVER the `X-Forwarded-For` the caller wrote (`logRequestFailure` still shows that
  header's first value in the log, which a caller can fake: do not rely on it). Behind a reverse proxy, list the proxy in `.env`
  `TRUSTED_PROXIES`: the header is then read from the right, up to the first address that is not a listed proxy. Without it every visitor of
  a proxied server shares the proxy's address and one bad guesser blocks everybody. IPv6 callers are counted by their /64.
- The attempt that uses the last try writes one `warn` line to the error log (section `auth`); the refusals after it are not logged one by one.
- Not done: an account lock by e-mail (it would let a stranger lock the owner out), and a growing block time for repeat offenders.

## SQL injection: four lines of defence (`auth/injection-guard.js`, `core/sql-guard.js`, `core/db.js`)
1. **The wall: parameters.** A value from a request never goes into SQL text, only through `?`. The pieces that ARE spliced in are fixed
   strings (column lists, `NOW_SQL`), `ASC`/`DESC` chosen from a boolean, `placeholders(list)`, or a table name taken from `sqlite_master`
   and quoted (`db-browser.js`). A new route keeps to this rule; the two nets and the test below are for the day someone forgets.
2. **Net 1, the request** (`rejectSqlInjection`, after `express.json()` in `route-worker.js`, and in `server.js` when `APP_CHILD=0`): the
   URL path, query string and JSON body (every value, and every key) are searched for a stacked statement (`; drop table`, `; update x set`),
   `UNION SELECT`, an always-true test (`' OR '1'='1`, `1 OR 1=1`), a comment cutting a query off (`' --`), `sqlite_master`, a SQLite
   function (`load_extension`, `randomblob`...), a time delay (`sleep(`), `ATTACH DATABASE`. Percent-encoding is undone up to 3 times and
   `/**/` read as a space. A hit is a 400 "The request was refused" (no hint which rule), written to the error log with where it was found
   (`body.ids[0]`) and which rule, never the value. A key named like a password / secret / token / `key` is never judged (any text can be a
   password). The patterns are narrow on purpose: "Rock; update later", "select photos from the trip", "O'Brien" all pass. The transfer
   child runs the same guard (path and query; an upload's body is a stream and is not read).
3. **Net 2, the statement** (`assertSafeSql`, called by `Db.prepare` in `db.js`): the SQL text, with string literals and quoted names
   taken out, must have no comment, no second statement, no unclosed quote, no `ATTACH`, `load_extension`, `writable_schema`, no
   `DROP`/`ALTER`/`CREATE`/`VACUUM`, and only the reading PRAGMAs (`table_info`, `database_list`, `foreign_keys`, `foreign_key_check`).
   It throws `UnsafeSqlError` (a 500: a server bug, the caller never sees the rule). `db.exec` and `db.pragma` are NOT guarded (the
   migrations in `schema.js` use comments and several statements). A SQL text that passed is remembered (at most 2000).
4. **The tripwire** (it was a test; the test folder is gone, so this line is not checked any more): read every `.js` file under `src/` and `scripts/` (its own small scanner: templates, nested
   `${}`, regexes) and fails when SQL text holds a `${...}` that is not on its REVIEWED list, or when SQL is joined with `+`. A new
   interpolation therefore needs a person to read it: use a `?` parameter, or add the line with the reason. The helpers that take a name
   (`exifOf`, `AssetFilter.between` / `.linked`) now refuse anything off their lists; `/search/suggestions` uses `Object.hasOwn` (a type
   of `constructor` was reaching `exifOf` as a function).
   Caught (checked by planting unsafe code in `src/`): a `${}` in a statement or in a piece of one (`AND x = ${..}`, `SET y = ${..}`,
   `ORDER BY ${..}`), SQL joined with `+`, `.concat()` or `[ 'SELECT ..', x ].join()`. NOT caught: SQL assembled from non-SQL-looking
   pieces (a bare `${x}` that is only later put in a statement), a reviewed name (such as `clause`) that one day gets a request value, SQL in
   files outside `src/` and `scripts/`. The test reads text only; it cannot follow where a variable came from.
- Limits, said plainly: a pattern filter is not complete (an attacker can write something it does not know), and net 2 cannot see a value
  that was spliced in as a harmless-looking number or word. What protects is rule 1; the nets make a mistake loud instead of silent.
- Tried and removed on request (2026-12-18): a second read-only SQLite connection for SELECTs, and strict id shapes per route. Not needed
  for safety: every value goes through `?`, and `node:sqlite` runs only the first statement of a text.
- No `appsettings.json` key: nothing to add to the Pi's file. No lock-out of an address after repeated refusals (not done).

## appsettings.json (mandatory settings, read at start)

`server/appsettings.json` holds the numbers that stay the same while the server runs and that someone may want to change without
touching the code. It sits next to `.env` and outside `src/`, so an update that replaces `src/` leaves the edited file alone.
Unpacking the whole deploy tarball over an install does replace it: keep your edits.

- **The file and every key in it are required. There is no built-in value behind any of them** (the code only knows the allowed
  range of each, `SCHEMA` in `core/app-settings-check.js`). A missing file, a missing key or section, a value that is not allowed (a
  text for a number, a number out of its range) and a name nobody knows (a misspelling) are all errors, and nothing is replaced by a
  guess. A key starting with `_` is a note (`_about`): JSON has no comments.
- **What the server does with an error.** `src/index.js` checks the file before anything else is loaded. With an error it starts
  `settings-error.js` instead of the server: it listens on the usual port and answers EVERY request with status 503: a page with the
  list of errors for a browser (any address except `/api`; plain HTML, no script, no login, the file's name but not its place on the
  disk), the same list as JSON (`{ message, statusCode: 503, problems: [...] }`) for `/api`, `/api/server/ping` and `/api/health`
  included. No database is opened, no child process or job is started, no photo or login is reachable. The process stays up (a server
  that exits shows nothing), so `systemctl` says "active": look at the page, or `journalctl -u immich-web`, which has the same list.
  A tab that was open before the restart gets 503s and shows its usual errors; a reload shows the list.
- **A script** (`scripts/run-jobs.js`, `import-folder.js` ...) has no page: importing the code that needs a setting throws
  `AppSettingsError` with the list, and the script stops with exit code 1.
- **Read once per server run.** The launcher checks the file and hands the checked settings to every process it starts
  (`APPSETTINGS_SNAPSHOT`, JSON in the environment, `core/app-settings.js`), so all processes of one run use the same values, and a
  file that is edited, or broken, while the server runs changes nothing and cannot break a child that starts later. Edit the file,
  then restart (`sudo systemctl restart immich-web` on the Pi). A script that is started by itself reads the file. `APPSETTINGS_PATH`
  (environment, relative to `src/` like `DB_PATH`) names another file.
- **Not here:** what the admin changes in the web app (System settings, kept in the database: ffmpeg, jobs time, trash days, files uploaded at once ...), and the machine's own settings (`.env`: port, paths, child switches, thread counts, secrets).
  Not in a file either: the numbers of the algorithms (photo enhancing, face detection, fingerprints), formats, SQL and regular
  expressions, and anything that is marked "not a setting" in its comment.

The file as shipped holds the values the code used before they became settings (shown after each name below); a test keeps it
complete and valid.

| Setting (shipped value, allowed range) | What it does |
| --- | --- |
| `session.idleMinutes` (30, 2 to 10080) | A login made without "Remember me" ends after this long without activity (`touchSession`, `POST /auth/keep-alive`). At least 2: the web page reports activity at most once a minute. A session that already exists keeps its end time until its page next reports, then it counts the new length from that moment. |
| `session.rememberDays` (400, 1 to 400) | How long the browser keeps the cookies of a "Remember me" login (400 days is a browser's longest). The session itself never ends on the server; the Android app sends no cookie and is not affected. |
| `session.elevatedMinutes` (15, 1 to 1440) | The locked folder stays open this long after the PIN or password was entered (`isElevated`). |
| `rateLimit.loginAttemptsPerIp` (15, 1 to 1000), `rateLimit.loginWindowMinutes` (15, 1 to 1440) | Sign-in attempts one address may make inside the window; more are refused with 429 until the oldest has left it. See "Limits on guessing". |
| `rateLimit.secretAttemptsPerUser` (5, 1 to 1000), `rateLimit.secretWindowMinutes` (15, 1 to 1440) | Wrong password / PIN checks one signed-in user may make inside the window (change password, unlock the locked folder, change or remove the PIN). |
| `rateLimit.userRequestsPerMinute` (3000, 60 to 600,000) | API requests per minute of one signed-in user, counted in the app child (not uploads or downloads). A web page full of thumbnails makes about a hundred. |
| `rateLimit.anonymousPerMinute` (60), `errorReportPerMinute` (20), `heavyPerMinute` (60), `uploadFilesPerMinute` (200), `uploadPiecesPerMinute` (2000), `downloadPerMinute` (300), `adminPerMinute` (120) | Requests per minute per kind of request (1 to 600,000; anonymous 10 to 600,000): see "Limits on guessing", "Per kind of request". The first two count the address, the rest the signed-in user. |
| `errorLog.maxEntries` (5000, 100 to 1,000,000) | The error log keeps the newest this many rows. |
| `errorLog.repeatWindowSeconds` (10, 0 to 3600) | The same failure repeating inside this time is written once. |
| `api.jsonBodyLimit` ("1mb", "100kb" to "50mb") | The biggest JSON body of a request (`BODY_LIMIT`). More than 1mb costs memory on a small server. |
| `children.startTimeoutSeconds` (10, 1 to 600) | A child process that has not said "ready" by then is stopped (`children/service.js`). Raise it on a very slow disk. |
| `children.idleSeconds` (120, 0 to 86400) | The app child and the transfer child stop after this many seconds without a request, which gives their memory back; the next request starts them again. 0 = they stay. One value for both. |
| `importFiles.settleSeconds` (10, 0 to 3600) | A file in the import folder that changed less than this long ago waits for the next import (it may still be copying). |
| `places.keepInMemorySeconds` (30, 5 to 3600) | The place-name file stays in memory this long after its last use. |
| `upload.chunkSizeMiB` (10, 1 to 100) | A file bigger than this is uploaded in pieces of this size (`POST /assets/chunked`, `chunkSize` of `GET /server/config`); a smaller one goes in one request. A resumable upload keeps the piece size it started with. Clients (web, Android) read it from `/server/config`. |
| `upload.transferRestartAfter` (10, 0 to 1000) | The transfer child (uploads and downloads) is replaced after this many finished FILES, so a long backup gives its memory back; the pieces of a big file do not count, and nothing in flight is cut off. 0 = never. See "Transfer child". |
| `upload.abandonedAfterMinutes` (60, 1 to 10080) | The daily "Clean up abandoned uploads" job deletes an unfinished upload folder in `tmp/` that received nothing for this long. An upload that is receiving data is kept. |
| `download.maxMiBPerSecond` (5, 0 to 1000) | Together, all zips being sent go out no faster than this, so one big download cannot fill a small server's network. 0 = no limit. |
| `download.chunkMiB` (1024, 16 to 102400) | A request for a RANGE of a zip (a download manager, a resumed download) is answered with at most this much; the client asks again for the next chunk. |
| `download.maxStreams` (16, 1 to 64) | Zip streams sent at the same time (they share `maxMiBPerSecond`); a download manager opens many connections for one zip, the rest wait their turn. |
| `download.linkValidHours` (10, 1 to 720) | How long the link of a zip works. It ends sooner, as soon as the whole zip has been delivered once. The zip is made while it is sent and never stored, so nothing is left to delete. See `routes/downloads.js`. |
| `memories.assetsPerYear` (50, 1 to 200), `memories.yearsBack` (15, 1 to 60) | "On this day": photos per earlier year, and how many years back. |

**Adding a setting:** add its allowed range to `SCHEMA` in `core/app-settings-check.js`, the value to `appsettings.json`, and a row
to the table above; use `appSettings.<section>.<key>` where the number was. Because every key is required, a
server that is updated to code with a new setting shows the error page until that key is in its own `appsettings.json`: add the
key to the file on every machine in the same deploy.

## Tuning (environment variables, see `.env.example`)

The machine's own settings. The fixed behaviour numbers (login lengths, error log size, limits) are in `appsettings.json`, above.

`MEDIA_JOBS`, `FACE_THREADS`, `FACE_MODELS_URL`, `TRANSFER_CHILD`, `APP_CHILD`, `JOBS_CHILD`, `SQLITE_CACHE_KB`, `STATUS_TOKEN`, `PORT`, `DB_PATH`, `WEB_BUILD_DIR`.
