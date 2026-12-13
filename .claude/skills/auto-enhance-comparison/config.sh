#!/bin/bash
# Settings for the "Google Photos AI enhance vs our Auto enhance" comparison.
# Every script sources this file. Change things here, not in the scripts.

export MSYS_NO_PATHCONV=1   # Git Bash must not rewrite /sdcard/... paths

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="${OUT:-$HERE/out}"     # screenshots, list and report go here (git-ignored)

# adb: use the one on PATH, else the Android Studio SDK one
if command -v adb >/dev/null 2>&1; then ADB_BIN="$(command -v adb)"
else ADB_BIN="$(cygpath -u "$LOCALAPPDATA")/Android/Sdk/platform-tools/adb.exe"; fi
ADB="${ADB:-$ADB_BIN}"
a() { "$ADB" "$@" </dev/null; }   # </dev/null: adb must not eat the script's stdin

GOOGLE_PKG="com.google.android.apps.photos"
APP_PKG="app.immich.mobile.native"

# Which photos
COUNT="${COUNT:-200}"                 # photos to compare
GAP_SECONDS="${GAP_SECONDS:-60}"      # a photo taken within this many seconds of the last kept one counts as "similar" and is skipped
CAMERA_PREFIX="${CAMERA_PREFIX:-DCIM/Camera}"   # the folder Google Photos' Photos tab shows
BATTERY_MIN="${BATTERY_MIN:-12}"      # stop when the battery falls to this %

# Screen coordinates, measured on a moto g54 5G (1080x2400). Other phones: re-measure.
G_FIRST_THUMB="130 1220"     # first photo in Google Photos' Photos tab (grid with the memories row on top)
G_EDIT="405 2335"            # Edit button in the Google Photos viewer
G_AI_ENHANCE="880 2050"      # "AI enhance" tile in the Google Photos editor (Auto tab)
G_CLOSE="90 207"             # X in the Google Photos editor
G_DISCARD="737 1373"         # "Discard" in the discard dialog (same place in both apps)
G_DOC_OK="807 1337"          # OK on "Can't edit some photos of documents"
APP_SEARCH_TAB="320 2290"    # Search tab in our app
APP_SEARCH_CLEAR="870 207"   # X in the search box
APP_SEARCH_FIELD="400 207"   # search box
APP_FIRST_RESULT="155 560"   # first search result
APP_EDIT="917 2290"          # Edit button in our viewer
APP_ENHANCE_CHIP="215 2200"  # "Auto enhance" chip in our editor (applies at 100%)
APP_CLOSE="70 177"           # X in our editor

tap() { a shell input tap "$@"; }
swipe_next() { a shell input swipe 900 1200 150 1200 250; }   # next (older) photo in a viewer
screen_text() { a exec-out uiautomator dump /dev/tty 2>/dev/null; }  # what is on screen, as text
battery() { a shell dumpsys battery | sed -nE 's/^ *level: ([0-9]+).*/\1/p'; }
