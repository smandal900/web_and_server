#!/bin/bash
# Runs the whole comparison in order. Keep the phone plugged in, screen on, and do not touch it.
# usage: ./run-all.sh      (each step can also be run alone, see README.md)
set -e
cd "$(dirname "$0")"
./01-make-list.sh
./02-google.sh
./03-app.sh
node "$(cygpath -m "$PWD")/04-analyze.mjs"
