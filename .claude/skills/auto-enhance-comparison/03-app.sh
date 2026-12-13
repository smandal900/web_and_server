#!/bin/bash
# Step 3: in OUR app, search each photo by file name, open Edit > Auto > "Auto enhance"
# (100%) and screenshot it before and after. Every edit is DISCARDED, never saved.
# Only photos that were enhanced in step 2 are visited. A photo that is not on the
# server cannot be found by the app's search and is logged as "not-on-server".
#
# usage: [STRIDE=5] [LIMIT=12] 03-app.sh [START_INDEX]
# Output: $OUT/app/<index>_a.png (before), <index>_b.png (after), log.txt
source "$(dirname "$0")/config.sh"
START="${1:-0}"
P="$OUT/app"; LOG="$P/log.txt"; mkdir -p "$P"
[ -f "$OUT/google/log.txt" ] || { echo "Run 02-google.sh first"; exit 1; }
[ "$START" -eq 0 ] && : > "$LOG"

a shell am force-stop "$GOOGLE_PKG"
a shell monkey -p "$APP_PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 7

# only the photos Google actually enhanced
grep ' discarded ' "$OUT/google/log.txt" | while read -r idx name rest; do echo "$idx $name"; done > "$P/todo.txt"
# STRIDE=5 takes every 5th photo, LIMIT=12 stops after 12 (a quick sample spread over the whole set)
[ -n "$STRIDE" ] && awk -v n="$STRIDE" 'NR%n==1' "$P/todo.txt" > "$P/todo.tmp" && mv "$P/todo.tmp" "$P/todo.txt"
[ -n "$LIMIT" ] && head -n "$LIMIT" "$P/todo.txt" > "$P/todo.tmp" && mv "$P/todo.tmp" "$P/todo.txt"
echo "$(wc -l < "$P/todo.txt") photos to do in the app"

while read -r idx name <&3; do
  [ $((10#$idx)) -lt "$START" ] && continue
  lvl=$(battery)
  if [ "${lvl:-100}" -le "$BATTERY_MIN" ]; then echo "STOP battery ${lvl}% at $idx (resume with: 03-app.sh $((10#$idx)))" | tee -a "$LOG"; break; fi
  t0=$(date +%s)
  base="${name%.*}"
  tap $APP_SEARCH_TAB; sleep 1.5
  tap $APP_SEARCH_CLEAR; sleep 0.8
  tap $APP_SEARCH_FIELD; sleep 0.8
  a shell input text "$base"; a shell input keyevent 66; sleep 4
  tap $APP_FIRST_RESULT; sleep 3.5
  if ! screen_text | grep -q 'text="Edit"'; then
    echo "$idx $name not-on-server $(( $(date +%s) - t0 ))s" >> "$LOG"
    continue
  fi
  tap $APP_EDIT; sleep 3
  a exec-out screencap -p > "$P/${idx}_a.png"
  tap $APP_ENHANCE_CHIP; sleep 6
  a exec-out screencap -p > "$P/${idx}_b.png"
  tap $APP_CLOSE; sleep 1.5
  if screen_text | grep -q "Discard changes"; then tap $G_DISCARD; sleep 1.5; r=discarded; else r=nochange; fi
  a shell input keyevent 4; sleep 1      # back to the search page
  echo "$idx $name $r $(( $(date +%s) - t0 ))s battery=$lvl" >> "$LOG"
done 3< "$P/todo.txt"

a shell am force-stop "$APP_PKG"; a shell input keyevent 3
echo "APP-DONE" >> "$LOG"
echo "Done. discarded=$(grep -c ' discarded ' "$LOG") not-on-server=$(grep -c ' not-on-server ' "$LOG") nochange=$(grep -c ' nochange ' "$LOG")"
