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
curator=8ed0edc2df
export HERDR_APP_HOME=${HERDR_APP_HOME:-$XDG_CONFIG_HOME/herdr-app}
for bin in herdr-app omp jq rtk python3 git; do
    command -v "$bin" >/dev/null || { echo "Required: $bin" >&2; exit 1; }
done
command -v herdr-curator >/dev/null || command -v cargo >/dev/null || { echo 'Required: cargo, to install herdr-curator' >&2; exit 1; }
herdr-app status >/dev/null 2>&1 || { echo 'Open Herdr App first.' >&2; exit 1; }

for i in "${!targets[@]}"; do
    force_link "${sources[i]}" "${targets[i]}" "$DOTFILES"
done

# Curator installs the mods that herdr-curator/plugins.toml lists. It shows them and asks first.
command -v herdr-curator >/dev/null ||
    cargo install --locked --git https://github.com/markoc1120/herdr-curator --rev "$curator"
herdr-curator sync

# Herdr writes to both files, so they are copies, not links. Other shortcuts stay.
keys=$HERDR_APP_HOME/keys.json
jq --slurpfile ours "$DOTFILES/herdr-app/keys.json" '.global += $ours[0]' "$keys" > "$keys.new"
mv -T -- "$keys.new" "$keys"
layout=$HERDR_APP_HOME/layouts/main-copy.json
cp -- "$DOTFILES/herdr-app/main-copy.json" "$layout.new"
mv -T -- "$layout.new" "$layout"
herdr-app do layout.switch --name main-copy >/dev/null

#######
# omp #
#######

"$DOTFILES/omp/setup.sh"
