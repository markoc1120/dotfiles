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
plan_link "$DOTFILES/herdr-app/herdr-compass" "$HOME/.local/bin/herdr-compass"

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

export PATH="$HOME/.local/bin:$PATH"
export HERDR_APP_HOME=${HERDR_APP_HOME:-$XDG_CONFIG_HOME/herdr-app}
config=$DOTFILES/herdr-app
mods=$HERDR_APP_HOME/mods
layouts=$HERDR_APP_HOME/layouts
for bin in herdr-app omp jq rtk python3 git; do
    command -v "$bin" >/dev/null || { echo "Required: $bin" >&2; exit 1; }
done
[[ -f $layouts/main.json ]] || { echo 'Open Herdr App once to initialize its profile.' >&2; exit 1; }
copy_mode=copy-mode
if [[ ! -f $mods/copy-mode/main.js && -f $mods/dotfiles-copy-mode/main.js ]]; then
    copy_mode=dotfiles-copy-mode
fi
missing=()
for mod in sheet-tabs herdr-nvim git-diff git-panel agent-usage machine-stats mark-agents-unread file-editor "$copy_mode"; do
    [[ -f $mods/$mod/main.js ]] || missing+=("$mod")
done
[[ -x $mods/agent-usage/usagebar-linux ]] || command -v usagebar >/dev/null || missing+=(usagebar)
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
   ! jq -e 'any(.. | objects; .id? == "tabs" and (.content.mod | IN("sheet-tabs", "dotfiles-sheet-tabs", "workflow-tabs")))' "$base" >/dev/null; then
    layout=workflow
    base=$layouts/workflow.json
    [[ -f $base ]] || base=$layouts/main.json
fi
jq -e --arg spaces "$spaces" -f "$config/workflow-layout.jq" "$base" > "$work/layout.json"

# Keep unrelated keys and let the workflow own only the bindings it declares.
jq -en --arg scope "layout:$layout" --arg copy "mod.open:$copy_mode" \
    --slurpfile current "$([[ -f $keys ]] && echo "$keys" || echo /dev/null)" \
    --slurpfile managed "$config/workflow-keys.json" \
    --slurpfile editor "$([[ -f $mods/file-editor/keys.json ]] && echo "$mods/file-editor/keys.json" || echo /dev/null)" \
    --slurpfile unread "$([[ -f $mods/mark-agents-unread/keys.json ]] && echo "$mods/mark-agents-unread/keys.json" || echo /dev/null)" '
    ($current[0] // {}) as $user | $managed[0] as $ours
    | [($ours.layout + $ours.global | keys[]) as $key | select($user.terminal[$key] != null) | $key] as $conflicts
    | if $conflicts != [] then error("Herdr terminal bindings take precedence: \($conflicts | join(", "))") else . end
    | ($unread[0].global // {} | with_entries(.key as $key |
        select($user.global[$key] == null and $user.terminal[$key] == null))) as $agents
    | ($editor[0] // {}) * $user
    | .global = ($agents + (.global // {}) + $ours.global + {"ctrl-space [": $copy})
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

for i in "${!targets[@]}"; do
    force_link "${sources[i]}" "${targets[i]}" "$DOTFILES"
done

# Herdr's runtime mods import files from the installed profile; its JSON is merged above.
write_config() {
    local source=$1 dest=$2
    if [[ -f $dest ]] && cmp -s -- "$source" "$dest"; then return 0; fi
    cp -p -- "$source" "$work/config"
    mv -T -- "$work/config" "$dest"
}

mkdir -p -- "$mods"/{workflow-tabs,confirm-close-pane,usage-window,herdr-compass}
write_config "$mods/sheet-tabs/main.js" "$mods/workflow-tabs/upstream.js"
write_config "$mods/sheet-tabs/sidebar.js" "$mods/workflow-tabs/sidebar.js"
write_config "$mods/sheet-tabs/mod.json" "$mods/workflow-tabs/mod.json"
write_config "$mods/agent-usage/main.js" "$mods/usage-window/upstream.js"
for file in layout-visibility.js model.js; do
    write_config "$mods/agent-usage/$file" "$mods/usage-window/$file"
done
for mod in workflow-tabs confirm-close-pane usage-window; do
    for file in "$config/mods/$mod/"*; do
        write_config "$file" "$mods/$mod/${file##*/}"
    done
done
for file in main.js mod.json; do
    write_config "$config/mods/herdr-compass/$file" "$mods/herdr-compass/$file"
done
[[ -f $mods/git-diff/upstream.js ]] || write_config "$mods/git-diff/main.js" "$mods/git-diff/upstream.js"
write_config "$config/mods/git-diff/main.js" "$mods/git-diff/main.js"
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
