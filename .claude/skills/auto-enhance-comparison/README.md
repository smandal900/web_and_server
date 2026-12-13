# Compare our Auto enhance with Google Photos "AI enhance"

Run this whenever you change `server/src/media/enhance.js` and want to know how close it is to Google Photos' **Edit > Auto > AI enhance**. It drives the real apps on your phone, takes before/after screenshots for about 200 photos, and measures the difference.

**Nothing is saved.** Every edit in both apps is discarded. Google Photos backup must stay off.

## Before you start

- Phone (written for a moto g54 5G, 1080x2400) connected with `adb` (USB, or wireless debugging) and **plugged in to the charger**. A full run takes about 3 hours.
- Screen on and unlocked. Do not touch the phone while it runs.
- Google Photos installed, Photos backup **off**.
- Your Immich app installed (`app.immich.mobile.native`) and logged in to mypi, with the photos uploaded. Photos that are not on mypi are skipped in step 3.
- Git Bash on the PC (the scripts are bash), and Node with the server's dependencies installed (`server/node_modules`, for `sharp`).
- Check the connection: `adb devices` must list the phone.

## Run it

From this folder (`.claude/skills/auto-enhance-comparison/` in the repo), in Git Bash:

```bash
./run-all.sh            # steps 1 to 4 in order
```

or one step at a time:

| Step | Command | What it does | Time for 200 photos |
|---|---|---|---|
| 1 | `./01-make-list.sh` | Reads the phone's camera photos (newest first) and picks 200 distinct ones. Changes nothing on the phone. | seconds |
| 2 | `./02-google.sh` | Google Photos: open each photo, tap Edit, screenshot, tap AI enhance, screenshot, Discard, next. | about 1 hour |
| 3 | `./03-app.sh` | Your app: search each photo by file name, Edit > Auto enhance, screenshot, Discard. | about 1.5 to 2 hours |
| 4 | `node 04-analyze.mjs` | Compares everything and writes `out/report.csv`. | a minute |

Resume after a stop: `./02-google.sh 241` (the Google Photos viewer must already be open on item 241) or `./03-app.sh 241`. A stop message prints the exact command.

All settings (photo count, the "similar" gap, battery limit, package names, screen coordinates) are in `config.sh`. Change them there:

```bash
COUNT=50 ./run-all.sh        # a quicker run on 50 photos
GAP_SECONDS=120 ./01-make-list.sh
```

## What it skips

- **Similar photos.** A photo taken within `GAP_SECONDS` (default 60) of the last photo kept is skipped: bursts, HDR and portrait pairs, retakes.
- **Videos.**
- **Documents.** Google Photos refuses them with *"Can't edit some photos of documents. Try editing a different photo."* The script taps OK and logs the photo as `document`. There is nothing to compare.

## Output (`out/`, not committed)

- `list.txt`: the items walked, `index I|S|V name` (I photo, S skipped as similar, V video).
- `google/<index>_a.png` before, `<index>_b.png` after, and `log.txt`. Log words: `discarded` (enhanced), `document`, `nochange`.
- `app/` the same for your app. Log words: `discarded`, `not-on-server`, `nochange`.
- `report.csv` and the printed summary from step 4.

## Reading the result

Step 4 prints the average change each enhancer makes to the original, in these measures (brightness 0 to 255):

- **median**: overall brightness.
- **p05** and **p95**: the darkest and brightest 5%. A negative p95 change means bright areas were pulled down.
- **saturation**: colour strength (0 to 1).
- **local contrast**: how much detail stands out from its surroundings.

Two lines matter: *Google (same photos)* and *Our Auto enhance*. The closer the second is to the first, the closer our result is. `same_photo_corr` in the CSV checks that both apps showed the same photo (below 0.8 means a mismatch, and the row is ignored).

Then look at a few pairs by eye: the numbers do not show colour casts or odd faces.

## Findings so far (2026-12-12)

- On one dark photo (`IMG_20230701_134654.jpg`): original median 60, Google AI enhance 70 with bright areas pulled down (p95 243 to 218), ours 70 at 50% and 81 at 100% with bright areas unchanged (about 245).
- On a colourful photo, ours at 100% made a yellow dress neon, while Google kept the colours natural.
- A first look at 12 Google pairs shows that on average Google lowers brightest areas and slightly lowers saturation, and its local contrast does not go up. This is early and from few photos. Do not design around it until the full run is analysed.
- Google's AI enhance is a trained network. An exact match is not possible with fixed rules. The aim is "close".

## Status of the scripts

| Script | State |
|---|---|
| `01-make-list.sh` | Run and checked: gives the same list as the job that is running. |
| `02-google.sh` | Same steps as the ad-hoc script that produced the Google screenshots. The copy in this folder has not been run end to end yet. |
| `03-app.sh` | **Written from the steps done by hand, not run yet.** Expect to adjust `config.sh` coordinates or waits on its first run. |
| `04-analyze.mjs` | Run on 12 Google pairs only. The "our app" part is untested until step 3 has produced screenshots. |

## Troubleshooting

- **The run seems stuck on the same photo** (identical screenshots): a pop-up is probably covering the screen. Look at the phone. The documents pop-up is handled. Anything else needs a new check in the script.
- **`adb` not found**: put it on PATH or run `ADB=/path/to/adb.exe ./run-all.sh`.
- **Taps land in the wrong place** (different phone or screen size): measure the points again and edit the coordinates in `config.sh`. `adb exec-out uiautomator dump /dev/tty` lists on-screen text and positions.
- **Stopped at 12% battery**: charge, then resume with the printed command.
- **`/sdcard` paths turn into `C:/Program Files/Git/...`**: `config.sh` sets `MSYS_NO_PATHCONV=1`. Keep it.
- **A loop ends after the first item**: `adb` read the script's input. Every `adb` call must go through `a` (in `config.sh`), which adds `</dev/null`.

## What was done with the numbers (2026-12-12)

`enhance.js` was rewritten from 149 clean Google pairs (a Google-matched tone curve that rolls highlights down, warm colour gains, a measured saturation table, gentle sharpening) and deployed to mypi. Offline, on those pairs, the average pixel difference from Google fell from 20.8 (old) to 15.0 (new; the untouched photo is 18.0), and the new one was closer on 121 of 149. Tested in the web editor; the phone test and a re-run of this comparison on the Immich app (`03-app.sh`, never run) are still to do.
