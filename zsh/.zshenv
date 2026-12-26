[[ ${XDG_CONFIG_HOME:-} == /* ]] || XDG_CONFIG_HOME="$HOME/.config"
[[ ${XDG_DATA_HOME:-} == /* ]] || XDG_DATA_HOME="$HOME/.local/share"
[[ ${XDG_CACHE_HOME:-} == /* ]] || XDG_CACHE_HOME="$HOME/.cache"
export XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME

export EDITOR="nvim"
export VISUAL="nvim"

export ZDOTDIR="$XDG_CONFIG_HOME/zsh"

# Keep history in the current shell.
HISTSIZE=10000

# Resolve the installed startup link; zsh reports its own name for .zshenv.
export DOTFILES="${${:-$HOME/.zshenv}:A:h:h}"

typeset -U path
path=("$HOME/.local/bin" "${path[@]}")

export FZF_DEFAULT_COMMAND="rg --files --hidden --glob '!.git'"
export FZF_CTRL_T_COMMAND="$FZF_DEFAULT_COMMAND"
