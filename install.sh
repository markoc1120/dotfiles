#!/bin/bash
set -euo pipefail

case ${1:-} in
    -h|--help) echo 'Usage: ./install.sh  # link dotfiles and configure existing Herdr App and omp profiles'; exit 0 ;;
esac
[[ $# == 0 && $OSTYPE == linux* && $EUID != 0 && ${HOME:-} == /* ]] || {
    echo 'Run ./install.sh as a regular Linux user.' >&2
    exit 1
}

DOTFILES=$(realpath -e -- "${BASH_SOURCE[0]}")
DOTFILES=${DOTFILES%/*}
source "$DOTFILES/link.sh"
XDG_CONFIG_HOME=${XDG_CONFIG_HOME:-$HOME/.config}
XDG_DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}
[[ $XDG_CONFIG_HOME == /* && $XDG_DATA_HOME == /* ]] || {
    echo 'XDG_CONFIG_HOME and XDG_DATA_HOME must be absolute paths.' >&2
    exit 1
}

# Check sources before making any changes.
sources=()
targets=()
plan_link() {
    local source=$1 target=$2
    [[ -e $source ]] || { printf 'Missing: %s\n' "$source" >&2; exit 1; }
    sources+=("$source")
    targets+=("$target")
}

###########
# Desktop #
###########

for app in nvim ghostty sway swaylock waybar rofi mako; do
    plan_link "$DOTFILES/$app" "$XDG_CONFIG_HOME/$app"
done

#######
# zsh #
#######

plan_link "$DOTFILES/zsh/.zshenv" "$HOME/.zshenv"
for file in .zshrc aliases external scripts.sh; do
    plan_link "$DOTFILES/zsh/$file" "$XDG_CONFIG_HOME/zsh/$file"
done

###################
# Git, Herdr Nvim #
###################

plan_link "$DOTFILES/git/config" "$XDG_CONFIG_HOME/git/config"
plan_link "$DOTFILES/herdr-app/herdr-nvim.toml" "$XDG_CONFIG_HOME/herdr-nvim/config.toml"
plan_link "$DOTFILES/herdr-curator" "$XDG_CONFIG_HOME/herdr-curator"

#########
# Fonts #
#########

shopt -s nullglob
for font in "$DOTFILES"/fonts/*; do
    plan_link "$font" "$XDG_DATA_HOME/fonts/${font##*/}"
done

#############
# Herdr App #
#############

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
curator=524b680265
export HERDR_APP_HOME=${HERDR_APP_HOME:-$XDG_CONFIG_HOME/herdr-app}
config=$DOTFILES/herdr-app
mods=$HERDR_APP_HOME/mods
layouts=$HERDR_APP_HOME/layouts
for bin in herdr-app omp jq rtk python3 git; do
    command -v "$bin" >/dev/null || { echo "Required: $bin" >&2; exit 1; }
done
[[ -f $layouts/main.json ]] || { echo 'Open Herdr App once to initialize its profile.' >&2; exit 1; }
command -v herdr-curator >/dev/null || command -v cargo >/dev/null || { echo 'Required: cargo, to install herdr-curator' >&2; exit 1; }

for i in "${!targets[@]}"; do
    force_link "${sources[i]}" "${targets[i]}" "$DOTFILES"
done

# Curator installs the mods that herdr-curator/plugins.toml lists. It shows them and asks first.
command -v herdr-curator >/dev/null ||
    cargo install --locked --git https://github.com/markoc1120/herdr-curator --rev "$curator"
herdr-curator sync
force_link "$mods/herdr-compass/herdr-compass" "$HOME/.local/bin/herdr-compass" "$DOTFILES"

# usagebar's own installer builds it with Go and adds mods we do not use, so take only its program.
usagebar=$mods/agent-usage/usagebar-linux
if [[ ! -x $usagebar && -d ${usagebar%/*} && $(uname -sm) == 'Linux x86_64' ]] && ! command -v usagebar >/dev/null; then
    curl -fsSL -o "$usagebar.new" https://github.com/senna-lang/herdr-agent-usage/releases/download/v0.5.33/usagebar-linux-amd64
    echo "42ee7e9377c69b3d7955e6170047f8fa1f5a96ee04bed1944bf63425a90a6554  $usagebar.new" | sha256sum --check --quiet
    chmod +x "$usagebar.new"
    mv "$usagebar.new" "$usagebar"
fi

missing=()
for mod in workflow-tabs confirm-close-pane usage-window git-diff herdr-compass git-panel agent-usage mark-agents-unread copy-mode herdr-nvim; do
    [[ -f $mods/$mod/main.js ]] || missing+=("$mod")
done
[[ -x $usagebar ]] || command -v usagebar >/dev/null || missing+=(usagebar)
if ((${#missing[@]})); then
    printf 'Herdr prerequisites missing: %s\n' "${missing[*]}" >&2
    exit 1
fi

work=$(mktemp -d "$HERDR_APP_HOME/.setup.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
shared=$HERDR_APP_HOME/shared.json
keys=$HERDR_APP_HOME/keys.json
online=
active=main
if status=$(herdr-app status 2>/dev/null); then
    online=1
    active=$(jq -er .layout <<< "$status")
elif [[ -f $shared ]]; then
    active=$(jq -er '.layout // "main"' "$shared")
fi
layout=$active
base=$layouts/$active.json
spaces=sheet-side
[[ ! -f $mods/spaces-sidebar/main.js ]] || spaces=spaces-sidebar
if [[ $active == main || ! -f $base ]] ||
   ! jq -e 'any(.. | objects; .id? == "tabs" and (.content.mod | IN("sheet-tabs", "workflow-tabs")))' "$base" >/dev/null; then
    layout=workflow
    base=$layouts/workflow.json
    [[ -f $base ]] || base=$layouts/main.json
fi
jq -e --arg spaces "$spaces" -f "$config/workflow-layout.jq" "$base" > "$work/layout.json"

# Keep unrelated keys and let the workflow own only the bindings it declares.
jq -en --arg scope "layout:$layout" \
    --slurpfile current "$([[ -f $keys ]] && echo "$keys" || echo /dev/null)" \
    --slurpfile managed "$config/workflow-keys.json" '
    ($current[0] // {}) as $user | $managed[0] as $ours
    | [($ours.layout + $ours.global | keys[]) as $key | select($user.terminal[$key] != null) | $key] as $conflicts
    | if $conflicts != [] then error("Herdr terminal bindings take precedence: \($conflicts | join(", "))") else . end
    | $user
    | .global = ((.global // {}) + $ours.global)
    | .[$scope] = ((.[$scope] // {}) + $ours.layout)
' > "$work/keys.json"
jq -en --arg binary "$mods/agent-usage/usagebar" --arg dir "$XDG_CONFIG_HOME/agent-usage" \
    --slurpfile local "$([[ -f $mods/agent-usage/local.json ]] && echo "$mods/agent-usage/local.json" || echo /dev/null)" '
    {configDir: $dir} + ($local[0] // {}) + {binary: $binary}
' > "$work/usage.json"
if [[ -z $online && $layout != "$active" ]]; then
    jq -en --arg layout "$layout" --slurpfile saved "$([[ -f $shared ]] && echo "$shared" || echo /dev/null)" \
        '($saved[0] // {}) + {layout: $layout}' > "$work/shared.json"
fi

write_config() {
    local source=$1 dest=$2
    if [[ -f $dest ]] && cmp -s -- "$source" "$dest"; then return 0; fi
    cp -p -- "$source" "$work/config"
    mv -T -- "$work/config" "$dest"
}

write_config "$config/usagebar.sh" "$mods/agent-usage/usagebar"
write_config "$work/usage.json" "$mods/agent-usage/local.json"

previous_tabs=$(jq -r '.. | objects | select(.id? == "tabs") | .content.mod' "$base")
if [[ $previous_tabs != workflow-tabs ]]; then
    for file in "$HERDR_APP_HOME/data/$previous_tabs"/store*.json; do
        dest=$HERDR_APP_HOME/data/workflow-tabs/${file##*/}
        [[ ! -e $dest && ! -L $dest ]] && jq -e 'has("panels")' "$file" >/dev/null || continue
        mkdir -p -- "${dest%/*}"
        write_config "$file" "$dest"
    done
fi
write_config "$work/layout.json" "$layouts/$layout.json"
write_config "$work/keys.json" "$keys"
if [[ -f $work/shared.json ]]; then
    write_config "$work/shared.json" "$shared"
elif [[ $layout != "$active" ]]; then
    herdr-app do layout.switch --name "$layout" >/dev/null
fi

#######
# omp #
#######

"$DOTFILES/omp/setup.sh"
