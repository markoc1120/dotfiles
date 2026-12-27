#!/bin/bash
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"
for bin in omp jq rtk; do
    command -v "$bin" >/dev/null || { echo "Required: $bin" >&2; exit 1; }
done

installed=$(omp plugin list --json | jq -r '
    .npm[].name, (.marketplace[] | select(any(.entries[]; .scope == "user")) | .id)
')
while read -r plugin source; do
    if grep -Fxq -- "$plugin" <<< "$installed"; then continue; fi
    case $plugin in
        *@*)
            marketplace=${plugin##*@}
            marketplaces=$(NO_COLOR=1 omp plugin marketplace list)
            if ! awk -v name="$marketplace" -v source="$source" \
                '$1 == name && $2 == source { found = 1 } END { exit !found }' <<< "$marketplaces"; then
                omp plugin marketplace add "$source" </dev/null
            fi
            omp plugin install --scope user "$plugin" </dev/null
            ;;
        *)
            command -v npx >/dev/null || { echo "Required to install $plugin: npx" >&2; exit 1; }
            npx --yes "$source" -- --only omp </dev/null
            ;;
    esac
done <<'PLUGINS'
caveman github:JuliusBrussee/caveman#v5.1.0
ponytail@ponytail DietrichGebert/ponytail
PLUGINS

script=$(realpath -e -- "${BASH_SOURCE[0]}")
config=${script%/*}
checkout=${config%/*}
source "$checkout/link.sh"
agent_dir=$(omp config path)
force_link "$config/RULES.md" "$agent_dir/RULES.md" "$checkout"
rtk init -g --agent omp </dev/null >/dev/null

# omp needs full palettes; fetch the upstream definitions once, only for missing variants.
themes=$agent_dir/themes
work=
while read -r base color; do
    name=$base-contrast
    [[ ! -f $themes/$name.json ]] || continue
    if [[ -z $work ]]; then
        mkdir -p -- "$themes"
        work=$(mktemp -d -- "$themes/.contrast.XXXXXXXX")
        trap 'rm -rf -- "$work"' EXIT
        curl -fsSL --proto '=https' --output "$work/defaults.json" \
            'https://raw.githubusercontent.com/can1357/oh-my-pi/72e2ad2d61ca198791e7159b9815c37d46a2edac/packages/tui/src/theme/data/defaults.json'
    fi
    jq -e --arg base "$base" --arg name "$name" --arg color "$color" \
        '.[$base] | select(.colors.userMessageBg != null) | .name = $name | .colors.userMessageBg = $color' \
        "$work/defaults.json" > "$work/$name.json"
    ln -T -- "$work/$name.json" "$themes/$name.json"
done <<'THEMES'
dark-tokyo-night #26365a
light-tokyo-night #bbcbff
THEMES

# Refresh managed servers while preserving unrelated servers and local enable/disable choices.
(
    mcp=$(realpath -- "$agent_dir/mcp.json")
    current=/dev/null legacy=/dev/null
    [[ ! -e $mcp ]] || current=$mcp
    [[ ! -e $agent_dir/.mcp.json ]] || legacy=$agent_dir/.mcp.json
    merged=$(jq -n --slurpfile local "$current" --slurpfile legacy "$legacy" --slurpfile managed "$config/mcp.json" '
        ($local[0] // {}) as $config
        | (($legacy[0].mcpServers // {}) + ($config.mcpServers // {})) as $existing
        | ($managed[0].mcpServers | with_entries(
            .key as $name
            | if $existing[$name] | has("enabled")? then .value.enabled = $existing[$name].enabled else . end
        )) as $servers
        | $config
        | .mcpServers = ((.mcpServers // {}) + $servers)
        | select(. != $config)
    ')
    if [[ -n $merged ]]; then
        temp=$(mktemp -- "${mcp%/*}/.mcp.XXXXXXXX")
        trap 'rm -f -- "$temp"' EXIT
        printf '%s\n' "$merged" > "$temp"
        mv -T -- "$temp" "$mcp"
    fi
)

# Merge tracked record entries without replacing unrelated profile entries.
changes=$(omp config list --scope global --json | jq -r --slurpfile preferences "$config/preferences.json" '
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
