#!/bin/bash
# Step 1: read the phone's camera photos (newest first, same order as the Google Photos
# Photos tab) and choose COUNT distinct ones. Nothing on the phone is changed.
source "$(dirname "$0")/config.sh"
mkdir -p "$OUT"
echo "Reading the phone's media list..."
a shell "content query --uri content://media/external/file --projection _display_name:media_type:datetaken:relative_path --where \"media_type IN (1,3)\" --sort \"datetaken DESC\"" > "$OUT/mediastore.txt"
node "$(cygpath -m "$HERE")/make-list.mjs" "$(cygpath -m "$OUT")" "$COUNT" "$GAP_SECONDS" "$CAMERA_PREFIX"
