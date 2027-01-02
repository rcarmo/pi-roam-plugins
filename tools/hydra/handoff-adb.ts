#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { installationBlock } from "../../plugins/hydra/invite.ts";
import { parseReleaseBase } from "../../plugins/hydra/release-download.ts";
import { validNamespaceLabel } from "../../plugins/hydra/setup.ts";
import { readBootstrap } from "./handoff-ssh.ts";

const systemPath = "/system/bin:/system/xbin:/system_ext/bin:/vendor/bin:/product/bin:/sbin:/debug_ramdisk";
const limit = 128 * 1024 * 1024;
const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

// Parse public inputs and the private record. Never evaluate the input as shell
// code on the Pi or on Android. Fail closed if the generator changes.
export function androidBlock(input: Buffer) {
	const block = new TextDecoder("utf-8", { fatal: true }).decode(input).replace(/\n$/, "");
	const base = /^\s*base="([^"\n]+)"$/m.exec(block)?.[1];
	const x64 = /a=x64 h=([a-f0-9]{64}) ;;/.exec(block)?.[1];
	const arm64 = /a=arm64 h=([a-f0-9]{64}) ;;/.exec(block)?.[1];
	const invocation =
		/sh \.\/install\.sh(?: --user ([a-z_][a-z0-9_-]{0,31}))?(?: --name ([a-z0-9][a-z0-9-]{0,31}))? <<'HYDRA_PAIRING'\n([^\r\n\0]{1,1024})\n/.exec(
			block,
		);
	const user = invocation?.[1] ?? "";
	const label = invocation?.[2] ?? "";
	const record = invocation?.[3];
	if (
		!base ||
		parseReleaseBase(base)?.base !== base ||
		!x64 ||
		!arm64 ||
		!record ||
		(label !== "" && !validNamespaceLabel(label)) ||
		block !== installationBlock({ base, x64, arm64 }, user, label, record)
	)
		throw new Error("Unrecognised Hydra bootstrap");
	return { base, x64, arm64, user, label, record };
}

function download(url: string) {
	const result = spawnSync(
		"/usr/bin/curl",
		[
			"--disable",
			"--fail",
			"--silent",
			"--globoff",
			"--disallow-username-in-url",
			"--proto",
			"=https",
			"--proto-redir",
			"=https",
			"--location",
			"--max-redirs",
			"5",
			"--connect-timeout",
			"15",
			"--max-time",
			"120",
			"--max-filesize",
			String(limit),
			"--write-out",
			"%{http_code}",
			"--",
			url,
		],
		{ stdio: ["ignore", "pipe", "ignore"], timeout: 122_000, killSignal: "SIGKILL", maxBuffer: limit + 3 },
	);
	if (result.error || result.status !== 0 || result.stdout.subarray(-3).toString() !== "200")
		throw new Error("Download failed");
	return result.stdout.subarray(0, -3);
}

export function transferAdb(serial: string, input: Buffer, adb = "/usr/bin/adb", fetchArchive = download) {
	if (!/^[a-zA-Z0-9][a-zA-Z0-9.:_-]{0,255}$/.test(serial)) throw new Error("Invalid ADB serial");
	const setup = androidBlock(input);
	const args = ["-s", serial, "shell", "-T"];
	const probe = spawnSync(adb, [...args, "/system/bin/uname -m"], {
		timeout: 15_000,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
	});
	if (probe.error || probe.status !== 0) return false;
	const cpu = probe.stdout.trim();
	const arch = cpu === "x86_64" ? "x64" : cpu === "aarch64" || cpu === "arm64" ? "arm64" : undefined;
	if (!arch) return false;
	const archive = fetchArchive(`${setup.base}/pi-roam-hydra-linux-${arch}.tar.gz`);
	const hash = setup[arch];
	if (!archive.length || archive.length > limit || createHash("sha256").update(archive).digest("hex") !== hash)
		return false;
	// Read exactly the record bytes before the binary stream. No writable
	// descriptor for the verified archive ever crosses into the app account.
	const script = `set +x +v; set -eu; umask 077
[ "$(id -u)" = 0 ]
d=$(mktemp -d /data/adb/.hydra.XXXXXXXXXX)
trap 'rm -rf "$d"' EXIT
cd "$d"
unset record
record=$(dd bs=1 count=${Buffer.byteLength(setup.record)} 2>/dev/null)
cat > bundle
actual=$(sha256sum bundle)
[ "\${actual%% *}" = ${hash} ]
tar -xzf bundle
/system/bin/sh ./install-android.sh${setup.user ? ` --user ${setup.user}` : ""}${setup.label ? ` --name ${setup.label}` : ""} <<INPUT
$record
INPUT`;
	const root = `exec /system/bin/env -i PATH=${systemPath} TMPDIR=/data/adb /system/bin/sh -c ${quote(script)}`;
	const result = spawnSync(adb, [...args, `PATH=${systemPath} exec su -c ${quote(root)}`], {
		input: Buffer.concat([Buffer.from(setup.record), archive]),
		stdio: ["pipe", "ignore", "ignore"],
		// With the probe and download, stay under the nine-minute profile limit.
		timeout: 360_000,
		killSignal: "SIGKILL",
	});
	return !result.error && result.status === 0;
}

async function main() {
	const { values } = parseArgs({ options: { serial: { type: "string" } } });
	return transferAdb(values.serial ?? "", await readBootstrap(64 * 1024));
}

if (import.meta.main) process.exitCode = (await main().catch(() => false)) ? 0 : 1;
