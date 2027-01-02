#!/system/bin/sh
# Run explicitly from a verified flat archive. Only the installed hook is root-owned.
set +x +v +a
set -eu
umask 077
app=/data/data/com.termux
prefix=$app/files/usr
adb=/data/adb
hooks=$adb/service.d
hook=$hooks/pi-hydra-boot.sh
export PATH=/system/bin:/system/xbin:/system_ext/bin:/vendor/bin:/product/bin:/sbin:/debug_ramdisk TMPDIR=/data/adb
unset record ENV BASH_ENV
unset LD_LIBRARY_PATH LD_PRELOAD
fail() { printf 'Hydra: %s\n' "$1" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail 'Run as root.'
[ -n "$(getprop ro.build.version.sdk)" ] && [ -d "$app" ] && [ ! -L "$app" ] || fail 'Requires Android and Termux.'
case $(uname -m) in
    aarch64|arm64) loader=ld-linux-aarch64.so.1;;
    x86_64) loader=ld-linux-x86-64.so.2;;
    *) fail 'Requires ARM64 or x86-64 Android.';;
esac
# Android keeps one link namespace; --name is accepted and validated so the
# generated multi-master command shape works unchanged, but it does not
# create a second master here.
action=pair; user_seen=; name_seen=
while [ $# -gt 0 ]; do
    case $1 in
        --user)
            [ $# -ge 2 ] && [ -z "$user_seen" ] || fail 'Use [--user NAME] [--name LABEL], upgrade or uninstall.'
            [ "$2" = "$(stat -c %U "$app")" ] || fail 'Select the Termux app account.'
            user_seen=1; shift 2;;
        --name)
            [ $# -ge 2 ] && [ -z "$name_seen" ] || fail 'Use [--user NAME] [--name LABEL], upgrade or uninstall.'
            case $2 in ''|[!a-z0-9]*|*[!a-z0-9-]*|*-|current|previous) fail 'Invalid namespace label.';; esac
            [ "${#2}" -le 32 ] || fail 'Invalid namespace label.'
            name_seen=1; shift 2;;
        upgrade|uninstall)
            [ $# = 1 ] && [ -z "$user_seen$name_seen" ] || fail 'Use [--user NAME] [--name LABEL], upgrade or uninstall.'
            action=$1; shift;;
        *) fail 'Use [--user NAME] [--name LABEL], upgrade or uninstall.';;
    esac
done
[ -x "$prefix/bin/python" ] || fail 'Install Termux Python.'
[ "$action" = uninstall ] || [ -x "$prefix/glibc/lib/$loader" ] || fail 'Install Termux glibc-runner.'
# /data itself is Android-managed. Everything below /data/adb must be
# root-owned, and the extraction directory must be private.
for dir in "$adb" "$hooks"; do
    [ -d "$dir" ] && [ ! -L "$dir" ] || fail 'Missing or unsafe service directory.'
    case $(stat -c '%u:%a' "$dir") in 0:7[0145][0145]) :;; *) fail 'Unsafe service directory.';; esac
done
bundle=$(pwd -P)
[ "${bundle%/*}" = "$adb" ] && [ "$(stat -c '%u:%a' .)" = 0:700 ] || fail 'Extract in a private root directory directly under /data/adb.'
files='pi-env pi-roam-hydra RELEASE.json termux_hydra.py install-android.py'
for file in $files pi-hydra-boot.sh; do
    [ ! -L "$file" ] && [ -f "$file" ] && [ "$(stat -c '%u:%h' "$file")" = 0:1 ] || fail 'Invalid bundle member.'
done
exec 9<"$hooks"
# Android mksh marks exec-opened fds close-on-exec. Pass fd 9 explicitly to flock.
flock -n 9 9<&9 || fail 'Another installer is running.'
[ ! -L "$hook" ] || fail 'Unexpected boot hook.'
# The receipt can name both sides of an interrupted hook replacement.
metadata=$adb/.pi-hydra-hooks
if [ -L "$metadata" ]; then fail 'Unsafe hook receipt.'; fi
if [ -e "$metadata" ]; then
    [ -f "$metadata" ] && [ "$(stat -c '%u:%a:%h' "$metadata")" = 0:600:1 ] || fail 'Unsafe hook receipt.'
fi
old=
if [ -e "$hook" ]; then
    [ -f "$hook" ] && [ "$(stat -c '%u:%a:%h' "$hook")" = 0:700:1 ] || fail 'Unsafe boot hook.'
    old=$(sha256sum "$hook"); old=${old%% *}
    if [ -f "$metadata" ]; then
        grep -Fxq "$old" "$metadata" || fail 'Modified boot hook.'
    else
        cmp -s pi-hydra-boot.sh "$hook" || fail 'Unmanaged boot hook.'
    fi
fi
as_app() { /system/bin/sh ./pi-hydra-boot.sh "$1" 9<&-; }
# The private root extraction is not traversable by the app. Transfer only
# release files through this pipe. The pairing record uses a separate stdin.
stage=$(as_app 'mktemp -d .hydra.XXXXXXXXXX' </dev/null) || fail 'Cannot switch to the Termux UID.'
case $stage in .hydra.??????????) :;; *) fail 'Invalid staging directory.';; esac
case ${stage#.hydra.} in *[!a-zA-Z0-9]*) fail 'Invalid staging directory.';; esac
pending=
terminal=
cleanup() {
    if [ -n "$terminal" ]; then stty "$terminal"; fi
    if [ -n "$pending" ]; then rm -f "$pending"; fi
    as_app "rm -rf -- $stage" </dev/null
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
tar -cf - $files | as_app "cd $stage && tar -xf -" || fail 'Cannot stage the release.'
run="cd $stage && exec python -EsB install-android.py $action"
if [ "$action" = pair ]; then
    if [ -t 0 ]; then
        terminal=$(stty -g)
        stty -echo
        printf 'Enter pairing record:\n' >&2
    fi
    unset record
    IFS= read -r record || fail 'Provide one complete pairing record on stdin.'
    if [ -n "$terminal" ]; then stty "$terminal"; terminal=; printf '\n' >&2; fi
    status=0
    # Android mksh can use an external printf. Keep the record out of argv.
    as_app "$run" <<INPUT || status=$?
$record
INPUT
    unset record
    # 3 means local activation succeeded but admission timed out. Keep boot
    # enabled so the link can continue to retry, and report failure to Pi.
    case $status in 0|3) :;; *) exit 1;; esac
else
    as_app "$run" </dev/null
fi
if [ "$action" = uninstall ]; then
    rm -f "$hook"
    sync
    rm -f "$metadata"
else
    new=$(sha256sum pi-hydra-boot.sh); new=${new%% *}
    pending=$(mktemp "$adb/.hydra-hooks.XXXXXXXXXX")
    printf '%s\n%s\n' "$old" "$new" > "$pending"
    chmod 600 "$pending"
    sync
    mv -f "$pending" "$metadata"
    sync
    pending=$(mktemp "$adb/.hydra-boot.XXXXXXXXXX")
    cat pi-hydra-boot.sh > "$pending"
    chmod 700 "$pending"
    sync
    mv -f "$pending" "$hook"
    sync
    pending=
fi
[ "${status:-0}" = 0 ]
