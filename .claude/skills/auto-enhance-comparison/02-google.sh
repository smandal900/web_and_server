#!/bin/bash
# Step 2: in Google Photos, apply "AI enhance" to each photo in list.txt and screenshot
# it before and after. Every edit is DISCARDED: nothing is saved or backed up.
#
# usage: 02-google.sh [START_INDEX]
#   START_INDEX > 0 resumes: the Google Photos viewer must already be open on that item.
# Output: $OUT/google/<index>_a.png (before), <index>_b.png (after), log.txt
source "$(dirname "$0")/config.sh"
START="${1:-0}"
G="$OUT/google"; LOG="$G/log.txt"; mkdir -p "$G"
[ -f "$OUT/list.txt" ] || { echo "Run 01-make-list.sh first"; exit 1; }

if [ "$START" -eq 0 ]; then
  : > "$LOG"
  a shell am force-stop "$GOOGLE_PKG"
  a shell monkey -p "$GOOGLE_PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 6
  tap $G_FIRST_THUMB; sleep 3
fi

while read -r idx typ name <&3; do
  [ $((10#$idx)) -lt "$START" ] && continue
  lvl=$(battery)
  if [ "${lvl:-100}" -le "$BATTERY_MIN" ]; then echo "STOP battery ${lvl}% at $idx (resume with: 02-google.sh $((10#$idx)))" | tee -a "$LOG"; break; fi
  t0=$(date +%s)
  if [ "$typ" = "I" ]; then
    tap $G_EDIT; sleep 4
    a exec-out screencap -p > "$G/${idx}_a.png"
    tap $G_AI_ENHANCE; sleep 5
    if screen_text | grep -q "photos of documents"; then
      # Google refuses documents: dismiss the pop-up, leave the editor, drop the photo
      tap $G_DOC_OK; sleep 1; tap $G_CLOSE; sleep 1.5
      r=document; rm -f "$G/${idx}_a.png"
    else
      a exec-out screencap -p > "$G/${idx}_b.png"
      tap $G_CLOSE; sleep 1.5
      if screen_text | grep -q "Discard changes"; then tap $G_DISCARD; sleep 1.5; r=discarded; else r=nochange; fi
    fi
    echo "$idx $name $r $(( $(date +%s) - t0 ))s battery=$lvl" >> "$LOG"
  else
    echo "$idx $name skipped-$typ" >> "$LOG"
  fi
  if [ "$typ" = "I" ]; then w=2.5; else w=1.2; fi
  swipe_next; sleep $w
done 3< "$OUT/list.txt"

a shell am force-stop "$GOOGLE_PKG"; a shell input keyevent 3
echo "GOOGLE-DONE" >> "$LOG"
echo "Done. discarded=$(grep -c ' discarded ' "$LOG") document=$(grep -c ' document ' "$LOG") nochange=$(grep -c ' nochange ' "$LOG")"
