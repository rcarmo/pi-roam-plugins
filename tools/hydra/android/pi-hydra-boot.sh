#!/system/bin/sh
# Magisk service.d hook. The verified installer also uses this UID transition
# to stage files. Never read shell code or a PID from the app account as root.
set -eu
umask 077
app=/data/data/com.termux
prefix=$app/files/usr
home=$app/files/home
export PATH=/system/bin:/system/xbin:/system_ext/bin:/vendor/bin:/product/bin:/sbin:/debug_ramdisk TMPDIR=/data/adb
unset record ENV BASH_ENV
unset LD_LIBRARY_PATH LD_PRELOAD
if [ "$#" = 0 ]; then
    while [ "$(getprop sys.boot_completed)" != 1 ] || [ ! -d "$home" ]; do sleep 2; done
    command='exec "$PREFIX/bin/python" -IB .local/share/pi-hydra/release/termux_hydra.py'
else
    command=$1
fi
[ ! -L "$app" ] && [ -d "$app" ] || exit 1
uid=$(stat -c %u "$app")
appid=$((uid % 100000 - 10000))
[ "$appid" -ge 0 ] && [ "$appid" -lt 10000 ] || exit 1
cd /
# Bare su UID loses inet (required by dnsproxyd), everybody, cache and shared.
exec /system/bin/env -i PATH="$PATH" su -g "$uid" -G 3003 -G 9997 -G $((20000 + appid)) -G $((50000 + appid)) "$uid" -c \
    "[ \$(id -u) = $uid ] || exit 1; umask 077; cd $home || exit 1; exec /system/bin/env -i HOME=$home PREFIX=$prefix PATH=$prefix/bin:/system/bin TMPDIR=$prefix/tmp PYTHONDONTWRITEBYTECODE=1 /system/bin/sh -c '$command'"
