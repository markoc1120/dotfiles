#!/usr/bin/env bash
set -euo pipefail

# Use the agents' own usage sources, not a browser's saved sessions.
export USAGEBAR_DISABLE_BROWSER_COOKIES=1
binary=${BASH_SOURCE[0]%/*}/usagebar-linux
[[ -x $binary ]] || binary=$(command -v usagebar)
exec "$binary" "$@"
