---
name: auto-enhance-comparison
description: Run the Google Photos "AI enhance" vs our Auto enhance comparison on the phone, then report how close our result is. Type /auto-enhance-comparison to start it. It drives the phone for hours, so it only runs when the user asks for it.
disable-model-invocation: true
argument-hint: "[photo count, default 200] [resume]"
---

# Auto enhance comparison

All the scripts live in this skill's folder, `.claude/skills/auto-enhance-comparison/` (the folder this file is in). Read its `README.md` first: it has the steps, settings, output files and troubleshooting. The scripts open real photos on the user's phone in Google Photos and in the user's Immich app, apply enhance in both, screenshot before and after, discard every edit, and measure the difference.

Arguments: `$ARGUMENTS` (a number sets the photo count, for example `20` for a quick test; the word `resume` continues an earlier run).

## Rules

- Everything is done on the phone. Never press Save or "Save as copy" in either app, never turn Google Photos backup on, never tap "Back up now". Every edit must end in Discard.
- Do not change `server/src/media/enhance.js` or any other code as part of this. Changing the algorithm is a separate step: show a plan and wait for the user's approval (their CLAUDE.md requires it). (It was last changed on 2026-12-12 from this tool's data; see the end of the README.)
- Do not put passwords or the Pi's address into scripts or messages. The comparison does not need the Pi.
- Tell the user plainly what was and was not tested. Never describe results you did not measure.

## Steps

1. **Check the phone.** Run `adb devices` (if `adb` is not on PATH use `C:/Users/sudip/AppData/Local/Android/Sdk/platform-tools/adb.exe`). It must list one device. If not, say so and stop. Read the battery: `adb shell dumpsys battery` (`level`, and `AC powered` or `USB powered`). A full run needs about 3 hours: if it is not charging and the level is under 60%, tell the user to plug it in before you continue. Check the screen is on and unlocked with a screenshot (`adb exec-out screencap -p`) and look at it.
2. **Check nothing else is driving the phone.** Look for a background task of your own that is already running the capture scripts. Do not start a second one.
3. **Set the count.** If the user gave a number, run with `COUNT=<n>`; otherwise 200. A fresh run clears `.claude/skills/auto-enhance-comparison/out/google` and `out/app` logs. If there is an earlier `out/` and the user did not say `resume`, ask whether to start over or resume before deleting anything.
4. **Run the steps from `.claude/skills/auto-enhance-comparison/` in Git Bash**, each with `run_in_background: true`, and do not poll or sleep while waiting (you are notified when it ends):
   - `./01-make-list.sh`: read the printed counts and tell the user.
   - `./02-google.sh` (Google Photos, about 1 hour for 200).
   - `./03-app.sh` (your app, about 1.5 to 2 hours). Warn the user that this step is the least tested one.
   - `node 04-analyze.mjs`
   If a step ends early (battery, error), read its `log.txt`, say what happened and resume with the command it printed.
5. **Check the first photos of each step before letting it run for an hour.** After the first 3 or 4 photos, look at the screenshots and the log: the "before" and "after" images must differ, show different photos each time, and the log must not repeat the same state. If every pair is identical, a pop-up is covering the screen: take a screenshot of the phone, dismiss it, fix the script, and say what you changed. (The Google Photos "Can't edit some photos of documents" pop-up is already handled.)
6. **Report** when step 4 finishes. Give:
   - how many photos were compared and how many were skipped (similar, videos, documents, not on the server),
   - the average change Google makes and the average change ours makes, in brightness, dark end, bright end, saturation and local contrast, and where they differ most,
   - two or three example photos to look at by eye (index, file name, and the paths of the before and after screenshots).
   State the limits: screenshots, one phone, similar-photo rule.
7. **Offer, do not do** the next step: a plan to change `enhance.js` toward Google's result. Wait for approval.
8. **Leave the phone clean**: the apps closed, the phone on its home screen, no temporary files left on it (`/sdcard/Download/ee_*.jpg` or similar), and no edit saved. Check with a screenshot.

## If a script is broken

Fix it in `.claude/skills/auto-enhance-comparison/` (not a scratch copy), keep every `adb` call going through `a` in `config.sh`, and update the "Status of the scripts" table in the README so it says what was actually run.
