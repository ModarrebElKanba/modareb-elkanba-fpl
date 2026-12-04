#!/usr/bin/env bash
# Once-per-GW top-10k refresh. Safe to run often (e.g. every 30 min): does nothing
# until the current GW's deadline is 30+ min old and the stored sample is older.
# Usage: scripts/refresh_top10k.sh [--push]
set -u
cd "$(dirname "$0")/.." || exit 1
mkdir -p "$HOME/workspace/modareb-elkanaba/public-fpl-app-logs"
exec python3 scripts/refresh_top10k.py "$@" >> "$HOME/workspace/modareb-elkanaba/public-fpl-app-logs/refresh_top10k.log" 2>&1
