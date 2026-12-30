#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { readBootstrap } from "./handoff-ssh.ts";

// Only change the generated installer invocation. Keep the download policy,
// pinned hashes, selected account and private here-document intact.
export function androidBlock(input: Buffer) {
	const block = new TextDecoder("utf-8", { fatal: true }).decode(input);
	const command = /^ {2}sh \.\/install\.sh(?=(?: --user [a-z_][a-z0-9_-]{0,31})? <<'HYDRA_PAIRING'$)/gm;
	if (block.match(command)?.length !== 1) throw new Error("Unrecognised Hydra bootstrap");
	return `${block.replace(command, "  sh ./install-android.sh")}\n`;
}

export function adbArgs(serial: string) {
	if (!/^[a-zA-Z0-9][a-zA-Z0-9.:_-]{0,255}$/.test(serial)) throw new Error("Invalid ADB serial");
	return [
		"-s",
		serial,
		"shell",
		"-T",
		"su -c 'export PATH=/data/data/com.termux/files/usr/bin:$PATH TMPDIR=/data/adb; exec /system/bin/sh -s'",
	];
}

async function main() {
	const { values } = parseArgs({ options: { serial: { type: "string" } } });
	const args = adbArgs(values.serial ?? "");
	const input = androidBlock(await readBootstrap(64 * 1024));
	const result = spawnSync("/usr/bin/adb", args, {
		input,
		stdio: ["pipe", "ignore", "ignore"],
		timeout: 180_000,
		killSignal: "SIGKILL",
	});
	return !result.error && result.status === 0;
}

if (import.meta.main) process.exitCode = (await main().catch(() => false)) ? 0 : 1;
