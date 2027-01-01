import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
	statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TRANSPORTS, validateManifest } from "../pi-roam-migrate.ts";

const CLI = join(import.meta.dirname, "..", "pi-roam-migrate.ts");
function cli(...args: string[]) {
	return spawnSync("node", [CLI, ...args], { encoding: "utf8" });
}

// Synthetic instance mirroring the MS-R1 container layout: home state with
// sqlite stores, /opt/pi state, /opt/bun + linuxbrew toolchains, cache,
// P4SK vault key outside the instance dir.
function syntheticInstance() {
	const base = mkdtempSync(join(tmpdir(), "pi-roam-synthetic-"));
	const home = join(base, "home/pi");
	const instance = join(home, ".local/share/pi/pis/default");
	mkdirSync(join(instance, "server"), { recursive: true });
	writeFileSync(join(instance, "server/store.sqlite"), "SQLite format 3\0synthetic-store");
	writeFileSync(join(instance, "server/search.sqlite"), "SQLite format 3\0synthetic-search");
	writeFileSync(join(home, ".config-note"), "origin https://pi.example.ts.net/chat\n");
	symlinkSync("server/store.sqlite", join(instance, "store-link"));
	const secret = join(home, ".local/share/pi/pis/.default.secrets-key-x/key");
	mkdirSync(join(secret, ".."), { recursive: true });
	writeFileSync(secret, `P4SK\x01${"k".repeat(32)}`, { mode: 0o600 });
	const optPi = join(base, "opt/pi");
	mkdirSync(optPi, { recursive: true });
	writeFileSync(join(optPi, "version"), "1.10.0\n");
	const bun = join(base, "opt/bun/bin");
	mkdirSync(bun, { recursive: true });
	writeFileSync(join(bun, "bun"), "fake-toolchain-binary");
	const cache = join(base, "cache");
	mkdirSync(cache, { recursive: true });
	writeFileSync(join(cache, "junk"), "never migrated");
	return { base, home, optPi, bun: join(base, "opt/bun"), cache, secret, instance };
}

function snapshotArgs(s: ReturnType<typeof syntheticInstance>, out: string, extra: string[] = []) {
	return [
		"snapshot", "--out", out, "--instance-id", "pi-roam-ms-r1", "--quiesced",
		"--source-arch", "arm64", "--origin", "https://pi.example.ts.net",
		"--turnstile-rp-id", "pi.example.ts.net", "--secrets-key", s.secret,
		"--volume", `home:state:${s.home}`,
		"--volume", `opt-pi:state:${s.optPi}`,
		"--volume", `bun:toolchain:${s.bun}`,
		"--volume", `cache:cache:${s.cache}`,
		...extra,
	];
}

test("round-trip: state restored, toolchain/cache excluded, key never shipped", () => {
	const s = syntheticInstance();
	const out = join(s.base, "bundle.tar.zst");
	assert.equal(cli(...snapshotArgs(s, out)).status, 0);
	assert.equal(cli("verify", "--bundle", out).status, 0);
	const target = join(s.base, "target");
	const r = cli("restore", "--bundle", out, "--target-root", target,
		"--secrets-key", s.secret, "--target-arch", "arm64");
	assert.equal(r.status, 0, r.stderr);
	const restoredHome = join(target, s.home.replace(/^\//, ""));
	assert.equal(
		readFileSync(join(restoredHome, ".local/share/pi/pis/default/server/store.sqlite"), "utf8"),
		"SQLite format 3\0synthetic-store");
	assert.ok(existsSync(join(target, s.optPi.replace(/^\//, ""), "version")));
	assert.ok(!existsSync(join(target, s.bun.replace(/^\//, ""))), "toolchain must not restore");
	assert.ok(!existsSync(join(target, s.cache.replace(/^\//, ""))), "cache must not restore");
	// Bundle must not contain vault key bytes.
	const listing = spawnSync("tar", ["-I", "zstd -dq", "-xOf", out], { encoding: "latin1" });
	assert.ok(!listing.stdout.includes("P4SK"), "key bytes leaked into bundle");
});

test("snapshot refuses a live (non-quiesced) instance", () => {
	const s = syntheticInstance();
	const args = snapshotArgs(s, join(s.base, "b.tar.zst")).filter((a) => a !== "--quiesced");
	const r = cli(...args);
	assert.equal(r.status, 2);
	assert.match(r.stderr, /live instance/);
});

test("corrupted bundle is refused before writing", () => {
	const s = syntheticInstance();
	const out = join(s.base, "bundle.tar.zst");
	assert.equal(cli(...snapshotArgs(s, out)).status, 0);
	const bytes = readFileSync(out);
	bytes[bytes.length - 20] ^= 0xff;
	writeFileSync(out, bytes);
	const target = join(s.base, "target");
	const r = cli("restore", "--bundle", out, "--target-root", target, "--secrets-key", s.secret);
	assert.notEqual(r.status, 0);
	assert.ok(!existsSync(join(target, s.home.replace(/^\//, ""))));
});

test("fingerprint mismatch and missing key are refused", () => {
	const s = syntheticInstance();
	const out = join(s.base, "bundle.tar.zst");
	assert.equal(cli(...snapshotArgs(s, out)).status, 0);
	const wrong = join(s.base, "wrong-key");
	writeFileSync(wrong, "P4SK\x01different");
	for (const keyArgs of [["--secrets-key", wrong], []]) {
		const r = cli("restore", "--bundle", out, "--target-root", join(s.base, "t"), ...keyArgs);
		assert.equal(r.status, 2);
		assert.match(r.stderr, /fingerprint|secrets vault key/);
	}
});

test("dry-run writes nothing; non-empty target needs --force", () => {
	const s = syntheticInstance();
	const out = join(s.base, "bundle.tar.zst");
	assert.equal(cli(...snapshotArgs(s, out)).status, 0);
	const target = join(s.base, "target");
	const dry = cli("restore", "--bundle", out, "--target-root", target,
		"--secrets-key", s.secret, "--dry-run");
	assert.equal(dry.status, 0, dry.stderr);
	assert.ok(!existsSync(target));
	assert.equal(cli("restore", "--bundle", out, "--target-root", target,
		"--secrets-key", s.secret, "--target-arch", "arm64").status, 0);
	const again = cli("restore", "--bundle", out, "--target-root", target,
		"--secrets-key", s.secret, "--target-arch", "arm64");
	assert.equal(again.status, 2);
	assert.match(again.stderr, /non-empty/);
});

test("newer state schema is refused", () => {
	const s = syntheticInstance();
	const out = join(s.base, "bundle.tar.zst");
	assert.equal(cli(...snapshotArgs(s, out, ["--state-schema", "99"])).status, 0);
	const r = cli("restore", "--bundle", out, "--target-root", join(s.base, "t"),
		"--secrets-key", s.secret);
	assert.equal(r.status, 2);
	assert.match(r.stderr, /newer than supported/);
});

test("manifest validation rejects bad kinds and raw key material", () => {
	assert.throws(() => validateManifest({ schema: 1 }), /missing field/);
	const base: any = {
		schema: 1, instanceId: "x", createdAt: "t", sourceArch: "arm64",
		piRoamVersion: "1.10.0", stateSchema: 7, volumes: [], uid: 1000, gid: 1000,
		identity: {}, encrypted: false, quiesced: true, epoch: 1,
		publicUrls: {}, dataTransport: "local",
	};
	assert.equal(validateManifest(base), base);
	assert.throws(
		() => validateManifest({ ...base, identity: { secretsKeyFingerprint: "P4SK-raw" } }),
		/never key bytes/);
	assert.throws(
		() => validateManifest({ ...base, volumes: [{ name: "v", kind: "bogus" }] }),
		/bad kind/);
});

test("restic/oci transports fail closed with explicit not-implemented", () => {
	for (const name of ["restic", "oci"])
		assert.throws(() => TRANSPORTS[name].put("/tmp", "/tmp/x"), /not implemented|not available/);
});

test("permissions survive the round-trip", () => {
	const s = syntheticInstance();
	const priv = join(s.home, "private.txt");
	writeFileSync(priv, "secret-ish", { mode: 0o600 });
	chmodSync(priv, 0o600);
	const out = join(s.base, "bundle.tar.zst");
	assert.equal(cli(...snapshotArgs(s, out)).status, 0);
	const target = join(s.base, "target");
	assert.equal(cli("restore", "--bundle", out, "--target-root", target,
		"--secrets-key", s.secret, "--target-arch", "arm64").status, 0);
	assert.equal(statSync(join(target, priv.replace(/^\//, ""))).mode & 0o777, 0o600);
});
