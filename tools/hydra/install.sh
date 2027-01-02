#!/bin/sh
# Run from the verified bundle. Pairing reads one record from stdin, never argv.
set +x
set -eu
umask 077
PATH=/usr/sbin:/usr/bin:/sbin:/bin
LC_ALL=C
export PATH LC_ALL

root_uid=0
bindir=/usr/local/lib
unitdir=/etc/systemd/system
vardir=/var/lib
rundir=/run
selinux_enforce=/sys/fs/selinux/enforce
bin=$bindir/pi-hydra
linkhome=$vardir/pi-hydra-link
workhome=$vardir/pi-hydra
socket=$rundir/pi-hydra-env.sock
link=pi-hydra.service
env_socket=pi-hydra-env.socket
env_service=pi-hydra-env@.service
link_template=pi-hydra@.service
unit_names="$link $env_socket $env_service"
release_files="pi-roam-hydra pi-env run-env $unit_names"
boot_link=$unitdir/multi-user.target.wants/$link
boot_socket=$unitdir/sockets.target.wants/$env_socket
rebind_gate=$unitdir/.pi-hydra-rebind-closed
rebind_condition='ConditionPathExists=!/etc/systemd/system/.pi-hydra-rebind-closed'
account_comment='Pi Roam Hydra service'

fail() { printf 'Hydra: %s\n' "$*" >&2; exit 1; }
exists() { [ -e "$1" ] || [ -L "$1" ]; }
hex() { [ "${#1}" -eq "$2" ] && case $1 in *[!0-9a-f]*) false;; *) true;; esac; }
private_file() {
    [ ! -L "$1" ] && [ -f "$1" ] && [ "$(stat -c '%u %a %h' -- "$1")" = "$root_uid 600 1" ]
}
root_dir() {
    [ ! -L "$1" ] && [ -d "$1" ] || return 1
    rd=$(stat -c '%u %a' -- "$1") || return 1
    case $rd in
        "$root_uid "[0-7][0145][0145]) return 0;;
        "$root_uid 1"[0-7][0-7][0-7]) [ "${2:-}" = sticky ];;
        *) return 1;;
    esac
}
trusted_path() (
    tp=$1
    while [ "$tp" != / ]; do
        root_dir "$tp" "${2:-}" || return 1
        tp=${tp%/*}; tp=${tp:-/}
    done
    root_dir /
)
# Fedora Atomic-style hosts put /usr/local in the writable /var tree.
# Allow that one root-owned link, not an arbitrary redirect or symlink chain.
verified_bindir() (
    if trusted_path "$bindir"; then printf '%s\n' "$bindir"; return 0; fi
    case $bindir in */usr/local/lib) :;; *) return 1;; esac
    local_alias=${bindir%/lib}
    mutable_local=/var/usrlocal
    trusted_path "${local_alias%/local}" && [ -L "$local_alias" ] &&
        [ "$(stat -c %u -- "$local_alias")" = "$root_uid" ] || return 1
    # Keep a sentinel so command substitution cannot strip bytes from the link target.
    alias_target=$(readlink -n -- "$local_alias" && printf .) || return 1
    case $alias_target in "$mutable_local".|../var/usrlocal.) :;; *) return 1;; esac
    trusted_path "$mutable_local/lib" && [ "$(readlink -e -- "$bindir")" = "$mutable_local/lib" ] || return 1
    printf '%s\n' "$mutable_local/lib"
)
exact_link() { [ -L "$1" ] && [ "$(readlink -- "$1")" = "$2" ]; }
owned_link() { ! exists "$1" || { [ "$managed" = yes ] && exact_link "$1" "$2"; }; }

account_name() {
    case $1 in ''|[!a-z_]*|*[!a-z0-9_-]*) return 1;; esac
    [ "${#1}" -le 32 ]
}
selected=
rebind_user=
pair_name=
target_name=
keep_state=no
uninstall_all=no
bonjour_state=
# A namespace label is a filesystem path component, a systemd instance name
# and a socket filename. Validate strictly; it never comes from the record.
valid_label() {
    case $1 in ''|[!a-z0-9]*|*[!a-z0-9-]*|*-) return 1;; esac
    [ "${#1}" -le 32 ] || return 1
    case $1 in current|previous) return 1;; esac
}
usage() {
    printf '%s\n' 'Usage: sh install.sh [--name LABEL] [--user NAME] < pairing-record' \
        '       sh install.sh upgrade|rollback' \
        '       sh install.sh unpair --name LABEL [--keep-state]' \
        '       sh install.sh uninstall [--all | --name LABEL [--keep-state]]' \
        '       sh install.sh bonjour --name LABEL on|off' \
        '       sh install.sh rebind --user NAME'
}
action=pair
case ${1:-} in
    --help) usage; exit 0;;
    upgrade|rollback)
        [ "$#" = 1 ] || fail 'Specify upgrade or rollback with no other arguments.'
        action=$1;;
    rebind)
        [ "$#" = 3 ] && [ "$2" = --user ] && account_name "$3" || fail 'Specify rebind --user with an existing local non-root account.'
        case $3 in root|pi-hydra|pi-hydra-link) fail 'Select an existing non-root account other than the Hydra service accounts.';; esac
        rebind_user=$3; action=rebind;;
    unpair|uninstall|bonjour)
        action=$1; shift
        while [ "$#" -gt 0 ]; do
            case $1 in
                --name)
                    [ "$#" -ge 2 ] && valid_label "$2" || fail 'Specify --name with a valid namespace label.'
                    [ -z "$target_name" ] || fail 'Specify --name once.'
                    target_name=$2; shift 2;;
                --keep-state)
                    [ "$action" != bonjour ] || fail '--keep-state does not apply to bonjour.'
                    keep_state=yes; shift;;
                --all)
                    [ "$action" = uninstall ] || fail '--all only applies to uninstall.'
                    uninstall_all=yes; shift;;
                on|off)
                    [ "$action" = bonjour ] && [ -z "$bonjour_state" ] || fail 'Specify bonjour --name LABEL on|off.'
                    bonjour_state=$1; shift;;
                *) fail 'Unrecognized argument.';;
            esac
        done
        case $action in
            unpair) [ -n "$target_name" ] || fail 'Specify unpair --name LABEL.';;
            bonjour) [ -n "$target_name" ] && [ -n "$bonjour_state" ] || fail 'Specify bonjour --name LABEL on|off.';;
            uninstall)
                [ "$uninstall_all" = no ] || [ -z "$target_name" ] || fail 'Specify either uninstall --all or uninstall --name LABEL.'
                if [ -n "$target_name" ]; then action=unpair; fi;;
        esac;;
    *)
        while [ "$#" -gt 0 ]; do
            case $1 in
                --name)
                    [ "$#" -ge 2 ] && valid_label "$2" || fail 'Specify --name with a valid namespace label.'
                    [ -z "$pair_name" ] || fail 'Specify --name once.'
                    pair_name=$2; shift 2;;
                --user)
                    [ "$#" -ge 2 ] && account_name "$2" || fail 'Invalid execution account name.'
                    case $2 in
                        root|pi-hydra-link) fail 'Select an existing non-root account other than pi-hydra-link.';;
                        pi-hydra) fail 'Omit --user to use the managed pi-hydra account.';;
                    esac
                    [ -z "$selected" ] || fail 'Specify --user once.'
                    selected=$2; shift 2;;
                *) fail 'Pair with --name LABEL and/or --user NAME, or specify upgrade, rollback, unpair, uninstall, bonjour or rebind.';;
            esac
        done;;
esac
for cmd in awk cat chmod cmp cut env flock head getent id install ln mkdir mktemp mv od readlink rm runuser sha256sum sleep stat sync systemctl systemd-analyze timeout uname; do
    command -v "$cmd" >/dev/null || fail "Required command not found: $cmd"
done
case $(uname -s):$(uname -m) in
    Linux:x86_64) machine=62;;
    Linux:aarch64|Linux:arm64) machine=183;;
    *) fail 'Requires 64-bit x86 or ARM Linux.';;
esac
[ "$(id -u)" = "$root_uid" ] || fail 'Run as root.'
[ -d "$rundir/systemd/system" ] || fail 'Requires a running systemd system manager.'
version=$(systemctl show --property=Version --value) || fail 'Cannot reach the systemd system manager.'
version=${version%%[!0-9]*}
[ "${version:-0}" -ge 250 ] || fail 'Requires systemd 250 or later.'
canonical_bindir=$(verified_bindir) || fail "Unsafe or missing system directory: $bindir"
canonical_bin=$canonical_bindir/pi-hydra
for dir in "$vardir" "$unitdir" "$rundir"; do
    trusted_path "$dir" || fail "Unsafe or missing system directory: $dir"
done
# Serialise installers on an existing, trusted directory inode. No lock file or
# other host mutation is needed to preflight. The fd is released on process exit.
exec 9<"$unitdir"
flock -n 9 || fail 'Another Hydra maintenance process is running.'

read_pairing_record() {
    if [ ! -t 0 ]; then IFS= read -r record; return; fi
    terminal=$(stty -g) || fail 'Cannot read terminal settings; use private stdin instead.'
    trap 'stty "$terminal"' EXIT
    trap 'exit 1' HUP INT TERM
    stty -echo || fail 'Cannot disable terminal echo; use private stdin instead.'
    printf '%s\n' 'Enter pairing record:' >&2
    complete=no
    if IFS= read -r record; then complete=yes; fi
    stty "$terminal" || fail 'Cannot restore terminal settings.'
    trap - EXIT HUP INT TERM
    printf '\n' >&2
    [ "$complete" = yes ]
}
if [ "$action" = pair ]; then
    read_pairing_record || fail 'Provide one complete pairing record on stdin.'
    saved_ifs=$IFS; IFS=' '; set -f; set -- $record; set +f; IFS=$saved_ifs
    [ "$#" = 4 ] && [ "$record" = "$1 $2 $3 $4" ] && hex "$1" 64 && hex "$3" 32 && hex "$4" 64 || fail 'Invalid pairing record.'
    printf '%s\n' "$2" | awk '
        function port(p) { return p ~ /^[0-9]+$/ && length(p) <= 5 && p > 0 && p <= 65535 }
        function ipv4(h, parts, n, i) {
            n = split(h, parts, ".")
            if (n != 4) return 0
            for (i = 1; i <= 4; i++)
                if (parts[i] !~ /^(0|[1-9][0-9]*)$/ || length(parts[i]) > 3 || parts[i] > 255) return 0
            return 1
        }
        function hostname(h, labels, n, i) {
            if (length(h) > 253) return 0
            n = split(h, labels, ".")
            if (labels[n] ~ /^([0-9]+|0[xX][0-9a-fA-F]*)$/) return ipv4(h)
            if (!n) return 0
            for (i = 1; i <= n; i++) {
                if (labels[i] !~ /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/ || length(labels[i]) > 63) return 0
            }
            return 1
        }
        function https(url, address, n) {
            if (substr(url, 1, 8) != "https://") return 0
            n = split(substr(url, 9), address, ":")
            return hostname(address[1]) && (n == 1 || (n == 2 && port(address[2])))
        }
        {
            count = split($0, route, ",")
            if (count > 2 || (count == 2 && !https(route[2]))) next
            parent = route[1]
            if (parent == "auto" || parent == "public" || https(parent)) ok = 1
            else if (substr(parent, 1, 5) == "auto+") ok = https(substr(parent, 6))
            else if (count == 1) {
                n = split(parent, address, ":")
                ok = n == 2 && address[1] != "0.0.0.0" && ipv4(address[1]) && port(address[2])
            }
        }
        END { exit !ok }' || fail 'Invalid Hydra route or HTTPS relay origin.'
    pairing="$1 $2 $3"
    pair_parent=$1 pair_slot=$3
    ticket=$4
    # A previous acknowledgement only applies to that invitation. A new
    # one must reach the parent even when this host retains a working key.
    fingerprint=$(printf '%s' "$ticket" | sha256sum)
    fingerprint=${fingerprint%% *}
    hex "$fingerprint" 64 || fail 'Cannot fingerprint the invitation.'
    unset record
fi

hydra_version() (
    output=$(timeout -k 2 10 env -i PATH="$PATH" LC_ALL=C "$1" --version 9<&-) || exit 1
    case $output in 'pi-roam-hydra '*) version=${output#pi-roam-hydra };; *) exit 1;; esac
    case $version in ''|*[!0-9.]*) exit 1;; esac
    printf '%s\n' "$version" | awk -F '[.]' '
        NF != 3 { exit 1 }
        { for (i=1; i<=3; i++) if ($i !~ /^(0|[1-9][0-9]*)$/) exit 1; print }'
)
not_older() {
    LC_ALL=C awk -v offered="$1" -v installed="$2" 'BEGIN {
        split(offered, a, "[.]"); split(installed, b, "[.]");
        for (i=1; i<=3; i++) {
            # Compare decimal digits exactly, without awk numeric rounding.
            if (length(a[i]) != length(b[i])) exit (length(a[i]) < length(b[i]));
            if ("v" a[i] != "v" b[i]) exit ("v" a[i] < "v" b[i]);
        }
    }'
}

bundle_check() {
    bundle=$(pwd -P)
    root_dir "$bundle" && trusted_path "$bundle" sticky || fail 'Extract the verified archive in a trusted root-owned directory.'
    for bc_file in $release_files; do
        [ ! -L "$bc_file" ] && [ -f "$bc_file" ] && [ "$(stat -c %h -- "$bc_file")" = 1 ] || fail "Invalid bundle member: $bc_file"
        # A root-private extraction also protects old archives whose member uids were retained by tar.
        if [ "$(stat -c %a -- "$bundle")" != 700 ]; then
            case $(stat -c '%u %a' -- "$bc_file") in
                "$root_uid "[0-7][0145][0145]) :;;
                *) fail "Unsafe bundle member: $bc_file";;
            esac
        fi
    done
    for bc_file in pi-roam-hydra pi-env; do
        # ELF64, little-endian, native e_machine. Direct execution also detects
        # unavailable loaders, libraries, or CPU features before installing.
        od -An -v -tu1 -N20 -- "$bc_file" | awk -v machine="$machine" '
            { for (i=1; i<=NF; i++) b[++n]=$i }
            END { exit !(n==20 && b[1]==127 && b[2]==69 && b[3]==76 && b[4]==70 &&
                b[5]==2 && b[6]==1 && b[7]==1 && b[19]==machine && b[20]==0) }' || fail "Wrong native architecture: $bc_file"
    done
    if exists "$link_template"; then
        [ ! -L "$link_template" ] && [ -f "$link_template" ] && [ "$(stat -c %h -- "$link_template")" = 1 ] ||
            fail "Invalid bundle member: $link_template"
        render_link_template "$link" | cmp -s -- - "$link_template" ||
            fail "Bundled $link_template does not match $link."
    fi
    hv=$(hydra_version ./pi-roam-hydra) || fail 'Cannot determine the bundled pi-roam-hydra version.'
    ev=$(timeout -k 2 10 env -i PATH="$PATH" LC_ALL=C ./pi-env --version 9<&-) || fail 'Cannot run the bundled pi-env.'
    [ "$ev" = 'pi-env 1.12.0' ] || fail 'This installer requires the bundled pi-env 1.12.0.'
}

# --- Namespace registry -----------------------------------------------------
# One link process per master. A namespace is a label with its own state
# directory, identity, units and env socket; the binary, execution account
# and home, link account and installer lock are shared. The legacy single
# install is namespace "default" with its original paths; nothing moves.
# Registry lines in memory: name kind status parent slot
# (kind legacy|named, status active|kept). On disk, $bin/.namespaces adds a
# header (format + execution-account kind) and per-namespace unit checksums;
# $bin/.managed becomes hydra-install-v4, which older installers refuse.
namespaces=
ns_checksums=
receipt_account=managed
target_kind=named
target_status=
target_existing=no

# Render the templated link unit from a release's legacy unit. The gate
# condition is injected if the source release predates it, so every
# namespace unit honours the global rebind gate.
render_link_template() {
    awk '
        FNR == NR { if ($0 == "ConditionPathExists=!/etc/systemd/system/.pi-hydra-rebind-closed") gate = 1; next }
        {
            gsub(/pi-hydra-env\.socket/, "pi-hydra-env-%i.socket")
            gsub(/\/run\/pi-hydra-env\.sock/, "/run/pi-hydra-env-%i.sock")
            gsub(/\/var\/lib\/pi-hydra-link/, "/var/lib/pi-hydra-link/%i")
            if ($0 ~ /^Description=/) $0 = $0 " (namespace %i)"
            print
            if ($0 == "[Unit]") { unit = 1; if (!gate) print "ConditionPathExists=!/etc/systemd/system/.pi-hydra-rebind-closed" }
        }
        END { exit !unit }' "$1" "$1"
}
render_env_socket() {
    awk -v name="$2" '
        FNR == NR { if ($0 == "ConditionPathExists=!/etc/systemd/system/.pi-hydra-rebind-closed") gate = 1; next }
        {
            gsub(/\/run\/pi-hydra-env\.sock/, "/run/pi-hydra-env-" name ".sock")
            if ($0 ~ /^Description=/) $0 = $0 " (namespace " name ")"
            print
            if ($0 == "[Unit]") { unit = 1; if (!gate) print "ConditionPathExists=!/etc/systemd/system/.pi-hydra-rebind-closed" }
            if ($0 == "[Socket]") socket = 1
        }
        END { exit !(unit && socket) }' "$1" "$1"
}
# The env socket needs no Service= line: with Accept=yes systemd derives
# pi-hydra-env-<name>@.service from pi-hydra-env-<name>.socket.
# render_unit RELEASE UNITNAME: expected bytes of a generated/template unit.
render_unit() {
    case $2 in
        "$link_template")
            if [ -f "$bin/$1/$link_template" ]; then cat "$bin/$1/$link_template"
            else render_link_template "$bin/$1/$link"; fi;;
        pi-hydra-env-*.socket)
            rn=${2#pi-hydra-env-}; rn=${rn%.socket}
            render_env_socket "$bin/$1/$env_socket" "$rn";;
        pi-hydra-env-*@.service) cat "$bin/$1/$env_service";;
        *) return 1;;
    esac
}
ns_fields() {
    n_kind= n_status= n_parent= n_slot=
    while read -r q_name q_kind q_status q_parent q_slot <&3; do
        if [ "$q_name" = "$1" ]; then
            n_kind=$q_kind; n_status=$q_status; n_parent=$q_parent; n_slot=$q_slot
            return 0
        fi
    done 3<<EOF
$namespaces
EOF
    return 1
}
ns_exists() { ns_fields "$1"; }
ns_names() {
    nn_out=
    while read -r q_name q_kind q_status q_parent q_slot <&3; do
        [ -n "$q_name" ] && nn_out="$nn_out $q_name"
    done 3<<EOF
$namespaces
EOF
    printf '%s\n' "${nn_out# }"
}
ns_count() {
    nc_n=0
    while read -r q_name q_kind q_status q_parent q_slot <&3; do
        [ -n "$q_name" ] && nc_n=$((nc_n + 1))
    done 3<<EOF
$namespaces
EOF
    printf '%s\n' "$nc_n"
}
ns_set() {
    ns_out= ns_found=no
    while read -r q_name q_kind q_status q_parent q_slot <&3; do
        [ -n "$q_name" ] || continue
        if [ "$q_name" = "$1" ]; then
            ns_out="$ns_out$1 $2 $3 $4 $5
"; ns_found=yes
        else
            ns_out="$ns_out$q_name $q_kind $q_status $q_parent $q_slot
"
        fi
    done 3<<EOF
$namespaces
EOF
    [ "$ns_found" = yes ] || ns_out="$ns_out$1 $2 $3 $4 $5
"
    namespaces=$ns_out
}
ns_remove() {
    ns_out=
    while read -r q_name q_kind q_status q_parent q_slot <&3; do
        [ -n "$q_name" ] && [ "$q_name" != "$1" ] &&
            ns_out="$ns_out$q_name $q_kind $q_status $q_parent $q_slot
"
    done 3<<EOF
$namespaces
EOF
    namespaces=$ns_out
}
ns_set_status() {
    ns_fields "$1" || return 1
    ns_set "$1" "$n_kind" "$2" "$n_parent" "$n_slot"
}
# Derived paths/units for a namespace. Sets u_* globals.
ns_units() {
    if [ "$2" = legacy ]; then
        u_link=$link; u_sock=$env_socket; u_env=$env_service
        u_state=$linkhome; u_socket=$socket
        u_boot_link=$boot_link; u_boot_sock=$boot_socket
        u_parent_meta=.parent; u_submitted_meta=.submitted
    else
        u_link="pi-hydra@$1.service"; u_sock="pi-hydra-env-$1.socket"
        u_env="pi-hydra-env-$1@.service"
        u_state="$linkhome/$1"; u_socket="$rundir/pi-hydra-env-$1.sock"
        u_boot_link="$unitdir/multi-user.target.wants/$u_link"
        u_boot_sock="$unitdir/sockets.target.wants/$u_sock"
        u_parent_meta=".parent-$1"; u_submitted_meta=".submitted-$1"
    fi
}
unit_checksum() {
    if [ -f "$unitdir/$1" ]; then
        uc_sum=$(sha256sum -- "$unitdir/$1") || return 1
        printf '%s\n' "${uc_sum%% *}"
    else
        printf '%s\n' -
    fi
}
namespaces_content() {
    printf 'hydra-namespaces-v1 %s\n' "$receipt_account"
    while read -r f_name f_kind f_status f_parent f_slot <&3; do
        [ -n "$f_name" ] || continue
        ns_units "$f_name" "$f_kind"
        if [ "$f_status" = active ]; then
            if [ "$f_kind" = legacy ]; then uc_link_file=$link; else uc_link_file=$link_template; fi
            printf '%s %s %s %s %s %s %s %s\n' "$f_name" "$f_kind" "$f_status" "$f_parent" "$f_slot" \
                "$(unit_checksum "$uc_link_file")" "$(unit_checksum "$u_sock")" "$(unit_checksum "$u_env")"
        else
            printf '%s %s %s %s %s - - -\n' "$f_name" "$f_kind" "$f_status" "$f_parent" "$f_slot"
        fi
    done 3<<EOF
$namespaces
EOF
}
write_namespaces() {
    wn_content=$(namespaces_content) || return 1
    if exists "$bin/.namespaces" && [ "$(cat "$bin/.namespaces")" = "$wn_content" ]; then return 0; fi
    write_metadata .namespaces "$wn_content"
}
# Record the namespace registry and bump the receipt to v4. Older installers
# refuse the unknown v4 format before touching anything.
migrate_receipt() {
    write_namespaces || return 1
    if [ "$managed_format" != hydra-install-v4 ]; then
        write_metadata .managed hydra-install-v4 || return 1
        managed_format=hydra-install-v4
    fi
}
parse_namespaces() {
    private_file "$bin/.namespaces" || return 1
    namespaces= ns_checksums=
    pn_first=yes
    while read -r f_name f_kind f_status f_parent f_slot f_c1 f_c2 f_c3 f_extra <&5; do
        if [ "$pn_first" = yes ]; then
            pn_first=no
            [ "$f_name" = hydra-namespaces-v1 ] || return 1
            case $f_kind in managed|custom) receipt_account=$f_kind;; *) return 1;; esac
            [ -z "$f_status$f_parent$f_slot$f_c1" ] || return 1
            continue
        fi
        [ -n "$f_name" ] && [ -z "$f_extra" ] && valid_label "$f_name" || return 1
        case $f_kind in legacy) [ "$f_name" = default ];; named) :;; *) return 1;; esac
        case $f_status in active|kept) :;; *) return 1;; esac
        hex "$f_parent" 64 && hex "$f_slot" 32 || return 1
        for pn_sum in "$f_c1" "$f_c2" "$f_c3"; do
            [ "$pn_sum" = - ] || hex "$pn_sum" 64 || return 1
        done
        if ns_exists "$f_name"; then return 1; fi
        while read -r g_name g_kind g_status g_parent g_slot <&4; do
            [ -n "$g_name" ] || continue
            [ "$g_parent $g_slot" != "$f_parent $f_slot" ] || return 1
            [ "$f_kind" != legacy ] || [ "$g_kind" != legacy ] || return 1
        done 4<<EOF
$namespaces
EOF
        namespaces="$namespaces$f_name $f_kind $f_status $f_parent $f_slot
"
        ns_checksums="$ns_checksums$f_name $f_c1 $f_c2 $f_c3
"
    done 5< "$bin/.namespaces"
    [ "$pn_first" = no ]
}
# Verify recorded unit checksums against the installed unit files. Skipped
# while a transaction or rebind journal is outstanding: unit bytes are then
# legitimately in flight and recovery rewrites the registry.
verify_unit_checksums() {
    [ -n "$ns_checksums" ] || return 0
    while read -r f_name f_c1 f_c2 f_c3 <&4; do
        [ -n "$f_name" ] || continue
        ns_fields "$f_name" || return 1
        [ "$n_status" = active ] || continue
        ns_units "$f_name" "$n_kind"
        if [ "$n_kind" = legacy ]; then uc_link_file=$link; else uc_link_file=$link_template; fi
        [ "$(unit_checksum "$uc_link_file")" = "$f_c1" ] &&
            [ "$(unit_checksum "$u_sock")" = "$f_c2" ] &&
            [ "$(unit_checksum "$u_env")" = "$f_c3" ] || return 1
    done 4<<EOF
$ns_checksums
EOF
}

case $action in pair|upgrade) bundle_check;; esac

# Keep v1 receipts and releases usable for the managed account. A distinct
# marker makes a missing custom binding an error, including for old installers.
managed=no
run_name=
run_binding=
current=-
previous=-
# The released template is also the managed-account unit. For a custom
# binding, render only these directives. systemd resolves HOME, SHELL and ~
# for the named User; paths from NSS are never inserted into unit syntax.
custom_unit() {
    awk -v mode="$2" -v user="$run_name" -v uid="$run_uid" -v gid="$run_gid" \
        -v target_user="${3:-}" -v target_uid="${4:-}" -v target_gid="${5:-}" '
        function directive(base, custom, replacement, n) {
            seen[n]++
            if ($0 != (mode == "render" ? base : custom)) invalid = 1
            if (mode == "render" && custom != "") print custom
            if (mode == "retarget" && replacement != "") print replacement
        }
        /^User=/ { directive("User=pi-hydra", "User=" user, "User=" target_user, 1); next }
        /^Group=/ { directive("Group=pi-hydra", "Group=" gid, "Group=" target_gid, 2); next }
        /^WorkingDirectory=/ { directive("WorkingDirectory=/var/lib/pi-hydra", "WorkingDirectory=~", "WorkingDirectory=~", 3); next }
        /^ExecStart=/ {
            cmd = "ExecStart=/usr/local/lib/pi-hydra/current/run-env"
            directive(cmd, cmd " " uid " " gid, cmd " " target_uid " " target_gid, 4); next
        }
        /^Environment=HOME=/ { directive("Environment=HOME=/var/lib/pi-hydra", "", "", 5); next }
        /^Environment=SHELL=/ { directive("Environment=SHELL=/bin/sh", "", "", 6); next }
        /^# Hydra execution account v1$/ { seen[7]++ }
        mode != "check" { print }
        END {
            for (i=1; i <= 7; i++)
                if (seen[i] != ((i == 5 || i == 6) && mode != "render" ? 0 : 1)) invalid = 1
            exit invalid
        }' "$1"
}
release_name() {
    case $1 in release.??????????) :;; *) return 1;; esac
    case ${1#release.} in *[!a-zA-Z0-9]*) return 1;; esac
}
release_files_valid() (
    vr=$1
    release_name "$vr" || return 1
    root_dir "$bin/$vr" || return 1
    for vf in $release_files; do
        case $vf in pi-env|pi-roam-hydra|run-env) vm=755;; *) vm=644;; esac
        [ ! -L "$bin/$vr/$vf" ] && [ -f "$bin/$vr/$vf" ] &&
            [ "$(stat -c '%u %a %h' -- "$bin/$vr/$vf")" = "$root_uid $vm 1" ] || return 1
    done
    if exists "$bin/$vr/$link_template"; then
        [ ! -L "$bin/$vr/$link_template" ] && [ -f "$bin/$vr/$link_template" ] &&
            [ "$(stat -c '%u %a %h' -- "$bin/$vr/$link_template")" = "$root_uid 644 1" ] &&
            render_link_template "$bin/$vr/$link" | cmp -s -- - "$bin/$vr/$link_template" || return 1
    fi
    return 0
)
valid_release() {
    release_files_valid "$1" && { [ -z "$run_name" ] || custom_unit "$bin/$1/$env_service" check; }
}
entrypoint_labels() (
    [ "$1" != - ] && [ -e "$selinux_enforce" ] || return 0
    valid_release "$1" || return 1
    # Fedora's lib_t is for library files, not systemd entrypoints. Use
    # the standard executable type on these two verified files only. Do
    # not replace a site-specific domain label or change the system policy.
    for entry in pi-roam-hydra run-env; do
        executable=$canonical_bin/$1/$entry
        context=$(stat -c %C -- "$executable") || return 1
        IFS=: read -r _ _ type _ <<CONTEXT
$context
CONTEXT
        [ -n "$type" ] || return 1
        if [ "$type" = lib_t ]; then printf '%s\n' "$entry"; fi
    done
)
label_entrypoints() (
    for entry in $2; do
        executable=$canonical_bin/$1/$entry
        chcon -h -t bin_t -- "$executable" && sync "$executable" || return 1
    done
)
pointer_target() {
    if ! exists "$bin/$1"; then printf '%s\n' -; return; fi
    [ -L "$bin/$1" ] && readlink -- "$bin/$1"
}
pointer() (
    target=$(pointer_target "$1") || return 1
    [ "$target" = - ] || valid_release "$target" || return 1
    printf '%s\n' "$target"
)
has_rebind_condition() {
    awk -v expected="$rebind_condition" '
        /^\[/ {unit=($0 == "[Unit]")}
        unit && $0 == expected {n++}
        END {exit !(n == 1)}' "$1"
}
guarded_release() {
    # Generated namespace units always carry the gate (render injects it);
    # the legacy units must carry it in the release itself.
    if ns_fields default && [ "$n_kind" = legacy ] && [ "$n_status" = active ]; then
        has_rebind_condition "$bin/$1/$link" && has_rebind_condition "$bin/$1/$env_socket" || return 1
    fi
    awk '$0 == "[ ! -e /etc/systemd/system/.pi-hydra-rebind-closed ] || exit 1" {found=1} END {exit !found}' "$bin/$1/run-env"
}
rebind_phase=
rb_ns_flags=
load_rebind() {
    case $managed_format in
        hydra-install-v3-prepared|hydra-install-v4-prepared) rebind_phase=prepared;;
        hydra-install-v3-applied|hydra-install-v4-applied) rebind_phase=applied;;
        *) ! exists "$rebind_gate" && [ "$(cat "$bin/.managed")" = "$managed_format" ]; return;;
    esac
    ! exists "$bin/.transaction" && [ "$(stat -c %s -- "$bin/.managed")" -le 16384 ] || return 1
    if exists "$rebind_gate"; then private_file "$rebind_gate" || return 1; fi
    # Journal body: header fields, optional per-namespace flag lines
    # (v4 journals), then the before/after account bindings (two lines each).
    rb_ns_flags=
    rb_stage=header
    rb_ok=no
    while IFS= read -r rb_line <&3; do
        case $rb_stage in
            header)
                [ "$rb_line" = "$managed_format" ] || return 1
                rb_stage=fields;;
            fields)
                read -r rb_format rb_old rb_oldprev rb_new rb_newprev rb_bl rb_bs rb_al rb_as extra <<FIELDS
$rb_line
FIELDS
                if [ "$rb_format" = namespaces ]; then
                    rb_format=$rb_old; rb_old=$rb_oldprev; rb_oldprev=$rb_new
                    rb_new=$rb_newprev; rb_newprev=$rb_bl
                    [ -z "$rb_bs$rb_al$rb_as$extra" ] || return 1
                    rb_stage=nsflags
                else
                    [ -z "$extra" ] || return 1
                    rb_stage=before
                fi;;
            nsflags)
                case $rb_line in
                    'ns '*) rb_ns_flags="$rb_ns_flags${rb_line#ns }
";;
                    *) before_line=$rb_line; rb_stage=before_home;;
                esac;;
            before) before_line=$rb_line; rb_stage=before_home;;
            before_home) before_home=$rb_line; rb_stage=after;;
            after) after_line=$rb_line; rb_stage=after_home;;
            after_home) after_home=$rb_line; rb_stage=done; rb_ok=yes;;
            done) return 1;;
        esac
    done 3< "$bin/.managed"
    [ "$rb_ok" = yes ] || return 1
    case $rb_format in hydra-install-v2|hydra-install-v3|hydra-install-v4) :;; *) return 1;; esac
    if [ -z "$rb_ns_flags" ]; then
        for flag in "$rb_bl" "$rb_bs" "$rb_al" "$rb_as"; do case $flag in 0|1) :;; *) return 1;; esac; done
        rb_ns_flags="default $rb_bl $rb_bs $rb_al $rb_as"
    else
        while read -r f_name f_bl f_bs f_al f_as <&3; do
            [ -n "$f_name" ] || continue
            valid_label "$f_name" || return 1
            for flag in "$f_bl" "$f_bs" "$f_al" "$f_as"; do case $flag in 0|1) :;; *) return 1;; esac; done
        done 3<<EOF
$rb_ns_flags
EOF
    fi
    release_name "$rb_old" && release_name "$rb_new" && [ "$rb_old" != "$rb_new" ] || return 1
    if [ "$rb_oldprev" != - ]; then
        release_name "$rb_oldprev" && release_name "$rb_newprev" &&
            [ "$rb_oldprev" != "$rb_old" ] && [ "$rb_newprev" != "$rb_new" ] &&
            [ "$rb_oldprev" != "$rb_new" ] && [ "$rb_newprev" != "$rb_old" ] &&
            [ "$rb_oldprev" != "$rb_newprev" ] || return 1
    else
        [ "$rb_newprev" = - ] || return 1
    fi
    rb_before="$before_line
$before_home"
    rb_after="$after_line
$after_home"
    read -r rb_user _ <<BINDING
$rb_after
BINDING
    account_name "$rb_user" && [ "$rb_before" != "$rb_after" ] || return 1
    disk_current=$(pointer_target current) && disk_previous=$(pointer_target previous) || return 1
    if [ "$rebind_phase" = prepared ]; then
        { [ "$disk_current" = "$rb_old" ] || [ "$disk_current" = "$rb_new" ]; } &&
            { [ "$disk_previous" = "$rb_oldprev" ] || [ "$disk_previous" = "$rb_newprev" ]; } &&
            { [ "$run_binding" = "$rb_before" ] || [ "$run_binding" = "$rb_after" ]; } || return 1
        current=$rb_old; previous=$rb_oldprev; run_binding=$rb_before
    else
        [ "$disk_current" = "$rb_new" ] && [ "$disk_previous" = "$rb_newprev" ] &&
            [ "$run_binding" = "$rb_after" ] || return 1
        current=$rb_new; previous=$rb_newprev
    fi
    read -r run_name run_uid run_gid run_group extra <<BINDING
$run_binding
BINDING
    account_name "$run_name" && [ -z "$extra" ] && valid_release "$current" && guarded_release "$current" &&
        { [ "$previous" = - ] || valid_release "$previous"; }
}
if exists "$bin"; then
    root_dir "$bin" && private_file "$bin/.managed" ||
        fail 'Unmanaged or legacy Hydra installation. Back up the homes and consult installation.md; nothing was changed.'
    IFS= read -r managed_format < "$bin/.managed" || fail 'Invalid Hydra installation receipt.'
    case $managed_format in
        hydra-install-v1)
            receipt_account=managed
            ! exists "$bin/.run-account" || fail 'Unexpected execution account record; recover from a trusted backup.'
            [ -z "$selected" ] || fail 'This installation uses managed pi-hydra. Omit --user; changing the retained account in place is not supported.';;
        hydra-install-v2|hydra-install-v3|hydra-install-v3-prepared|hydra-install-v3-applied)
            receipt_account=custom
            private_file "$bin/.run-account" && read -r run_name run_uid run_gid run_group extra < "$bin/.run-account" &&
                account_name "$run_name" && [ -z "$extra" ] || fail 'Missing or invalid execution account record; recover from a trusted backup.'
            [ -z "$selected" ] || [ "$selected" = "$run_name" ] ||
                fail 'A different execution account is retained. Omit --user to reuse it; changing the account in place is not supported.'
            run_binding=$(cat "$bin/.run-account");;
        hydra-install-v4|hydra-install-v4-prepared|hydra-install-v4-applied)
            parse_namespaces || fail 'Missing or invalid namespace registry; recover from a trusted backup.'
            if [ "$receipt_account" = custom ]; then
                private_file "$bin/.run-account" && read -r run_name run_uid run_gid run_group extra < "$bin/.run-account" &&
                    account_name "$run_name" && [ -z "$extra" ] || fail 'Missing or invalid execution account record; recover from a trusted backup.'
                [ -z "$selected" ] || [ "$selected" = "$run_name" ] ||
                    fail 'A different execution account is retained. Omit --user to reuse the shared account; use rebind to change it for every namespace.'
                run_binding=$(cat "$bin/.run-account")
            else
                ! exists "$bin/.run-account" || fail 'Unexpected execution account record; recover from a trusted backup.'
                [ -z "$selected" ] || fail 'This installation uses managed pi-hydra for every namespace. Omit --user; changing the retained account in place is not supported.'
            fi;;
        *) fail 'Unrecognized Hydra installation receipt; nothing was changed.';;
    esac
    managed=yes
    load_rebind || fail 'Invalid Hydra account migration journal; recover from a trusted backup.'
    if [ -n "$rebind_phase" ]; then
        [ "$action" = rebind ] && [ "$rebind_user" = "$rb_user" ] ||
            fail 'Interrupted account migration. Rerun rebind with the previously selected account to recover.'
    else
        current=$(pointer current) && previous=$(pointer previous) || fail 'Invalid managed release pointer; recover from a trusted backup.'
    fi
    # Namespace registry: from .namespaces when present (v4, or an
    # interrupted migration that wrote it first), else the legacy install
    # is implicitly namespace "default" with its original paths.
    if [ "$managed_format" != hydra-install-v4 ] &&
       [ "$managed_format" != hydra-install-v4-prepared ] &&
       [ "$managed_format" != hydra-install-v4-applied ] && exists "$bin/.namespaces"; then
        parse_namespaces || fail 'Missing or invalid namespace registry; recover from a trusted backup.'
    fi
    if [ -z "$namespaces" ] && ! exists "$bin/.namespaces"; then
        private_file "$bin/.parent" ||
            fail 'Unmanaged or legacy Hydra installation. Back up the homes and consult installation.md; nothing was changed.'
        saved_parent=$(cat "$bin/.parent")
        if [ "$current" = - ]; then legacy_status=kept; else legacy_status=active; fi
        namespaces="default legacy $legacy_status ${saved_parent%% *} ${saved_parent##* }
"
        hex "${saved_parent%% *}" 64 && hex "${saved_parent##* }" 32 ||
            fail 'Invalid Hydra parent record; recover from a trusted backup.'
    fi
    # Every namespace's parent record must exist and match the registry.
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] || continue
        ns_units "$f_name" "$f_kind"
        if [ "$action" = unpair ] && [ "$f_name" = "$target_name" ] && [ "$f_status" = kept ] &&
           ! exists "$bin/$u_parent_meta"; then
            continue
        fi
        private_file "$bin/$u_parent_meta" || fail 'Missing or invalid Hydra parent record; recover from a trusted backup.'
        f_record=$(cat "$bin/$u_parent_meta")
        [ "${f_record%% *}" = "$f_parent" ] && [ "${f_record##* }" = "$f_slot" ] ||
            fail 'Hydra parent record does not match the namespace registry; recover from a trusted backup.'
    done 4<<EOF
$namespaces
EOF
else
    ! exists "$rebind_gate" || fail 'Hydra has a rebind gate but no managed state; recover from a trusted backup.'
    case $action in
        unpair|bonjour) fail 'Hydra is not installed; there is no namespace to change.';;
    esac
    run_name=$selected
    if [ -n "$run_name" ]; then receipt_account=custom; else receipt_account=managed; fi
    for dir in "$linkhome" "$workhome"; do
        ! exists "$dir" || fail 'Unmanaged or legacy Hydra home. Back it up and consult installation.md; nothing was changed.'
    done
fi

# Resolve the namespace this action operates on, applying the collision
# rules before anything is mutated.
same_parent_other_slot=no
if [ "$action" = pair ]; then
    match_name=
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] || continue
        if [ "$f_parent" = "$pair_parent" ] && [ "$f_slot" = "$pair_slot" ]; then
            match_name=$f_name
        elif [ "$f_parent" = "$pair_parent" ]; then
            same_parent_other_slot=yes
        fi
    done 4<<EOF
$namespaces
EOF
    derived_name=$(printf '%s' "$pair_parent" | cut -c1-8)
    if [ -n "$pair_name" ]; then
        target_name=$pair_name
        if [ -n "$match_name" ] && [ "$match_name" != "$target_name" ]; then
            fail "This parent and machine slot are already paired as namespace $match_name. Re-run with --name $match_name; retained state was not changed."
        fi
        if [ -z "$match_name" ] && ns_exists "$target_name"; then
            fail "Namespace $target_name is already paired to a different parent or machine slot. Choose another label with --name; retained state was not changed."
        fi
    elif [ -n "$match_name" ]; then
        target_name=$match_name
    else
        target_name=$derived_name
        if ns_exists "$target_name"; then
            fail "Derived namespace $target_name is already paired to a different parent or machine slot. Choose a label with --name; retained state was not changed."
        fi
    fi
    # An interrupted pair can leave the parent record (and state dir)
    # before the registry entry. Adopt it only for the same parent+slot.
    if [ -z "$match_name" ] && [ "$managed" = yes ] && [ "$target_name" != default ]; then
        if exists "$bin/.parent-$target_name"; then
            private_file "$bin/.parent-$target_name" ||
                fail "Namespace $target_name has an invalid retained parent record; nothing was changed."
            orphan_record=$(cat "$bin/.parent-$target_name")
            [ "${orphan_record%% *}" = "$pair_parent" ] && [ "${orphan_record##* }" = "$pair_slot" ] ||
                fail "Namespace $target_name is already paired to a different parent or machine slot. Choose another label with --name; retained state was not changed."
            namespaces="$namespaces$target_name named kept $pair_parent $pair_slot
"
            match_name=$target_name
        fi
    fi
    if [ -n "$match_name" ]; then
        target_existing=yes
        ns_fields "$target_name"
        target_kind=$n_kind; target_status=$n_status
    else
        target_existing=no; target_kind=named; target_status=
        if [ "$target_name" = default ] && [ "$managed" = yes ] && [ "$(ns_count)" != 0 ]; then
            fail 'Namespace default is reserved for the legacy install or a fresh install. Choose another label with --name; retained state was not changed.'
        fi
        if [ "$same_parent_other_slot" = yes ]; then
            printf '%s\n' 'Hydra: WARNING: this parent already has a namespace on this machine under a different machine slot.' >&2
            printf '%s\n' 'Hydra: WARNING: both namespaces share one execution account and home; each master sees the same files, processes and terminals.' >&2
        fi
    fi
    ns_units "$target_name" "$target_kind"
    target_state=$u_state target_link=$u_link target_sock=$u_sock target_env=$u_env
    target_socket=$u_socket target_boot_link=$u_boot_link target_boot_sock=$u_boot_sock
    target_parent_meta=$u_parent_meta target_submitted_meta=$u_submitted_meta
    if [ "$target_existing" = yes ]; then
        saved_parent=$(cat "$bin/$target_parent_meta")
    else
        saved_parent=$pairing
    fi
elif [ "$action" = unpair ] || [ "$action" = bonjour ]; then
    ns_fields "$target_name" ||
        fail "No Hydra namespace named $target_name. Known namespaces: $(ns_names)"
    target_kind=$n_kind; target_status=$n_status; target_existing=yes
    ns_units "$target_name" "$target_kind"
    target_state=$u_state target_link=$u_link target_sock=$u_sock target_env=$u_env
    target_socket=$u_socket target_boot_link=$u_boot_link target_boot_sock=$u_boot_sock
    target_parent_meta=$u_parent_meta target_submitted_meta=$u_submitted_meta
    if exists "$bin/$target_parent_meta"; then
        saved_parent=$(cat "$bin/$target_parent_meta")
    else
        saved_parent=
    fi
elif [ "$action" = uninstall ] && [ "$uninstall_all" = no ] && [ "$(ns_count)" -gt 1 ]; then
    fail "This machine has $(ns_count) Hydra namespaces ($(ns_names)). Plain uninstall would remove every master; use uninstall --all to confirm, or unpair --name LABEL to remove one."
fi

unit_file() {
    [ ! -L "$1" ] && [ -f "$1" ] && [ "$(stat -c '%u %a %h' -- "$1")" = "$root_uid 644 1" ]
}
owned_unit() (
    name=$1
    unit=$unitdir/$name
    ! exists "$unit" && return 0
    if [ "$canonical_bin" = "$bin" ]; then owned_link "$unit" "$bin/current/$name" || return 1; return 0; fi
    [ "$managed" = yes ] && unit_file "$unit" || return 1
    # A transaction interrupted between unit copies can leave either release's
    # fragment on disk. Accept only exact bytes from a trusted retained release.
    for source in "$bin"/release.??????????; do
        case ${source##*/release.} in *[!a-zA-Z0-9]*) continue;; esac
        root_dir "$source" && unit_file "$source/$name" && cmp -s -- "$source/$name" "$unit" && return 0
    done
    return 1
)
# Generated/template units are installer-owned files in the unit directory.
# Accept only exact renders from a trusted retained release, so an
# interrupted transaction can be recovered but foreign units are refused.
owned_generated() (
    name=$1
    unit=$unitdir/$name
    ! exists "$unit" && return 0
    [ "$managed" = yes ] && unit_file "$unit" || return 1
    for source in "$bin"/release.??????????; do
        case ${source##*/release.} in *[!a-zA-Z0-9]*) continue;; esac
        root_dir "$source" && unit_file "$source/$link" && unit_file "$source/$env_socket" &&
            unit_file "$source/$env_service" &&
            render_unit "${source##*/}" "$name" | cmp -s -- - "$unit" && return 0
    done
    return 1
)
# Operators may set per-namespace resource limits with drop-ins on the env
# service template. Only [Service] resource directives are accepted; any
# other drop-in content is a conflict, as before.
check_limit_dropins() (
    for cld_dir in "$unitdir/$env_service.d" "$unitdir"/pi-hydra-env-*@.service.d; do
        exists "$cld_dir" || continue
        cld_base=${cld_dir##*/}
        cld_unit=${cld_base%.d}
        # The drop-in must belong to a registered namespace.
        cld_ok=no
        while read -r f_name f_kind f_status f_parent f_slot <&4; do
            [ -n "$f_name" ] || continue
            ns_units "$f_name" "$f_kind"
            [ "$u_env" = "$cld_unit" ] && cld_ok=yes
        done 4<<EOF
$namespaces
EOF
        [ "$cld_ok" = yes ] && root_dir "$cld_dir" || return 1
        for cld_file in "$cld_dir"/*; do
            exists "$cld_file" || continue
            case ${cld_file##*/} in *.conf) :;; *) return 1;; esac
            unit_file "$cld_file" || return 1
            awk '
                /^[[:space:]]*([#;].*)?$/ { next }
                /^\[Service\]$/ { section = 1; next }
                /^(CPUQuota|CPUWeight|MemoryMax|MemoryHigh|TasksMax)=[0-9A-Za-z%.: \/-]+$/ { if (!section) bad = 1; next }
                { bad = 1 }
                END { exit bad }' "$cld_file" || return 1
        done
    done
)
check_units() (
    # Unit files this registry may own. Anything else Hydra-shaped in the
    # unit search paths is a conflict, including drop-ins and instances.
    allowed_units=
    instance_units=
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] || continue
        ns_units "$f_name" "$f_kind"
        if [ "$f_kind" = legacy ]; then
            allowed_units="$allowed_units $unit_names"
        else
            allowed_units="$allowed_units $link_template $u_sock $u_env"
            instance_units="$instance_units $u_link"
        fi
    done 4<<EOF
$namespaces
EOF
    paths=$(systemd-analyze unit-paths) || return 1
    cu_ifs=$IFS; IFS='
'
    for d in $paths; do
        IFS=$cu_ifs
        [ "${d#/}" != "$d" ] || return 1
        for entry in "$d"/pi-hydra* "$d"/pi-.service.d "$d"/pi-.socket.d; do
            exists "$entry" || continue
            [ "$d" = "$unitdir" ] || return 1
            base=${entry##*/}
            case " $allowed_units " in
                *" $base "*)
                    case $base in
                        "$link"|"$env_socket"|"$env_service") owned_unit "$base" || return 1;;
                        *) owned_generated "$base" || return 1;;
                    esac;;
                *)
                    # Resource-limit drop-in dirs are validated separately.
                    case $base in
                        "$env_service.d"|pi-hydra-env-*@.service.d) :;;
                        *) return 1;;
                    esac;;
            esac
        done
        for name in $allowed_units $instance_units; do
            for ext in wants requires upholds; do
                ! exists "$d/$name.$ext" || return 1
            done
            case $name in
                "$env_service"|pi-hydra-env-*@.service) :;;
                *) ! exists "$d/$name.d" || return 1;;
            esac
        done
        for dep in "$d"/*.wants "$d"/*.requires "$d"/*.upholds; do
            [ -d "$dep" ] || continue
            for candidate in "$dep"/pi-hydra*; do
                exists "$candidate" || continue
                cu_ok=no
                while read -r f_name f_kind f_status f_parent f_slot <&4; do
                    [ -n "$f_name" ] || continue
                    ns_units "$f_name" "$f_kind"
                    case $candidate in "$u_boot_link"|"$u_boot_sock") cu_ok=yes;; esac
                done 4<<EOF
$namespaces
EOF
                [ "$cu_ok" = yes ] || return 1
            done
        done
        IFS='
'
    done
    for dir in "${boot_link%/*}" "${boot_socket%/*}"; do
        if exists "$dir"; then root_dir "$dir" || return 1; fi
    done
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] || continue
        ns_units "$f_name" "$f_kind"
        if [ "$f_kind" = legacy ]; then
            owned_link "$u_boot_link" "$unitdir/$link" &&
                owned_link "$u_boot_sock" "$unitdir/$env_socket" || return 1
        else
            owned_link "$u_boot_link" "$unitdir/$link_template" &&
                owned_link "$u_boot_sock" "$unitdir/$u_sock" || return 1
        fi
    done 4<<EOF
$namespaces
EOF
)
check_units && check_limit_dropins || fail 'Conflicting Hydra unit, dependency or drop-in. Inspect the systemd unit search paths; nothing was changed.'
# Recorded unit checksums must match unless a transaction/journal is in
# flight (recovery below rewrites the registry).
if [ -z "$rebind_phase" ] && ! exists "$bin/.transaction"; then
    verify_unit_checksums || fail 'Hydra unit files do not match the namespace registry; nothing was changed.'
fi
# Global service/socket drop-ins can reset Conditions even when the unit
# fragment matches. Allow normal distro drop-ins, but not condition overrides.
check_rebind_dropins() (
    paths=$(systemd-analyze unit-paths) || return 1
    saved_ifs=$IFS; IFS='
'
    for d in $paths; do
        IFS=$saved_ifs
        for f in "$d"/service.d/*.conf "$d"/socket.d/*.conf; do
            exists "$f" || continue
            if [ -L "$f" ] && [ "$(readlink -e -- "$f")" = /dev/null ]; then continue; fi
            [ -f "$f" ] && awk '/^[[:space:]]*Condition/ {bad=1} END {exit bad}' "$f" || return 1
        done
        IFS='
'
    done
)
if [ "$action" = rebind ] && [ -z "$rebind_phase" ]; then
    command -v busctl >/dev/null || fail 'Changing the execution account requires systemd busctl.'
    check_rebind_dropins || fail 'A systemd service or socket drop-in can override the account migration gate.'
fi
# A loaded transient unit or stale manager configuration need not have an on-disk file.
# $1 is the unit, $2 the fragment file that may legitimately back it
# (the template for a namespace instance).
check_loaded() (
    output=$(systemctl show --property=LoadState --property=FragmentPath "$1") || case $output in *LoadState=not-found*) :;; *) return 1;; esac
    case "$output" in *LoadState=not-found*) return 0;; esac
    [ "$managed" = yes ] || return 1
    IFS='
'
    for line in $output; do
        case $line in
            "FragmentPath=$unitdir/$2"|"FragmentPath=$bin/current/$2"|"FragmentPath=$bin/"release.??????????"/$2"|\
            "FragmentPath=$canonical_bin/current/$2"|"FragmentPath=$canonical_bin/"release.??????????"/$2") return 0;;
        esac
    done
    return 1
)
check_loaded_all() {
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] || continue
        ns_units "$f_name" "$f_kind"
        if [ "$f_kind" = legacy ]; then
            check_loaded "$u_link" "$link" && check_loaded "$u_sock" "$env_socket" || return 1
        else
            check_loaded "$u_link" "$link_template" && check_loaded "$u_sock" "$u_sock" &&
                check_loaded "$u_env" "$u_env" || return 1
        fi
    done 4<<EOF
$namespaces
EOF
    # With no registry yet (fresh install), the legacy names must be free.
    if [ -z "$namespaces" ]; then
        check_loaded "$link" "$link" && check_loaded "$env_socket" "$env_socket" || return 1
    fi
}
check_loaded_all || fail 'The systemd manager already has a conflicting Hydra unit loaded.'

# Fresh accounts must be vacant in NSS. A reserved name from a partial managed
# install is accepted only with its exact local, locked, unprivileged profile.
account_id() (
    ac_user=$1 ac_home=$2 ac_kind=$3
    ac_entry=$(getent "$ac_kind" "$ac_user") || {
        ac_error=$?; [ "$ac_error" = 2 ] || return 1
        printf '%s\n' -; return
    }
    [ "$managed" = yes ] && [ "$ac_entry" = "$(getent -s files "$ac_kind" "$ac_user")" ] || return 1
    IFS=: read -r n pw number fourth gecos home shell <<ACCOUNT
$ac_entry
ACCOUNT
    [ "$n" = "$ac_user" ] || return 1
    case $number in ''|0|*[!0-9]*) return 1;; esac
    [ "$ac_entry" = "$(getent "$ac_kind" "$number")" ] || return 1
    [ "$(getent -s files "$ac_kind" | awk -F: -v id="$number" '$3 == id {n++} END {print n+0}')" = 1 ] || return 1
    case $ac_kind in
        group) [ -z "$fourth" ] || return 1;;
        passwd)
            [ "$gecos" = "$account_comment" ] && [ "$home" = "$ac_home" ] && [ "$shell" = "$nologin" ] || return 1
            [ "$fourth" = "$(account_id "$ac_user" "$ac_home" group)" ] && [ "$fourth" != - ] || return 1
            [ "$(id -G "$ac_user")" = "$fourth" ] || return 1
            [ "$(getent -s files passwd | awk -F: -v id="$fourth" '$4 == id {n++} END {print n+0}')" = 1 ] || return 1
            case $(getent -s files shadow "$ac_user" | awk -F: '{print $2}') in '!'|'!!'|'*') :;; *) return 1;; esac;;
    esac
    printf '%s\n' "$number"
)
# Require one local entry by both name and ID, and make sure NSS resolves
# both keys to it. An NSS name/ID alias must not select a different identity.
local_entry() (
    kind=$1 key=$2
    entries=$(getent -s files "$kind") || return 1
    entry=$(printf '%s\n' "$entries" | awk -F: -v key="$key" -v kind="$kind" '
        (kind == "passwd" ? $1 == key : ("x" $3) == ("x" key)) { entry=$0; n++ }
        END { if (n != 1) exit 1; print entry }') || return 1
    IFS=: read -r name _ number _ <<ENTRY
$entry
ENTRY
    account_name "$name" || return 1
    case $number in ''|0*|65535|*[!0-9]*) return 1;; esac
    [ "$number" -le 4294967294 ] 2>/dev/null || return 1
    printf '%s\n' "$entries" | awk -F: -v name="$name" -v id="$number" '
        $1 == name { names++ } $3 == id { ids++ }
        END { exit !(names == 1 && ids == 1) }' || return 1
    [ "$entry" = "$(getent "$kind" "$name")" ] && [ "$entry" = "$(getent "$kind" "$number")" ] || return 1
    printf '%s\n' "$entry"
)
execution_binding() (
    case $run_name in root|pi-hydra|pi-hydra-link) return 1;; esac
    pw=$(local_entry passwd "$run_name") || return 1
    IFS=: read -r _ _ uid gid _ home _ <<ENTRY
$pw
ENTRY
    group=$(local_entry group "$gid") || return 1
    case $home in /*) :;; *) return 1;; esac
    [ "$home" != / ] && [ "$home" = "$(readlink -e -- "$home")" ] && [ -d "$home" ] &&
        [ "$(stat -c %u -- "$home")" = "$uid" ] || return 1
    for reserved in "$bin" "$canonical_bin" "$linkhome" "$workhome" "$unitdir" "$rundir"; do
        # No alias to, descendant of, or ancestor containing managed state.
        case "$home/" in "$reserved/"*) return 1;; esac
        case "$reserved/" in "$home/"*) return 1;; esac
    done
    printf '%s %s %s %s\n%s\n' "$run_name" "$uid" "$gid" "${group%%:*}" "$home"
)
check_execution_account() {
    [ -n "$run_name" ] || return 0
    binding=$(execution_binding) ||
        fail 'Execution account must be a unique, local non-root user and group with an existing canonical home owned by the user. Check the retained account before retrying.'
    if [ "$managed" = yes ] && [ "$binding" != "$run_binding" ]; then
        fail 'Execution account, primary group or home changed; restore the retained binding before retrying.'
    fi
    run_binding=$binding
    read -r _ run_uid run_gid _ <<BINDING
$run_binding
BINDING
    [ "$run_uid" != "$link_uid" ] && [ "$run_gid" != "$link_gid" ] ||
        fail 'The execution account must not share the link service UID or primary GID.'
}
read_accounts() {
    link_gid=$(account_id pi-hydra-link "$linkhome" group) && link_uid=$(account_id pi-hydra-link "$linkhome" passwd) ||
        fail 'Reserved Hydra account/group is unmanaged or has changed; nothing was adopted.'
    work_gid=- work_uid=-
    if [ -z "$run_name" ]; then
        work_gid=$(account_id pi-hydra "$workhome" group) && work_uid=$(account_id pi-hydra "$workhome" passwd) ||
            fail 'Reserved Hydra account/group is unmanaged or has changed; nothing was adopted.'
    fi
    [ "$link_uid" = - ] || [ "$link_uid" != "$work_uid" ] || fail 'Hydra services must have separate users.'
    [ "$link_gid" = - ] || [ "$link_gid" != "$work_gid" ] || fail 'Hydra services must have separate groups.'
    account_ids="$link_uid $link_gid $work_uid $work_gid"
}
if [ -x /usr/sbin/nologin ]; then nologin=/usr/sbin/nologin
elif [ -x /sbin/nologin ]; then nologin=/sbin/nologin
else fail 'Required non-login shell not found.'; fi
read_accounts
check_execution_account
if [ -n "$run_name" ]; then
    case $action in
        pair|upgrade) custom_unit "$env_service" render >/dev/null || fail 'A selected account requires a matching newer Hydra archive.';;
    esac
fi
if exists "$bin/.accounts"; then
    private_file "$bin/.accounts" && [ "$(cat "$bin/.accounts")" = "$account_ids" ] || fail 'Hydra account IDs changed; retained homes were not touched.'
else
    [ "$current" = - ] && ! exists "$linkhome" && ! exists "$workhome" || fail 'Missing account ownership record; retained homes were not touched.'
fi
for dir in "$linkhome" "$workhome"; do
    if exists "$dir"; then
        if [ "$dir" = "$linkhome" ]; then ids="$link_uid $link_gid"; else ids="$work_uid $work_gid"; fi
        [ ! -L "$dir" ] && [ -d "$dir" ] && [ "$(stat -c '%u %g %a' -- "$dir")" = "$ids 700" ] || fail "Unsafe Hydra home: $dir"
    fi
done
# Namespace state dirs are 0700 link-account dirs inside the link home.
# Unknown entries there are refused: they may be another master's identity.
if [ -d "$linkhome" ]; then
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] || continue
        [ "$f_kind" = named ] || continue
        if exists "$linkhome/$f_name"; then
            [ ! -L "$linkhome/$f_name" ] && [ -d "$linkhome/$f_name" ] &&
                [ "$(stat -c '%u %g %a' -- "$linkhome/$f_name")" = "$link_uid $link_gid 700" ] ||
                fail "Unsafe Hydra namespace state directory: $linkhome/$f_name"
        fi
    done 4<<EOF
$namespaces
EOF
    for entry in "$linkhome"/* "$linkhome"/.[!.]*; do
        exists "$entry" || continue
        entry_name=${entry##*/}
        if [ -d "$entry" ] || [ -L "$entry" ]; then
            ns_fields "$entry_name" && [ "$n_kind" = named ] ||
                fail "Unmanaged directory in the Hydra link home: $entry; nothing was changed."
        else
            case $entry_name in
                parent|key|invite|peer|public|bonjour|.invite.claiming|.install-route-invite|.install.*)
                    ns_fields default && [ "$n_kind" = legacy ] ||
                        fail "Legacy Hydra state files remain without a legacy namespace; nothing was changed.";;
                *) fail "Unmanaged file in the Hydra link home: $entry; nothing was changed.";;
            esac
        fi
    done
fi
if [ "$link_uid" = - ] || { [ -z "$run_name" ] && [ "$work_uid" = - ]; }; then
    for cmd in groupadd useradd; do command -v "$cmd" >/dev/null || fail "Required command not found: $cmd"; done
fi
check_socket() {
    if exists "$1"; then
        [ "$managed" = yes ] && [ ! -L "$1" ] && [ -S "$1" ] &&
            [ "$(stat -c '%u %g %a' -- "$1")" = "$link_uid $link_gid 600" ] || fail 'Conflicting Unix socket at the Hydra path.'
    fi
}
while read -r f_name f_kind f_status f_parent f_slot <&4; do
    [ -n "$f_name" ] || continue
    ns_units "$f_name" "$f_kind"
    check_socket "$u_socket"
done 4<<EOF
$namespaces
EOF
if [ "$action" = pair ] && [ "$target_existing" = no ]; then
    ! exists "$target_socket" || fail 'Conflicting Unix socket at the Hydra path.'
fi

# All file operations inside a namespace state dir run as the link account.
link_file() {
    lf_state=$1 lf_op=$2
    runuser -u pi-hydra-link -- env -i PATH="$PATH" LC_ALL=C /bin/sh -eu -c '
        umask 077
        cd "$1"
        exists() { [ -e "$1" ] || [ -L "$1" ]; }
        private() {
            [ ! -L "$1" ] && [ -f "$1" ] && [ "$(stat -c "%u %a %h" -- "$1")" = "$(id -u) 600 1" ]
        }
        store() {
            tmp=$(mktemp .install.XXXXXXXXXX)
            trap '\''rm -f -- "$tmp"'\'' EXIT
            cat > "$tmp"
            sync "$tmp"
            mv -fT -- "$tmp" "$1"
            sync .
        }
        backup=.install-route-invite
        case "$2" in
            parent|invite|bonjour) store "$2";;
            bonjour-state)
                if exists bonjour; then
                    private bonjour || exit 1
                    case $(cat bonjour) in on|off) cat bonjour;; *) exit 1;; esac
                else
                    printf '%s\n' on
                fi;;
            backup)
                ! exists "$backup" || exit 1
                if exists invite; then
                    private invite && [ "$(stat -c %s -- invite)" = 64 ] || exit 1
                    store "$backup" < invite
                else
                    store "$backup" < /dev/null
                fi;;
            restore)
                # No snapshot means the old invitation was never touched.
                exists "$backup" || exit 0
                private "$backup" || exit 1
                case $(stat -c %s -- "$backup") in
                    64) store invite < "$backup";;
                    0) rm -f -- invite && sync .;;
                    *) exit 1;;
                esac;;
            clean)
                if exists "$backup"; then private "$backup" && rm -- "$backup" && sync .; fi;;
            list)
                for f in * .[!.]*; do
                    if exists "$f"; then printf "%s\n" "$f"; fi
                done;;
            delete-state)
                for f in parent key invite peer public bonjour .invite.claiming "$backup" .install.*; do
                    if exists "$f"; then
                        [ ! -d "$f" ] || exit 1
                        rm -- "$f" || exit 1
                    fi
                done
                sync .;;
            *) exit 1;;
        esac
    ' link-file "$lf_state" "$lf_op"
}
# An interrupted route switch can leave one of the two atomic renames
# outstanding. Only accept the exact pair recorded by the root journal.
txn_route_name= txn_route_original= txn_route_destination= txn_route_receipt=
if [ "$managed" = yes ] && exists "$bin/.transaction"; then
    private_file "$bin/.transaction" || fail 'Invalid maintenance record.'
    txn_first=$(head -n 1 "$bin/.transaction")
    case $txn_first in
        'v2 '*)
            while read -r t_tag t_name t_original t_destination t_receipt t_extra <&3; do
                if [ "$t_tag" = route ]; then
                    [ -z "$t_extra" ] && valid_label "$t_name" || fail 'Invalid route recovery record.'
                    txn_route_name=$t_name txn_route_original=$t_original
                    txn_route_destination=$t_destination txn_route_receipt=$t_receipt
                fi
            done 3< "$bin/.transaction";;
        *)
            read -r _ _ _ _ _ _ txn_route_original txn_route_destination txn_route_receipt extra < "$bin/.transaction" ||
                fail 'Invalid maintenance record.'
            if [ -n "$txn_route_original" ]; then
                [ -n "$txn_route_destination" ] && [ -z "$extra" ] || fail 'Invalid route recovery record.'
                txn_route_name=default
            fi;;
    esac
fi

# All lookups below a service-owned home run as that service account.
link_state() {
    # $1 state dir, $2 optional|required, $3 expected parent record,
    # $4 alternate record (route recovery), $5 submitted flag
    printf '%s\n' "$3" "$4" | runuser -u pi-hydra-link -- env -i PATH="$PATH" LC_ALL=C /bin/sh -eu -c '
        cd "$1"
        IFS= read -r expected
        IFS= read -r alternate
        check() {
            [ ! -L "$1" ] && [ -f "$1" ] && [ "$(stat -c "%u %a %h" -- "$1")" = "$(id -u) 600 1" ]
        }
        if [ -e parent ] || [ -L parent ]; then
            check parent || exit 1
            matches() { [ "$(stat -c %s -- parent)" -eq "$((${#1}+1))" ] && [ "$(cat parent)" = "$1" ]; }
            matches "$expected" || { [ -n "$alternate" ] && matches "$alternate"; } || exit 1
        else
            [ "$2" = optional ] && [ ! -e key ] && [ ! -L key ] && [ ! -e invite ] && [ ! -L invite ] || exit 1
        fi
        for f in key invite; do
            if [ -e "$f" ] || [ -L "$f" ]; then
                # The agent may consume invite during this inspection.
                if [ "$f" = key ]; then size=32; else size=64; fi
                if ! { check "$f" && [ "$(stat -c %s -- "$f" 2>/dev/null)" = "$size" ]; }; then
                    [ "$f" = invite ] && [ ! -e invite ] && [ ! -L invite ] || exit 1
                fi
            fi
        done
        if [ "$3" = 1 ] && [ ! -e invite ]; then check key; fi
        if [ -e bonjour ] || [ -L bonjour ]; then
            check bonjour || exit 1
            case $(cat bonjour) in on|off) :;; *) exit 1;; esac
        fi
    ' state "$1" "$2" "$5"
}
receipt=
submitted=0
while read -r f_name f_kind f_status f_parent f_slot <&4; do
    [ -n "$f_name" ] || continue
    ns_units "$f_name" "$f_kind"
    f_submitted=0 f_receipt=
    if exists "$bin/$u_submitted_meta"; then
        private_file "$bin/$u_submitted_meta" || fail 'Invalid enrollment receipt; recover from a trusted backup.'
        f_receipt=$(cat "$bin/$u_submitted_meta")
        [ "$f_receipt" = yes ] || hex "$f_receipt" 64 || fail 'Invalid enrolment receipt.'
        f_submitted=1
    fi
    if [ "$f_status" = active ] && [ "$current" != - ]; then
        [ -d "$u_state" ] && [ "$f_submitted" = 1 ] ||
            fail 'Active deployment is missing retained Hydra state.'
    fi
    if [ "$action" = pair ] && [ "$f_name" = "$target_name" ]; then
        receipt=$f_receipt; submitted=$f_submitted
    fi
    if [ -d "$u_state" ]; then
        f_record=$(cat "$bin/$u_parent_meta" 2>/dev/null || printf '%s' '')
        f_alternate=
        if [ "$f_name" = "$txn_route_name" ] && [ -n "$f_record" ]; then
            f_base=${f_record%% *}; f_slot=${f_record##* }
            case $f_record in
                "$f_base $txn_route_original $f_slot") f_alternate="$f_base $txn_route_destination $f_slot";;
                "$f_base $txn_route_destination $f_slot") f_alternate="$f_base $txn_route_original $f_slot";;
                *) fail 'Unexpected parent route during recovery.';;
            esac
        fi
        if [ "$f_submitted" = 0 ]; then f_mode=optional; else f_mode=required; fi
        # A kept namespace being unpaired may already be partly deleted.
        if [ "$action" = unpair ] && [ "$f_name" = "$target_name" ] && [ "$f_status" = kept ]; then
            :
        else
            link_state "$u_state" "$f_mode" "$f_record" "$f_alternate" "$f_submitted" ||
                fail 'Hydra parent or identity state is inconsistent; preserve the home and recover from backup.'
        fi
    elif [ "$managed" = yes ] && [ -d "$linkhome" ]; then
        # Missing state is only recoverable for the pair target (fresh or
        # interrupted creation) or a kept namespace being unpaired.
        if { [ "$action" = pair ] && [ "$f_name" = "$target_name" ]; } ||
           { [ "$action" = unpair ] && [ "$f_name" = "$target_name" ] && [ "$f_status" = kept ]; }; then
            :
        else
            fail 'Hydra namespace state is missing; preserve the home and recover from backup.'
        fi
    fi
done 4<<EOF
$namespaces
EOF
if [ "$current" != - ]; then
    [ -d "$linkhome" ] && { [ -n "$run_name" ] || [ -d "$workhome" ]; } ||
        fail 'Active deployment is missing retained Hydra state.'
fi

unit_state() {
    us=$(systemctl show --property=ActiveState --value "$1") || [ "$us" = inactive ] || return 1
    printf '%s\n' "$us"
}
active() { [ "$(unit_state "$1")" = active ]; }
active_flag() {
    case $(unit_state "$1") in
        active|activating|reloading) printf '%s\n' 1;;
        deactivating|inactive|failed) printf '%s\n' 0;;
        *) return 1;;
    esac
}
flag() { if exists "$1"; then printf '%s\n' 1; else printf '%s\n' 0; fi; }

set_pointer() (
    if [ "$2" = - ]; then
        rm -f -- "$bin/$1" && sync "$bin"
    else
        ptmp=$(mktemp -d "$bin/.stage.XXXXXXXXXX") || return 1
        ln -sT -- "$2" "$ptmp/pointer" && mv -fT -- "$ptmp/pointer" "$bin/$1" && sync "$bin" || return 1
        rm -d -- "$ptmp"
    fi
)
write_metadata() (
    mt=$(mktemp "$bin/.stage.XXXXXXXXXX") || return 1
    printf '%s\n' "$2" > "$mt" && sync "$mt" && mv -fT -- "$mt" "$bin/$1" && sync "$bin"
)
configure_link() {
    if [ "$3" = 1 ]; then
        exact_link "$1" "$2" && return 0
        ! exists "$1" || return 1
        if ! exists "${1%/*}"; then mkdir -m 755 -- "${1%/*}" && sync "${1%/*}/.." || return 1; fi
        ln -sT -- "$2" "$1" && sync "${1%/*}"
    else
        ! exists "$1" && return 0
        exact_link "$1" "$2" && rm -- "$1" && sync "${1%/*}"
    fi
}
configure_unit() (
    name=$1
    release=$2
    unit=$unitdir/$name
    if [ "$canonical_bin" = "$bin" ]; then
        enabled=0
        if [ "$release" != - ]; then enabled=1; fi
        configure_link "$unit" "$bin/current/$name" "$enabled" || return 1
        return 0
    fi
    # /var can mount after systemd starts loading units on OSTree. Keep these
    # fragments in /etc; the services themselves declare their mount needs.
    owned_unit "$name" || return 1
    if [ "$release" = - ]; then rm -f -- "$unit" && sync "$unitdir" || return 1; return 0; fi
    source=$bin/$release/$name
    if unit_file "$unit" && cmp -s -- "$source" "$unit"; then return 0; fi
    staged=$(mktemp "$unitdir/.pi-hydra-unit.XXXXXXXXXX") || return 1
    trap 'rm -f -- "$staged"' EXIT
    install -m 644 -- "$source" "$staged" && sync "$staged" && mv -fT -- "$staged" "$unit" && sync "$unitdir"
)
# Per-namespace boot/active flags: lines of "name bl bs al as".
prior_flags=
desired_flags=
snapshot_flags() {
    sf_out=
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] || continue
        ns_units "$f_name" "$f_kind"
        sf_bl=$(flag "$u_boot_link"); sf_bs=$(flag "$u_boot_sock")
        if [ "$f_status" = active ]; then
            sf_al=$(active_flag "$u_link") && sf_as=$(active_flag "$u_sock") || return 1
        else
            sf_al=0; sf_as=0
        fi
        sf_out="$sf_out$f_name $sf_bl $sf_bs $sf_al $sf_as
"
    done 4<<EOF
$namespaces
EOF
    printf '%s' "$sf_out"
}
flags_for() {
    f_bl=0 f_bs=0 f_al=0 f_as=0
    while read -r q_name q_bl q_bs q_al q_as <&3; do
        if [ "$q_name" = "$2" ]; then
            f_bl=$q_bl; f_bs=$q_bs; f_al=$q_al; f_as=$q_as
            return 0
        fi
    done 3<<EOF
$1
EOF
    return 1
}
# flags_work is the list being edited by set_flags.
flags_work=
set_flags() {
    sf_out= sf_found=no
    while read -r q_name q_bl q_bs q_al q_as <&3; do
        [ -n "$q_name" ] || continue
        if [ "$q_name" = "$1" ]; then
            sf_out="$sf_out$1 $2 $3 $4 $5
"; sf_found=yes
        else
            sf_out="$sf_out$q_name $q_bl $q_bs $q_al $q_as
"
        fi
    done 3<<EOF
$flags_work
EOF
    [ "$sf_found" = yes ] || sf_out="$sf_out$1 $2 $3 $4 $5
"
    flags_work=$sf_out
}
configure_generated() (
    name=$1
    release=$2
    unit=$unitdir/$name
    staged=$(mktemp "$unitdir/.pi-hydra-unit.XXXXXXXXXX") || return 1
    trap 'rm -f -- "$staged"' EXIT
    render_unit "$release" "$name" > "$staged" || return 1
    if unit_file "$unit" && cmp -s -- "$staged" "$unit"; then return 0; fi
    owned_generated "$name" || return 1
    chmod 644 -- "$staged" && sync "$staged" && mv -fT -- "$staged" "$unit" && sync "$unitdir"
)
remove_generated() {
    if exists "$unitdir/$1"; then
        owned_generated "$1" && rm -- "$unitdir/$1" && sync "$unitdir" || return 1
    fi
}
configure() {
    # Keep the transaction until every fragment is installed and the manager
    # has reloaded. Recovery rewinds both the release pointers and the units.
    # The desired unit set comes from the registry statuses; boot flags from
    # $desired_flags. Namespaces not being changed keep their units and
    # running links; regenerated fragments are byte-identical for them.
    set_pointer current "$1" && set_pointer previous "$2" || return 1
    cfg_legacy_active=no cfg_named_active=no
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] || continue
        if [ "$f_status" = active ]; then
            if [ "$f_kind" = legacy ]; then cfg_legacy_active=yes; else cfg_named_active=yes; fi
        fi
    done 4<<EOF
$namespaces
EOF
    if [ "$cfg_legacy_active" = yes ] && [ "$1" != - ]; then
        for cu in $unit_names; do configure_unit "$cu" "$1" || return 1; done
    else
        for cu in $unit_names; do configure_unit "$cu" - || return 1; done
    fi
    if [ "$cfg_named_active" = yes ] && [ "$1" != - ]; then
        configure_generated "$link_template" "$1" || return 1
    else
        remove_generated "$link_template" || return 1
    fi
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] || continue
        ns_units "$f_name" "$f_kind"
        if [ "$f_kind" = named ]; then
            if [ "$f_status" = active ] && [ "$1" != - ]; then
                configure_generated "$u_sock" "$1" && configure_generated "$u_env" "$1" || return 1
            else
                remove_generated "$u_sock" && remove_generated "$u_env" || return 1
            fi
        fi
        flags_for "$desired_flags" "$f_name"
        if [ "$f_status" != active ] || [ "$1" = - ]; then f_bl=0; f_bs=0; fi
        if [ "$f_kind" = legacy ]; then
            configure_link "$u_boot_link" "$unitdir/$link" "$f_bl" &&
                configure_link "$u_boot_sock" "$unitdir/$env_socket" "$f_bs" || return 1
        else
            configure_link "$u_boot_link" "$unitdir/$link_template" "$f_bl" &&
                configure_link "$u_boot_sock" "$unitdir/$u_sock" "$f_bs" || return 1
        fi
    done 4<<EOF
$namespaces
EOF
    systemctl daemon-reload
}
stop_namespaces() {
    for su_name in $1; do
        ns_fields "$su_name" || continue
        ns_units "$su_name" "$n_kind"
        for su in "$u_link" "$u_sock"; do
            case $(unit_state "$su") in
                active|activating|reloading|deactivating) systemctl stop "$su" || return 1;;
                inactive|failed) :;;
                *) return 1;;
            esac
        done
    done
}
start_namespaces() {
    # $1 names, $2 flags list
    st_any=no
    for st_name in $1; do
        ns_fields "$st_name" || continue
        ns_units "$st_name" "$n_kind"
        flags_for "$2" "$st_name"
        if [ "$f_as" = 1 ]; then systemctl start "$u_sock" || return 1; st_any=yes; fi
    done
    for st_name in $1; do
        ns_fields "$st_name" || continue
        ns_units "$st_name" "$n_kind"
        flags_for "$2" "$st_name"
        if [ "$f_al" = 1 ]; then systemctl start "$u_link" || return 1; st_any=yes; fi
    done
    if [ "$st_any" = yes ]; then sleep 2 || return 1; fi
    for st_name in $1; do
        ns_fields "$st_name" || continue
        ns_units "$st_name" "$n_kind"
        flags_for "$2" "$st_name"
        if [ "$f_al" = 1 ]; then active "$u_link" || return 1; fi
        if [ "$f_as" = 1 ]; then active "$u_sock" || return 1; fi
    done
}
clear_transaction() { rm -- "$bin/.transaction" && sync "$bin"; }
# write_transaction OLD OLDPREV PRIOR_NAMESPACES PRIOR_FLAGS ROUTE_LINE PAIR_TARGET_LINE AFFECTED_NAMES
write_transaction() {
    wt_content="v2 $1 $2"
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] || continue
        flags_for "$4" "$f_name"
        wt_content="$wt_content
ns $f_name $f_kind $f_status $f_parent $f_slot $f_bl $f_bs $f_al $f_as"
    done 4<<EOF
$3
EOF
    if [ -n "$5" ]; then wt_content="$wt_content
$5"; fi
    if [ -n "$6" ]; then wt_content="$wt_content
$6"; fi
    if [ -n "$7" ]; then wt_content="$wt_content
affected $7"; fi
    write_metadata .transaction "$wt_content"
}
restore() (
    private_file "$bin/.transaction" || return 1
    txn_first=$(head -n 1 "$bin/.transaction") || return 1
    route_name= route_original= route_destination= route_receipt=
    pair_target_line=
    affected_names=
    case $txn_first in
        'v2 '*)
            read -r _ old oldprev extra <<TXN
$txn_first
TXN
            [ -z "$extra" ] || return 1
            prior_namespaces= prior_flags=
            while read -r t_tag t_name t_kind t_status t_parent t_slot t_bl t_bs t_al t_as t_extra <&3; do
                case $t_tag in
                    v2) :;;
                    ns)
                        [ -z "$t_extra" ] && valid_label "$t_name" || return 1
                        case $t_kind in legacy|named) :;; *) return 1;; esac
                        case $t_status in active|kept) :;; *) return 1;; esac
                        hex "$t_parent" 64 && hex "$t_slot" 32 || return 1
                        case $t_bl$t_bs$t_al$t_as in [01][01][01][01]) :;; *) return 1;; esac
                        prior_namespaces="$prior_namespaces$t_name $t_kind $t_status $t_parent $t_slot
"
                        prior_flags="$prior_flags$t_name $t_bl $t_bs $t_al $t_as
";;
                    route)
                        route_name=$t_name route_original=$t_kind
                        route_destination=$t_status route_receipt=$t_parent
                        [ -z "$t_slot$t_bl" ] || return 1;;
                    pair-target)
                        pair_target_line="$t_name $t_kind $t_status $t_parent"
                        [ -z "$t_slot$t_bl" ] || return 1;;
                    affected)
                        affected_names="$t_name $t_kind $t_status $t_parent $t_slot $t_bl $t_bs $t_al $t_as $t_extra"
                        affected_names=$(printf '%s' "$affected_names" | awk '{for (i=1;i<=NF;i++) printf "%s%s", (i>1?" ":""), $i}');;
                    *) return 1;;
                esac
            done 3< "$bin/.transaction";;
        *)
            read -r old oldprev bl bs al as route_original route_destination route_receipt extra < "$bin/.transaction" || return 1
            [ -z "$extra" ] || return 1
            case $bl$bs$al$as in [01][01][01][01]) :;; *) return 1;; esac
            if [ "$old" = - ]; then legacy_status=kept; else legacy_status=active; fi
            prior_namespaces=
            while read -r f_name f_kind f_status f_parent f_slot <&4; do
                [ -n "$f_name" ] || continue
                if [ "$f_kind" = legacy ]; then f_status=$legacy_status; fi
                prior_namespaces="$prior_namespaces$f_name $f_kind $f_status $f_parent $f_slot
"
            done 4<<EOF
$namespaces
EOF
            prior_flags="default $bl $bs $al $as
"
            affected_names=default
            if [ -n "$route_original" ]; then route_name=default; fi;;
    esac
    [ "$old" = - ] || valid_release "$old" || return 1
    [ "$oldprev" = - ] || valid_release "$oldprev" || return 1
    if ! { labels=$(entrypoint_labels "$old") && label_entrypoints "$old" "$labels"; }; then
        printf '%s\n' 'Hydra: could not repair SELinux labels on the previous release during recovery.' >&2
    fi
    # Stop only the namespaces the interrupted action affected; other
    # masters' links keep running through recovery.
    if [ -z "$affected_names" ]; then
        saved_namespaces=$namespaces
        namespaces=$prior_namespaces
        affected_names=$(ns_names)
        namespaces=$saved_namespaces
    fi
    stop_namespaces "$affected_names" || return 1
    if [ -n "$route_name" ]; then
        [ -n "$route_destination" ] && { [ "$route_receipt" = yes ] || hex "$route_receipt" 64; } || return 1
        ns_fields "$route_name" || return 1
        ns_units "$route_name" "$n_kind"
        route_record=$(cat "$bin/$u_parent_meta") || return 1
        prior_record="${route_record%% *} $route_original ${route_record##* }"
        printf '%s\n' "$prior_record" | link_file "$u_state" parent || return 1
        write_metadata "$u_parent_meta" "$prior_record" &&
            write_metadata "$u_submitted_meta" "$route_receipt" &&
            link_file "$u_state" restore || return 1
    fi
    namespaces=$prior_namespaces
    if [ -n "$pair_target_line" ]; then
        read -r pt_name pt_kind pt_parent pt_slot <<PT
$pair_target_line
PT
        if ! ns_exists "$pt_name"; then
            # A failed new pairing leaves a kept namespace: identity is
            # retained for retry, units are removed, others untouched.
            namespaces="$namespaces$pt_name $pt_kind kept $pt_parent $pt_slot
"
        fi
    fi
    desired_flags=$prior_flags
    configure "$old" "$oldprev" || return 1
    start_namespaces "$affected_names" "$prior_flags" || return 1
    if exists "$bin/.namespaces" || [ "$managed_format" = hydra-install-v4 ]; then
        write_namespaces || return 1
    fi
    clear_transaction || return 1
    if [ -n "$route_name" ]; then
        ns_fields "$route_name" && ns_units "$route_name" "$n_kind" &&
            link_file "$u_state" clean
    fi
)
# Check jobs first: a queued service can become active before we inspect units.
# Once the link and its socket are both closed there can be no new accepted job.
rebind_idle() {
    jobs=$(systemctl list-jobs --no-legend --no-pager) || return 2
    queued=$(printf '%s\n' "$jobs" | awk '$2 ~ /^pi-hydra(@.*)?[.]service$/ || $2 ~ /^pi-hydra-env(-.*)?[.]socket$/ || $2 ~ /^pi-hydra-env(-.*)?@.*[.]service$/ {n++} END {print n+0}') || return 2
    [ "$queued" = 0 ] || return 1
    if active_channels; then return 1; else [ "$?" = 1 ] || return 2; fi
}
require_rebind_idle() {
    if rebind_idle; then return 0; else
        case $? in
            1) fail 'Close active Hydra sessions and kept terminals before changing the execution account.';;
            *) fail 'Could not inspect active or queued pi-env services.';;
        esac
    fi
}
rebind_binding_matches() (
    run_name=$1
    live_binding=$(execution_binding) && [ "$live_binding" = "$2" ]
)
rebind_units_match() (
    rum_legacy=no rum_named=no
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] || continue
        [ "$f_status" = active ] || continue
        if [ "$f_kind" = legacy ]; then rum_legacy=yes; else rum_named=yes; fi
    done 4<<EOF
$namespaces
EOF
    if [ "$rum_legacy" = yes ]; then
        for unit in $unit_names; do
            if [ "$canonical_bin" = "$bin" ]; then
                exact_link "$unitdir/$unit" "$bin/current/$unit" && cmp -s -- "$unitdir/$unit" "$bin/$1/$unit" || return 1
            else
                unit_file "$unitdir/$unit" && cmp -s -- "$unitdir/$unit" "$bin/$1/$unit" || return 1
            fi
        done
    else
        for unit in $unit_names; do ! exists "$unitdir/$unit" || return 1; done
    fi
    if [ "$rum_named" = yes ]; then
        unit_file "$unitdir/$link_template" &&
            render_unit "$1" "$link_template" | cmp -s -- - "$unitdir/$link_template" || return 1
        while read -r f_name f_kind f_status f_parent f_slot <&4; do
            [ -n "$f_name" ] && [ "$f_kind" = named ] && [ "$f_status" = active ] || continue
            ns_units "$f_name" "$f_kind"
            unit_file "$unitdir/$u_sock" && render_unit "$1" "$u_sock" | cmp -s -- - "$unitdir/$u_sock" &&
                unit_file "$unitdir/$u_env" && render_unit "$1" "$u_env" | cmp -s -- - "$unitdir/$u_env" || return 1
        done 4<<EOF
$namespaces
EOF
    else
        ! exists "$unitdir/$link_template" || return 1
    fi
)
# systemd D-Bus object path escaping for the unit names we generate
# (letters, digits, '-', '.', '@', '_').
unit_object() {
    uo_rest=$1 uo_out=
    while [ -n "$uo_rest" ]; do
        uo_char=${uo_rest%"${uo_rest#?}"}
        uo_rest=${uo_rest#?}
        case $uo_char in
            [a-zA-Z0-9]) uo_out="$uo_out$uo_char";;
            -) uo_out="${uo_out}_2d";;
            .) uo_out="${uo_out}_2e";;
            @) uo_out="${uo_out}_40";;
            _) uo_out="${uo_out}_5f";;
            *) return 1;;
        esac
    done
    printf '%s\n' "/org/freedesktop/systemd1/unit/$uo_out"
}
rebind_gate_effective() (
    rge_units=
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] && [ "$f_status" = active ] || continue
        ns_units "$f_name" "$f_kind"
        rge_units="$rge_units $u_link $u_sock"
    done 4<<EOF
$namespaces
EOF
    for unit in $rge_units; do
        object=$(unit_object "$unit") || return 1
        # A stopped, unreferenced unit can disappear between these calls.
        # Retry loading it, but never proceed without seeing the condition.
        conditions=
        for attempt in 1 2 3; do
            [ "$(systemctl show --property=LoadState --value "$unit")" = loaded ] || continue
            if conditions=$(timeout -k 2 10 busctl --system get-property org.freedesktop.systemd1 "$object" \
                org.freedesktop.systemd1.Unit Conditions 2>/dev/null); then break; fi
            conditions=
        done
        printf '%s\n' "$conditions" | awk -v gate="$rebind_gate" '
            $1 == "a(sbbsi)" && index($0, " \"ConditionPathExists\" false true \"" gate "\" ") {found=1}
            END {exit !found}' || return 1
    done
)
close_rebind_gate() (
    if ! exists "$rebind_gate"; then
        pending=$(mktemp "$unitdir/.rebind-gate.XXXXXXXXXX") || return 1
        trap 'rm -f -- "$pending"' EXIT
        printf '%s\n' closed > "$pending" && sync "$pending" && mv -fT -- "$pending" "$rebind_gate" || return 1
    fi
    private_file "$rebind_gate" && sync "$unitdir"
)
open_rebind_gate() {
    if exists "$rebind_gate"; then
        private_file "$rebind_gate" && rm -- "$rebind_gate" || return 1
    fi
    sync "$unitdir"
}
stop_for_rebind() {
    # Stop even apparently inactive units to cancel a start already queued
    # before the gate was closed. Do not stop any accepted pi-env unit.
    sfr_units=
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] && [ "$f_status" = active ] || continue
        ns_units "$f_name" "$f_kind"
        sfr_units="$sfr_units $u_link $u_sock"
    done 4<<EOF
$namespaces
EOF
    if [ -n "$sfr_units" ]; then
        # shellcheck disable=SC2086
        systemctl stop $sfr_units || return 1
    fi
    for service in $sfr_units; do
        case $(unit_state "$service") in inactive|failed) :;; *) return 1;; esac
    done
}
restore_rebind() (
    binding=$(cat "$bin/.run-account") && disk_current=$(pointer_target current) &&
        disk_previous=$(pointer_target previous) || return 1
    read -r old_user _ <<BINDING
$rb_before
BINDING
    rebind_binding_matches "$old_user" "$rb_before" || return 1
    if [ "$binding" != "$rb_before" ] || [ "$disk_current" != "$rb_old" ] || [ "$disk_previous" != "$rb_oldprev" ] ||
        ! rebind_units_match "$rb_old"; then
        # A mixed installation is reachable only after the gate was made
        # durable, with both old and new unit sets containing its condition.
        desired_flags=$rb_ns_flags
        private_file "$rebind_gate" && stop_for_rebind && rebind_idle &&
            write_metadata .run-account "$rb_before" && configure "$rb_old" "$rb_oldprev" || return 1
    fi
    # Even matching bytes can be left by interrupted recovery before reload
    # or fsync. Never open admission against a stale loaded configuration.
    rebind_units_match "$rb_old" && sync "$bin" "$unitdir" && systemctl daemon-reload &&
        open_rebind_gate && start_namespaces "$(ns_names)" "$rb_ns_flags" &&
        discard_rebind_releases "$rb_new" "$rb_newprev" || return 1
    if exists "$bin/.namespaces"; then write_namespaces || return 1; fi
    write_metadata .managed "$rb_format"
)
finish_rebind() (
    # The commit must be durable before accepting new work, including on a
    # retry after the rename of the journal but before the directory sync.
    # The units now describe the committed account. Do not make reopening
    # admission depend on querying a stopped unit that systemd may unload.
    rebind_binding_matches "$rb_user" "$rb_after" && rebind_units_match "$rb_new" &&
        sync "$bin" "$unitdir" && systemctl daemon-reload && open_rebind_gate &&
        start_namespaces "$(ns_names)" "$rb_ns_flags" || return 1
    # Rebind is machine-wide; record the namespace registry and v4 receipt.
    write_namespaces && write_metadata .managed hydra-install-v4
)
transaction=no
rebind_pending=no
init_dir=
cleanup() {
    status=$?
    trap - EXIT HUP INT TERM
    if [ "$transaction" = yes ] && exists "$bin/.transaction"; then
        printf '%s\n' 'Hydra: activation failed; restoring the previous deployment.' >&2
        if ! restore; then printf '%s\n' 'Hydra: automatic recovery incomplete. Retry maintenance with the verified installer.' >&2; status=1; fi
    fi
    if [ "$rebind_pending" = yes ] && IFS= read -r phase < "$bin/.managed" && { [ "$phase" = hydra-install-v3-prepared ] || [ "$phase" = hydra-install-v4-prepared ]; }; then
        printf '%s\n' 'Hydra: account migration interrupted before activation; restoring the previous binding.' >&2
        if ! restore_rebind; then printf '%s\n' 'Hydra: could not restore the binding. Retry the same rebind command to recover.' >&2; status=1; fi
    fi
    if [ -n "$init_dir" ] && [ -d "$init_dir" ]; then
        rm -f -- "$init_dir"/.managed "$init_dir"/.namespaces "$init_dir"/.parent-* "$init_dir"/.run-account
        rm -d -- "$init_dir"
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

if exists "$bin/.transaction"; then
    [ "$action" != rebind ] || fail 'Recover the previous Hydra maintenance operation before changing accounts.'
    printf '%s\n' 'Hydra: recovering interrupted maintenance.' >&2
    restore || fail 'Could not restore the previous deployment; the recovery record was kept.'
    current=$(pointer current) && previous=$(pointer previous) || fail 'Invalid recovered release pointer.'
    if exists "$bin/.namespaces"; then
        parse_namespaces || fail 'Missing or invalid namespace registry; recover from a trusted backup.'
    fi
    if [ "$action" = pair ]; then
        if ns_fields "$target_name"; then
            target_kind=$n_kind; target_status=$n_status; target_existing=yes
            ns_units "$target_name" "$target_kind"
            target_state=$u_state target_link=$u_link target_sock=$u_sock target_env=$u_env
            target_socket=$u_socket target_boot_link=$u_boot_link target_boot_sock=$u_boot_sock
            target_parent_meta=$u_parent_meta target_submitted_meta=$u_submitted_meta
            saved_parent=$(cat "$bin/$target_parent_meta")
            receipt=; submitted=0
            if exists "$bin/$target_submitted_meta"; then
                receipt=$(cat "$bin/$target_submitted_meta"); submitted=1
            fi
        fi
    fi
fi
route_change=
if [ "$action" = pair ] && [ "$managed" = yes ] && [ "$target_existing" = yes ] && [ "$pairing" != "$saved_parent" ]; then
    # Discard any snapshot left after a committed transaction. Do not copy
    # invitation bytes outside the service account's private home.
    if [ -d "$target_state" ]; then
        link_file "$target_state" clean || fail 'Could not clear the previous route recovery snapshot.'
    fi
    [ -n "$receipt" ] && [ "$fingerprint" != "$receipt" ] || fail 'Changing the route requires a fresh invitation for this parent and slot.'
    old_route=${saved_parent#* }; old_route=${old_route% *}
    new_route=${pairing#* }; new_route=${new_route% *}
    route_change="route $target_name $old_route $new_route $receipt"
fi

same_bundle() {
    [ "$current" != - ] || return 1
    for sb in $release_files; do
        if [ -n "$run_name" ] && [ "$sb" = "$env_service" ]; then
            custom_unit "$sb" render | cmp -s -- - "$bin/$current/$sb" || return 1
        else
            cmp -s -- "$sb" "$bin/$current/$sb" || return 1
        fi
    done
    if exists "$link_template"; then
        [ -f "$bin/$current/$link_template" ] && cmp -s -- "$link_template" "$bin/$current/$link_template" || return 1
    fi
}
create_account() {
    if [ "$3" = - ]; then groupadd --system "$1"; fi
    if [ "$4" = - ]; then
        useradd --system --no-create-home --no-user-group --no-log-init \
            --gid "$1" --home-dir "$2" --shell "$nologin" --comment "$account_comment" "$1"
    fi
}
create_home() (
    # No half-created home with the wrong owner becomes visible after a kill.
    hd=$(mktemp -d "$vardir/.pi-hydra.XXXXXXXXXX") || return 1
    trap 'rm -d -- "$hd/home" "$hd" 2>/dev/null || :' EXIT
    install -d -m 700 -o "$2" -g "$2" -- "$hd/home" && sync "$hd/home" "$hd" &&
        ! exists "$1" && mv -T -- "$hd/home" "$1" && sync "$vardir" "${1%/*}"
)
link_exists() {
    # $1 state dir, $2 file. Return 1 only for absence. A failed runuser
    # cannot stand in for admission.
    le=$(runuser -u pi-hydra-link -- env -i PATH="$PATH" /bin/sh -eu -c '
        cd "$1"
        if [ -e "$2" ] || [ -L "$2" ]; then printf present; else printf absent; fi
    ' check "$1" "$2") || return 2
    case $le in present) return 0;; absent) return 1;; *) return 2;; esac
}
make_release() (
    newdir=$(mktemp -d "$bin/release.XXXXXXXXXX") || return 1
    for f in $release_files; do
        case $f in pi-env|pi-roam-hydra|run-env) mode=755;; *) mode=644;; esac
        if [ -n "$run_name" ] && [ "$f" = "$env_service" ]; then
            custom_unit "$f" render > "$newdir/$f" && chmod "$mode" -- "$newdir/$f" || return 1
        else
            install -m "$mode" -- "$f" "$newdir/$f" || return 1
        fi
        sync "$newdir/$f" || return 1
    done
    if exists "$link_template"; then
        install -m 644 -- "$link_template" "$newdir/$link_template" && sync "$newdir/$link_template" || return 1
    fi
    chmod 755 -- "$newdir" && sync "$newdir" "$bin" && printf '%s\n' "${newdir##*/}"
)
prune_releases() (
    for stale in "$bin"/release.??????????; do
        name=${stale##*/}
        [ "$name" != "$1" ] && [ "$name" != "$2" ] && root_dir "$stale" || continue
        for f in $release_files "$link_template"; do rm -f -- "$stale/$f" || return 1; done
        rm -d -- "$stale" || return 1
    done
    sync "$bin"
)
active_channels() {
    # $1 optional unit pattern for one namespace; default is every namespace.
    channels=$(systemctl list-units --plain --no-legend --no-pager --state=active,activating,reloading,deactivating "${1:-pi-hydra-env*@*.service}") || return 2
    [ -n "$channels" ]
}
require_idle_channels() {
    if active_channels "$1"; then fail 'Stop or close active Hydra sessions and kept terminals before uninstalling.'
    else [ "$?" = 1 ] || fail 'Could not inspect active pi-env services.'; fi
}
# Env instance pattern for one namespace.
ns_channel_pattern() {
    if [ "$2" = legacy ]; then printf '%s\n' 'pi-hydra-env@*.service'
    else printf '%s\n' "pi-hydra-env-$1@*.service"; fi
}

rebind_release_name() (
    # Record staging names before creating them. mkdir below still claims
    # each directory exclusively under the trusted installer lock.
    suffix=$(od -An -v -tx1 -N5 -- /dev/urandom | awk '{for (i=1; i<=NF; i++) printf "%s", $i} END {print ""}') || return 1
    hex "$suffix" 10 && ! exists "$bin/release.$suffix" && printf 'release.%s\n' "$suffix"
)
clone_for_rebind() (
    [ "$1" != - ] || { [ "$2" = - ]; return; }
    valid_release "$1" && release_name "$2" || return 1
    source=$bin/$1
    staged=$bin/$2
    mkdir -m 700 -- "$staged" || return 1
    read -r to_user to_uid to_gid _ <<BINDING
$rb_after
BINDING
    for f in $release_files; do
        case $f in pi-env|pi-roam-hydra|run-env) mode=755;; *) mode=644;; esac
        if [ "$f" = "$env_service" ]; then
            custom_unit "$source/$f" retarget "$to_user" "$to_uid" "$to_gid" > "$staged/$f" &&
                chmod "$mode" -- "$staged/$f" || return 1
        elif [ -e "$selinux_enforce" ]; then
            install --preserve-context -m "$mode" -- "$source/$f" "$staged/$f" || return 1
        else
            install -m "$mode" -- "$source/$f" "$staged/$f" || return 1
        fi
        if [ "$f" = "$link" ] || [ "$f" = "$env_socket" ]; then
            # A retained binary can predate the gate. Its staged unit must
            # still support account migrations after a binary rollback.
            if ! has_rebind_condition "$staged/$f"; then
                awk -v gate="$rebind_condition" '
                    {print}
                    $0 == "[Unit]" {print gate; n++}
                    END {exit !(n == 1)}' "$source/$f" > "$staged/$f" || return 1
            fi
            has_rebind_condition "$staged/$f" || return 1
        fi
        sync "$staged/$f" || return 1
    done
    if exists "$source/$link_template"; then
        if [ -e "$selinux_enforce" ]; then
            install --preserve-context -m 644 -- "$source/$link_template" "$staged/$link_template" || return 1
        else
            install -m 644 -- "$source/$link_template" "$staged/$link_template" || return 1
        fi
        sync "$staged/$link_template" || return 1
    fi
    chmod 755 -- "$staged" && sync "$staged" "$bin" || return 1
    run_name=$to_user; run_uid=$to_uid; run_gid=$to_gid
    valid_release "$2" && labels=$(entrypoint_labels "$2") && label_entrypoints "$2" "$labels"
)
discard_rebind_releases() (
    for copy in "$@"; do
        [ "$copy" != - ] || continue
        release_name "$copy" || return 1
        exists "$bin/$copy" || continue
        root_dir "$bin/$copy" || return 1
        for f in $release_files "$link_template"; do rm -f -- "$bin/$copy/$f" || return 1; done
        rmdir -- "$bin/$copy" || return 1
    done
    sync "$bin"
)
if [ "$action" = rebind ]; then
    if [ "$rebind_phase" = prepared ]; then
        restore_rebind || fail 'Could not recover the old binding; the migration journal was kept.'
        fail 'Restored the old binding after an interrupted migration. Rerun rebind to apply the change.'
    fi
    if [ "$rebind_phase" = applied ]; then
        finish_rebind || fail 'The new binding is committed. Rerun the same rebind command to finish activation.'
        prune_releases "$rb_new" "$rb_newprev" || printf '%s\n' 'Hydra: unused release files remain; inspect the installation directory.' >&2
        printf '%s\n' "Hydra execution account changed for every namespace ($(ns_names)); pairing and both homes were retained."
        exit 0
    fi
    [ "$managed" = yes ] && [ -n "$run_name" ] && [ "$current" != - ] ||
        fail 'Rebind requires an installed Hydra deployment using an existing local execution account.'
    if [ "$rebind_user" = "$run_name" ]; then printf '%s\n' 'Hydra already uses that execution account.'; exit 0; fi
    guarded_release "$current" && rebind_units_match "$current" ||
        fail 'Upgrade Hydra from this verified bundle before changing accounts.'
    rebind_gate_effective || fail 'The loaded Hydra units do not have the account migration gate.'
    rb_user=$rebind_user
    rb_before=$run_binding
    rb_after=$(run_name=$rb_user; execution_binding) ||
        fail 'The new account must be unique and local with a non-root UID and group, and own its canonical home.'
    read -r _ to_uid to_gid _ <<BINDING
$rb_after
BINDING
    [ "$to_uid" != "$link_uid" ] && [ "$to_gid" != "$link_gid" ] ||
        fail 'The execution account must not share the link service UID or primary GID.'
    require_rebind_idle
    rb_format=$managed_format; rb_old=$current; rb_oldprev=$previous
    rb_ns_flags=$(snapshot_flags) || fail 'Hydra units could not be inspected; retry shortly.'
    rb_new=$(rebind_release_name) || fail 'Could not reserve a staged release name.'
    rb_newprev=-
    if [ "$rb_oldprev" != - ]; then
        rb_newprev=$(rebind_release_name) && [ "$rb_newprev" != "$rb_new" ] || fail 'Could not reserve a retained release name.'
    fi
    # The receipt is also the journal. An older installer must refuse it
    # from the first durable change, even after an interrupted migration.
    rb_record="namespaces $rb_format $rb_old $rb_oldprev $rb_new $rb_newprev"
    while read -r f_name f_bl f_bs f_al f_as <&4; do
        [ -n "$f_name" ] || continue
        rb_record="$rb_record
ns $f_name $f_bl $f_bs $f_al $f_as"
    done 4<<EOF
$rb_ns_flags
EOF
    rb_record="$rb_record
$rb_before
$rb_after"
    rebind_pending=yes
    write_metadata .managed "hydra-install-v4-prepared
$rb_record"
    # The gate lives on the unit filesystem and is synced before publishing
    # mixed deployment metadata. It also blocks starts via external units.
    close_rebind_gate && systemctl daemon-reload && rebind_gate_effective && stop_for_rebind ||
        fail 'Could not stop admission for the account change.'
    require_rebind_idle
    clone_for_rebind "$rb_old" "$rb_new" && clone_for_rebind "$rb_oldprev" "$rb_newprev" ||
        fail 'Could not stage releases for the new account.'
    rebind_binding_matches "$run_name" "$rb_before" && rebind_binding_matches "$rb_user" "$rb_after" ||
        fail 'An execution account changed while staging Hydra; neither home was modified.'
    write_metadata .run-account "$rb_after"
    desired_flags=$rb_ns_flags
    configure "$rb_new" "$rb_newprev" || fail 'Could not configure Hydra for the new account.'
    write_metadata .managed "hydra-install-v4-applied
$rb_record" || fail 'Could not commit the account change; retry the same rebind command.'
    finish_rebind || fail 'The new binding is committed. Rerun the same rebind command to finish activation.'
    rebind_pending=no
    prune_releases "$rb_new" "$rb_newprev" || printf '%s\n' 'Hydra: unused release files remain; inspect the installation directory.' >&2
    printf '%s\n' "Hydra execution account changed for every namespace ($(ns_names)); pairing and both homes were retained."
    exit 0
fi

active_names() {
    an_out=
    while read -r f_name f_kind f_status f_parent f_slot <&4; do
        [ -n "$f_name" ] && [ "$f_status" = active ] && an_out="$an_out $f_name"
    done 4<<EOF
$namespaces
EOF
    printf '%s\n' "${an_out# }"
}
# Refuse state deletion when the state dir holds files we do not own.
check_state_deletable() {
    [ -d "$target_state" ] || return 0
    csd_entries=$(link_file "$target_state" list) || fail 'Could not inspect the namespace state directory.'
    while read -r csd_entry <&4; do
        [ -n "$csd_entry" ] || continue
        case $csd_entry in
            parent|key|invite|peer|public|bonjour|.invite.claiming|.install-route-invite|.install.*) :;;
            *)
                if [ "$target_kind" = legacy ] && ns_fields "$csd_entry" && [ "$n_kind" = named ]; then
                    :
                else
                    fail "Namespace $target_name state contains an unmanaged entry ($csd_entry). Use unpair --keep-state or remove it manually; nothing was changed."
                fi;;
        esac
    done 4<<EOF
$csd_entries
EOF
}
unpair_delete_finalize() {
    printf '%s\n' "Deleting namespace $target_name state: $target_state (identity key, parent record and any pending invitation), its parent/enrolment records, and its registry entry. The shared home and other namespaces are untouched."
    if [ -d "$target_state" ]; then
        link_file "$target_state" delete-state || fail 'Could not delete the namespace state; rerun unpair to finish.'
        if [ "$target_kind" = named ]; then
            rmdir -- "$target_state" && sync "$linkhome" || fail 'Could not remove the namespace state directory; rerun unpair to finish.'
        fi
    fi
    rm -f -- "$bin/$target_parent_meta" "$bin/$target_submitted_meta" && sync "$bin" ||
        fail 'Could not delete the namespace records; rerun unpair to finish.'
    ns_remove "$target_name"
    migrate_receipt || fail 'Could not record the namespace registry; rerun unpair to finish.'
    printf '%s\n' "Hydra namespace $target_name unpaired and its state deleted."
}

prior_namespaces=$namespaces
prior_flags=$(snapshot_flags) || fail 'Hydra units could not be inspected; retry shortly.'
if [ -n "$prior_flags" ]; then prior_flags="$prior_flags
"; fi
desired_flags=$prior_flags
affected=
new=$current
next_previous=$previous
needs_ticket=no
pair_upgrade=no
case $action in
    pair)
        if [ "$current" != - ] && ! same_bundle; then
            if [ "$target_existing" = yes ] && [ "$target_status" = active ]; then
                fail 'A different Hydra release is installed. Run upgrade from the verified bundle first.'
            fi
            cv=$(hydra_version "$bin/$current/pi-roam-hydra") || fail 'Cannot determine the installed Hydra version.'
            not_older "$hv" "$cv" || fail 'This bundle is older than the installed release. Pair from the installed release or a newer bundle.'
            pair_upgrade=yes
            other_active=$(active_names)
            printf '%s\n' "Hydra: pairing namespace $target_name will upgrade the shared client from $cv to $hv and restart links: ${other_active:-none}." >&2
        fi
        if [ "$managed" = no ]; then
            # Fresh installs pair directly into a named namespace.
            namespaces="$target_name named active $pair_parent $pair_slot
"
            init_dir=$(mktemp -d "$bindir/.pi-hydra.XXXXXXXXXX")
            if [ -n "$run_name" ]; then
                printf '%s\n' "$run_binding" > "$init_dir/.run-account"
                sync "$init_dir/.run-account"
            fi
            printf '%s\n' hydra-install-v4 > "$init_dir/.managed"
            namespaces_content > "$init_dir/.namespaces"
            printf '%s\n' "$pairing" > "$init_dir/$target_parent_meta"
            chmod 755 -- "$init_dir"
            sync "$init_dir/.managed" "$init_dir/.namespaces" "$init_dir/$target_parent_meta" "$init_dir"
            mv -T -- "$init_dir" "$bin"
            init_dir=
            sync "$bindir"
            managed=yes
            managed_format=hydra-install-v4
            saved_parent=$pairing
        elif [ "$target_existing" = no ]; then
            saved_parent=$pairing
            write_metadata "$target_parent_meta" "$saved_parent"
        fi
        create_account pi-hydra-link "$linkhome" "$link_gid" "$link_uid"
        if [ -z "$run_name" ]; then create_account pi-hydra "$workhome" "$work_gid" "$work_uid"; fi
        read_accounts
        check_execution_account
        if ! exists "$bin/.accounts"; then write_metadata .accounts "$account_ids"; fi
        if ! exists "$linkhome"; then create_home "$linkhome" pi-hydra-link; fi
        if [ -z "$run_name" ] && ! exists "$workhome"; then create_home "$workhome" pi-hydra; fi
        if [ "$target_kind" = named ] && ! exists "$target_state"; then
            create_home "$target_state" pi-hydra-link
        fi
        if link_exists "$target_state" parent; then :
        else
            [ "$?" = 1 ] || fail 'Could not inspect the Hydra parent file.'
            printf '%s\n' "$saved_parent" | link_file "$target_state" parent
        fi
        if link_exists "$target_state" invite; then needs_ticket=yes
        else
            [ "$?" = 1 ] || fail 'Could not inspect the Hydra invitation.'
            if [ "$receipt" != "$fingerprint" ]; then needs_ticket=yes; fi
        fi
        if [ "$current" = - ] || [ "$pair_upgrade" = yes ]; then
            new=$(make_release)
            if [ "$pair_upgrade" = yes ]; then next_previous=$current; fi
        fi
        ns_set "$target_name" "$target_kind" active "$pair_parent" "$pair_slot"
        flags_work=$desired_flags; set_flags "$target_name" 1 1 1 1; desired_flags=$flags_work
        affected=$target_name
        if [ "$pair_upgrade" = yes ]; then
            for other_name in $(active_names); do
                case " $affected " in *" $other_name "*) :;; *) affected="$affected $other_name";; esac
            done
        fi;;
    upgrade)
        [ "$current" != - ] || fail 'No Hydra deployment to upgrade. Pair from this bundle instead.'
        if ! same_bundle; then
            cv=$(hydra_version "$bin/$current/pi-roam-hydra") || fail 'Cannot determine the installed Hydra version.'
            not_older "$hv" "$cv" || fail 'This bundle is older than the installed release. Use rollback to restore the previous release.'
            new=$(make_release); next_previous=$current
        fi
        affected=$(active_names);;
    rollback)
        [ "$current" != - ] && [ "$previous" != - ] || fail 'No previous Hydra deployment to roll back to.'
        new=$previous; next_previous=$current
        affected=$(active_names);;
    uninstall)
        if [ "$current" = - ]; then printf '%s\n' 'Hydra is not installed; retained accounts and homes were not changed.'; exit 0; fi
        require_idle_channels ""
        new=-; next_previous=-
        affected=$(active_names)
        while read -r f_name f_kind f_status f_parent f_slot <&4; do
            [ -n "$f_name" ] || continue
            ns_set "$f_name" "$f_kind" kept "$f_parent" "$f_slot"
            flags_work=$desired_flags; set_flags "$f_name" 0 0 0 0; desired_flags=$flags_work
        done 4<<EOF
$prior_namespaces
EOF
        ;;
    unpair)
        require_idle_channels "$(ns_channel_pattern "$target_name" "$target_kind")"
        if [ "$target_status" = kept ]; then
            if [ "$keep_state" = yes ]; then
                migrate_receipt || fail 'Could not record the namespace registry.'
                printf '%s\n' "Hydra namespace $target_name is already unpaired; its state is retained at $target_state."
                exit 0
            fi
            check_state_deletable
            unpair_delete_finalize
            exit 0
        fi
        if [ "$keep_state" = no ]; then check_state_deletable; fi
        printf '%s\n' "Unpairing namespace $target_name: stopping and disabling $target_link and $target_sock and removing their generated units. The shared home and other namespaces are untouched."
        ns_set_status "$target_name" kept
        flags_work=$desired_flags; set_flags "$target_name" 0 0 0 0; desired_flags=$flags_work
        affected=$target_name;;
    bonjour)
        [ -d "$target_state" ] || fail "Namespace $target_name has no state directory."
        current_bonjour=$(link_file "$target_state" bonjour-state) ||
            fail 'Could not read the Bonjour setting for this namespace.'
        if [ "$current_bonjour" = "$bonjour_state" ]; then
            printf '%s\n' "Bonjour lookup for namespace $target_name is already $bonjour_state."
            exit 0
        fi
        printf '%s\n' "$bonjour_state" | link_file "$target_state" bonjour ||
            fail 'Could not write the Bonjour setting for this namespace.'
        if [ "$target_status" = active ] && active "$target_link"; then
            systemctl stop "$target_link" && systemctl start "$target_link" ||
                fail "Bonjour lookup for namespace $target_name is $bonjour_state, but its link could not be restarted."
        fi
        printf '%s\n' "Bonjour lookup for namespace $target_name is now $bonjour_state."
        exit 0;;
esac

label_error='Could not set the SELinux executable labels. Check the installed file contexts and chcon.'
labels=$(entrypoint_labels "$new") || fail "$label_error"
label_restart=no
if exists "$bin/.label-restart"; then
    private_file "$bin/.label-restart" && [ "$(cat "$bin/.label-restart")" = yes ] || fail 'Invalid SELinux restart marker.'
    label_restart=yes
fi
if [ "$new" = "$current" ] && [ -n "$labels" ] && [ "$label_restart" = no ]; then
    # Relabelling does not change the domain of a process already running.
    # Keep restart intent separate from the activation journal: if chcon
    # fails we must still be able to roll back or uninstall without it.
    write_metadata .label-restart yes
    label_restart=yes
fi
label_entrypoints "$new" "$labels" || fail "$label_error"
if [ "$label_restart" = yes ]; then
    for other_name in $(active_names); do
        case " $affected " in *" $other_name "*) :;; *) affected="$affected $other_name";; esac
    done
fi
needs_transaction=no
if [ "$new" != "$current" ] || [ "$next_previous" != "$previous" ] ||
   [ "$namespaces" != "$prior_namespaces" ] || [ "$desired_flags" != "$prior_flags" ] ||
   [ "$needs_ticket" = yes ] || [ -n "$route_change" ] || [ "$label_restart" = yes ]; then
    needs_transaction=yes
fi
if [ "$needs_transaction" = yes ]; then
    pair_target_line=
    if [ "$action" = pair ]; then
        saved_namespaces=$namespaces
        namespaces=$prior_namespaces
        if ! ns_exists "$target_name"; then
            pair_target_line="pair-target $target_name $target_kind $pair_parent $pair_slot"
        fi
        namespaces=$saved_namespaces
    fi
    write_transaction "$current" "$previous" "$prior_namespaces" "$prior_flags" \
        "$route_change" "$pair_target_line" "$affected"
    transaction=yes
    migrate_receipt || fail 'Could not record the namespace registry.'
    stop_namespaces "$affected" || fail 'Could not stop the old Hydra deployment.'
    if [ "$action" = uninstall ]; then require_idle_channels ""; fi
    if [ "$action" = unpair ]; then
        require_idle_channels "$(ns_channel_pattern "$target_name" "$target_kind")"
    fi
    if [ -n "$route_change" ]; then
        link_file "$target_state" backup
        printf '%s\n' "$pairing" | link_file "$target_state" parent
        write_metadata "$target_parent_meta" "$pairing"
    fi
    if [ "$needs_ticket" = yes ]; then
        # Recheck after stopping: the daemon could have acknowledged the old
        # invitation while the installer was staging. Do not re-enroll it.
        if link_exists "$target_state" invite; then replace=yes
        else
            [ "$?" = 1 ] || fail 'Could not inspect stopped Hydra invitation.'
            if [ "$receipt" = "$fingerprint" ]; then replace=no; else replace=yes; fi
        fi
        if [ "$replace" = yes ]; then
            printf '%s' "$ticket" | link_file "$target_state" invite
            write_metadata "$target_submitted_meta" "$fingerprint"
        fi
    fi
    configure "$new" "$next_previous" && start_namespaces "$affected" "$desired_flags" ||
        fail 'Could not activate Hydra.'
    if [ "$label_restart" = yes ]; then rm -- "$bin/.label-restart" && sync "$bin"; fi
    write_namespaces || fail 'Could not record the namespace registry.'
    clear_transaction
    transaction=no
    if [ -n "$route_change" ]; then link_file "$target_state" clean; fi
else
    migrate_receipt || fail 'Could not record the namespace registry.'
fi
unset ticket
prune_releases "$new" "$next_previous" || printf '%s\n' 'Hydra: unused release files remain; inspect the installation directory.' >&2
case $action in
    upgrade) printf '%s\n' "Hydra upgrade complete; restarted links: $(active_names); previous release retained for rollback.";;
    rollback) printf '%s\n' "Hydra rollback complete; restarted links: $(active_names).";;
    uninstall) printf '%s\n' "Hydra services and binaries removed. Accounts, identity and remote work were retained for namespaces: $(ns_names).";;
    unpair)
        if [ "$keep_state" = yes ]; then
            printf '%s\n' "Hydra namespace $target_name unpaired; its state is retained at $target_state for a later re-pair."
        else
            unpair_delete_finalize
        fi;;
    pair)
        seconds=0
        while [ "$seconds" -lt 45 ]; do
            if link_exists "$target_state" invite; then :
            else
                [ "$?" = 1 ] || fail 'Could not verify admission; the deployment remains installed.'
                if link_exists "$target_state" key && active "$target_link"; then
                    if [ "$needs_ticket" = yes ]; then
                        printf '%s\n' "Hydra namespace $target_name is installed and the parent has accepted the pairing."
                    else
                        printf '%s\n' "Hydra namespace $target_name is installed. This command was already used. Check Link status in Pi."
                    fi
                    exit 0
                fi
            fi
            sleep 1
            seconds=$((seconds+1))
        done
        fail 'Installed, but pairing was not confirmed. The service will retry; check the invitation, selected route and journal.';;
esac
