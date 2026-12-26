#!/bin/bash
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"
for bin in omp jq; do
    command -v "$bin" >/dev/null || { echo "Required: $bin" >&2; exit 1; }
done

script=$(realpath -e -- "${BASH_SOURCE[0]}")
# Merge tracked record entries without replacing unrelated profile entries.
changes=$(omp config list --scope global --json | jq -r --slurpfile preferences "${script%/*}/preferences.json" '
    map_values(.value) as $current
    | $preferences[0] | to_entries[]
    | .key as $key
    | if (.value | type) == "object" then .value = (($current[$key] // {}) * .value) else . end
    | select(.value != $current[$key])
    | .key + "\t" + (.value | tojson)
')
[[ -n $changes ]] || exit 0
while IFS=$'\t' read -r key value; do
    omp config set "$key" "$value"
done <<< "$changes"
