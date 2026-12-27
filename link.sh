backup_link_conflict() {
    local target=$1 backup
    backup=$(mktemp -d -- "${target%/*}/.dotfiles-backup.XXXXXXXX")
    mv -T -- "$target" "$backup/${target##*/}"
    printf 'Moved %s to %s/\n' "$target" "$backup" >&2
}

ensure_link_parent() {
    local dir=$1
    [[ ! -d $dir ]] || return 0
    local parent=${dir%/*}
    ensure_link_parent "${parent:-/}"
    if [[ -e $dir || -L $dir ]]; then backup_link_conflict "$dir"; fi
    mkdir -- "$dir"
}

force_link() {
    local source=$1 target=$2 checkout=$3 actual
    [[ -e $source ]] || { printf 'Missing: %s\n' "$source" >&2; return 1; }
    [[ ! -L $target || ! $source -ef $target ]] || return 0
    actual=$(realpath -m -- "${target%/*}")/${target##*/}
    [[ $actual != "$source" ]] || return 0
    if [[ $actual/ == "$checkout/"* || $checkout/ == "$actual/"* ]]; then
        printf 'Refusing to replace a path overlapping the checkout: %s\n' "$target" >&2
        return 1
    fi
    ensure_link_parent "${target%/*}"
    if [[ -e $target && ! -L $target ]]; then backup_link_conflict "$target"; fi
    ln -sfnT -- "$source" "$target"
}
