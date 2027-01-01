#!/usr/bin/env node
// Phase 0 Pi Roam instance migration: manifest + snapshot/restore.
// Implements spec §12.0 (see README.md). Local offline bundle transport is
// fully implemented; restic/OCI share the manifest semantics behind an
// explicit interface that fails closed until their tooling lands.
// State is captured only from a quiesced (stopped) instance: this tool
// never copies live databases and refuses to snapshot without the
// operator's --quiesced acknowledgement.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";

export const SCHEMA = 1;
export const SUPPORTED_STATE_SCHEMA_MAX = 7;
const ELF_MACHINES: Record<number, string> = {
	0x3e: "x86_64",
	0xb7: "arm64",
	0xf3: "riscv64",
	0x28: "arm",
	0x03: "x86",
};
const ARCH_ALIASES: Record<string, string> = { amd64: "x86_64", aarch64: "arm64" };

export class Refuse extends Error {}

export function sha256File(p: string): string {
	return createHash("sha256").update(readFileSync(p)).digest("hex");
}
export function normArch(a: string): string {
	return ARCH_ALIASES[a] ?? a;
}
function hostArch(): string {
	return normArch(process.arch === "x64" ? "x86_64" : process.arch);
}

export function elfMachine(p: string): string | null {
	let head: Buffer;
	try {
		head = readFileSync(p).subarray(0, 20);
	} catch {
		return null;
	}
	if (head.length < 20 || head.subarray(0, 4).toString("latin1") !== "\x7fELF") return null;
	const machine = head[5] === 1 ? head.readUInt16LE(18) : head.readUInt16BE(18);
	return ELF_MACHINES[machine] ?? `elf-0x${machine.toString(16)}`;
}

function walk(root: string): string[] {
	const out: string[] = [];
	for (const e of readdirSync(root, { withFileTypes: true })) {
		const p = join(root, e.name);
		if (e.isDirectory()) out.push(...walk(p));
		else out.push(p);
	}
	return out;
}

export function scanNativeModules(root: string, targetArch: string) {
	const bad: { path: string; arch: string }[] = [];
	for (const p of walk(root)) {
		if (statSync(p).isSymbolicLink?.()) continue;
		const m = elfMachine(p);
		if (m && normArch(m) !== normArch(targetArch))
			bad.push({ path: relative(root, p), arch: m });
	}
	return bad;
}

export function capturePublicUrls(roots: string[], canonical: string | null, aliases: string[]) {
	// Phase 0: inventory only, no rewriting (spec §6A).
	const inventory: object[] = [];
	const seen = new Set<string>();
	const origins = [canonical, ...aliases].filter(Boolean) as string[];
	for (const root of roots) {
		for (const p of walk(root)) {
			if (statSync(p).size > 4 << 20) continue;
			let text: string;
			try {
				text = readFileSync(p, "utf8");
				if (text.includes("\0")) continue;
			} catch {
				continue;
			}
			for (const url of text.match(/https?:\/\/[^\s"'<>)\]]+/g) ?? []) {
				if (origins.length && !origins.some((o) => url.startsWith(o))) continue;
				const key = `${p}\0${url}`;
				if (seen.has(key)) continue;
				seen.add(key);
				inventory.push({ location: p, url, kind: "content", disposition: "inventory-only" });
			}
		}
	}
	const inventoryDigest = createHash("sha256")
		.update(JSON.stringify(inventory))
		.digest("hex");
	return { canonical, aliases, inventory, inventoryDigest, externalChecklist: [] };
}

export function validateManifest(m: any) {
	const errs: string[] = [];
	if (m.schema !== SCHEMA) errs.push(`unsupported manifest schema ${m.schema} (want ${SCHEMA})`);
	for (const k of [
		"instanceId", "createdAt", "sourceArch", "piRoamVersion", "stateSchema",
		"volumes", "uid", "gid", "identity", "encrypted", "quiesced", "epoch",
		"publicUrls", "dataTransport",
	])
		if (!(k in m)) errs.push(`missing field ${k}`);
	for (const v of m.volumes ?? []) {
		if (!["state", "toolchain", "cache"].includes(v.kind))
			errs.push(`volume ${v.name}: bad kind ${v.kind}`);
		if (v.kind === "state" && !v.sha256) errs.push(`state volume ${v.name}: missing sha256`);
	}
	const fp = m.identity?.secretsKeyFingerprint;
	if (fp != null && !/^[0-9a-f]{64}$/.test(String(fp)))
		errs.push("secretsKeyFingerprint must be a sha256 hex digest, never key bytes");
	if (errs.length) throw new Refuse(`invalid manifest: ${errs.join("; ")}`);
	return m;
}

function run(cmd: string, args: string[]) {
	const r = spawnSync(cmd, args, { stdio: "inherit" });
	if (r.status !== 0) throw new Refuse(`${cmd} exited ${r.status}`);
}
function tarCreate(src: string, dest: string) {
	run("tar", ["--xattrs", "--acls", "--sparse", "--numeric-owner",
		"-I", "zstd -q", "-cf", dest, "-C", dirname(src), basename(src)]);
}
function tarExtract(archive: string, destParent: string) {
	mkdirSync(destParent, { recursive: true });
	const args = ["--xattrs", "--acls", "--sparse", "--numeric-owner"];
	// Ownership restoration needs privilege; unprivileged extraction keeps
	// modes/xattrs and the manifest records intended uid/gid instead.
	if (process.getuid?.() !== 0) args.push("--no-same-owner");
	args.push("-I", "zstd -dq", "-xf", archive, "-C", destParent);
	run("tar", args);
}
function which(cmd: string): boolean {
	return spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;
}

interface Transport {
	name: string;
	put(bundleDir: string, dest: string): void;
	get(source: string, workdir: string): string;
}
const localTransport: Transport = {
	name: "local",
	put(bundleDir, dest) {
		mkdirSync(dirname(dest), { recursive: true });
		tarCreate(bundleDir, dest);
	},
	get(source, workdir) {
		tarExtract(source, workdir);
		const roots = readdirSync(workdir, { withFileTypes: true })
			.filter((e) => e.isDirectory()).map((e) => join(workdir, e.name));
		if (roots.length !== 1)
			throw new Refuse(`bundle must contain exactly one root dir, found ${roots.length}`);
		return roots[0];
	},
};
function stubTransport(name: string, tools: string[]): Transport {
	const fail = (): never => {
		if (!tools.some(which))
			throw new Refuse(
				`${name} transport: ${tools.join("/")} not available; manifest semantics ` +
				`are defined but transport is not implemented in phase 0`);
		throw new Refuse(`${name} transport: not implemented in phase 0 (interface only)`);
	};
	return { name, put: fail, get: fail };
}
export const TRANSPORTS: Record<string, Transport> = {
	local: localTransport,
	restic: stubTransport("restic", ["restic"]),
	oci: stubTransport("oci", ["oras", "skopeo"]),
};

function withTemp<T>(prefix: string, fn: (dir: string) => T): T {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function cmdSnapshot(v: Record<string, any>): number {
	if (!v.quiesced)
		throw new Refuse("refusing to snapshot a live instance: stop the container/guest " +
			"first (spec §5.2/§11), then pass --quiesced");
	const transport = TRANSPORTS[v.transport];
	const volumes = (v.volume as string[]).map((spec) => {
		const [name, kind, ...rest] = spec.split(":");
		return { name, kind, path: rest.join(":") } as any;
	});
	// Fingerprint only; key bytes never enter the snapshot (spec §11).
	const fingerprint = v["secrets-key"] ? sha256File(v["secrets-key"]) : null;
	return withTemp("pi-roam-snapshot-", (td) => {
		const bundle = join(td, "bundle");
		mkdirSync(join(bundle, "volumes"), { recursive: true });
		const stateRoots: string[] = [];
		for (const vol of volumes) {
			if (!existsSync(vol.path)) throw new Refuse(`volume ${vol.name}: ${vol.path} does not exist`);
			const st = statSync(vol.path);
			vol.uid = st.uid;
			vol.gid = st.gid;
			if (vol.kind === "state") {
				const archive = join(bundle, "volumes", `${vol.name}.tar.zst`);
				tarCreate(vol.path, archive);
				vol.archive = `volumes/${vol.name}.tar.zst`;
				vol.bytes = statSync(archive).size;
				vol.sha256 = sha256File(archive);
				stateRoots.push(vol.path);
			} else if (vol.kind === "toolchain") {
				// Recorded, not shipped: discarded/rebuilt on arch change (spec §3).
				vol.bytes = walk(vol.path).reduce((n, f) => n + statSync(f).size, 0);
				vol.sha256 = null;
				vol.archive = null;
			} else {
				vol.bytes = 0;
				vol.sha256 = null;
				vol.archive = null;
			}
		}
		const manifest = {
			schema: SCHEMA,
			instanceId: v["instance-id"],
			createdAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
			sourceHost: hostname(),
			sourceArch: normArch(v["source-arch"] ?? hostArch()),
			piRoamVersion: v["pi-roam-version"],
			stateSchema: Number(v["state-schema"]),
			stateSchemaRange: { min: 1, max: SUPPORTED_STATE_SCHEMA_MAX },
			image: v.image ?? null,
			dataTransport: v.transport,
			volumes,
			uid: Number(v.uid),
			gid: Number(v.gid),
			epoch: Number(v.epoch),
			identity: {
				origin: v.origin ?? null,
				turnstileRpId: v["turnstile-rp-id"] ?? null,
				secretsVault: fingerprint ? "present" : "absent",
				secretsKeyFingerprint: fingerprint,
				machineEnrolments: Number(v["machine-enrolments"]),
				tailscale: v.tailscale,
			},
			publicUrls: capturePublicUrls(stateRoots, v.origin ?? null, v.alias ?? []),
			encrypted: Boolean(v["age-recipient"]),
			quiesced: true,
		};
		validateManifest(manifest);
		writeFileSync(join(bundle, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
		if (v["age-recipient"]) {
			if (!which("age"))
				throw new Refuse("--age-recipient given but age binary not available; " +
					"refusing to ship unencrypted snapshot under an encrypted flag");
			const plain = join(td, "bundle.tar.zst");
			transport.put(bundle, plain);
			run("age", ["-r", v["age-recipient"], "-o", v.out, plain]);
		} else {
			transport.put(bundle, v.out);
		}
		console.log(`snapshot written: ${v.out} (epoch ${v.epoch}, transport ${v.transport})`);
		return 0;
	});
}

function loadManifest(root: string) {
	return validateManifest(JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")));
}

function cmdVerify(v: Record<string, any>): number {
	return withTemp("pi-roam-verify-", (td) => {
		const root = TRANSPORTS[v.transport].get(v.bundle, td);
		const manifest = loadManifest(root);
		for (const vol of manifest.volumes)
			if (vol.kind === "state" && sha256File(join(root, vol.archive)) !== vol.sha256)
				throw new Refuse(`checksum mismatch for volume ${vol.name}`);
		console.log(`manifest ok: instance ${manifest.instanceId} epoch ${manifest.epoch} ` +
			`pi-roam ${manifest.piRoamVersion} stateSchema ${manifest.stateSchema}`);
		return 0;
	});
}

function cmdRestore(v: Record<string, any>): number {
	return withTemp("pi-roam-restore-", (td) => {
		const root = TRANSPORTS[v.transport].get(v.bundle, td);
		const manifest = loadManifest(root);
		if (manifest.stateSchema > Number(v["max-state-schema"]))
			throw new Refuse(`stateSchema ${manifest.stateSchema} newer than supported ` +
				`${v["max-state-schema"]}; refusing downgrade past schema bump`);
		const expectedFp = manifest.identity?.secretsKeyFingerprint;
		if (expectedFp) {
			if (!v["secrets-key"])
				throw new Refuse("snapshot expects a secrets vault key; supply --secrets-key " +
					"(transferred separately, never inside the snapshot)");
			if (sha256File(v["secrets-key"]) !== expectedFp)
				throw new Refuse("secrets key fingerprint mismatch; refusing to restore");
		}
		const targetArch = normArch(v["target-arch"] ?? hostArch());
		// Verify every checksum before writing anything.
		for (const vol of manifest.volumes)
			if (vol.kind === "state" && sha256File(join(root, vol.archive)) !== vol.sha256)
				throw new Refuse(`checksum mismatch for volume ${vol.name}; nothing written`);
		const plan = manifest.volumes.map((vol: any) => {
			if (vol.kind !== "state")
				return { vol, dest: null as string | null,
					line: `skip ${vol.kind} volume ${vol.name} (recorded only; rebuilt from image on ${targetArch})` };
			const dest = join(v["target-root"], vol.path.replace(/^\//, ""));
			return { vol, dest, line: `restore ${vol.name} -> ${dest}` };
		});
		for (const p of plan) console.log(`${v["dry-run"] ? "dry-run: " : ""}${p.line}`);
		if (v["dry-run"]) {
			console.log("dry-run: nothing written");
			return 0;
		}
		for (const p of plan)
			if (p.dest && existsSync(p.dest) && readdirSync(p.dest).length && !v.force)
				throw new Refuse(`target ${p.dest} is non-empty; pass --force to overwrite`);
		for (const p of plan) {
			if (!p.dest) continue;
			mkdirSync(dirname(p.dest), { recursive: true });
			tarExtract(join(root, p.vol.archive), dirname(p.dest));
			const bad = scanNativeModules(p.dest, targetArch);
			if (bad.length && !v["allow-native-mismatch"])
				throw new Refuse(`arch-incompatible native modules in ${p.vol.name} for ${targetArch}: ` +
					`${bad.map((b) => `${b.path} (${b.arch})`).join(", ")}; ` +
					"rebuild them or pass --allow-native-mismatch");
		}
		console.log(`restored instance ${manifest.instanceId} epoch ${manifest.epoch} ` +
			`under ${v["target-root"]}; source untouched (rollback = restart source)`);
		return 0;
	});
}

const OPTIONS = {
	out: { type: "string" },
	"instance-id": { type: "string" },
	volume: { type: "string", multiple: true },
	quiesced: { type: "boolean", default: false },
	transport: { type: "string", default: "local" },
	"pi-roam-version": { type: "string", default: "1.10.0" },
	"state-schema": { type: "string", default: String(SUPPORTED_STATE_SCHEMA_MAX) },
	"source-arch": { type: "string" },
	image: { type: "string" },
	uid: { type: "string", default: "1000" },
	gid: { type: "string", default: "1000" },
	epoch: { type: "string", default: "1" },
	origin: { type: "string" },
	alias: { type: "string", multiple: true },
	"turnstile-rp-id": { type: "string" },
	"secrets-key": { type: "string" },
	"machine-enrolments": { type: "string", default: "0" },
	tailscale: { type: "string", default: "absent" },
	"age-recipient": { type: "string" },
	bundle: { type: "string" },
	"target-root": { type: "string" },
	"target-arch": { type: "string" },
	"max-state-schema": { type: "string", default: String(SUPPORTED_STATE_SCHEMA_MAX) },
	"dry-run": { type: "boolean", default: false },
	force: { type: "boolean", default: false },
	"allow-native-mismatch": { type: "boolean", default: false },
} as const;

export function main(argv: string[]): number {
	const [cmd, ...rest] = argv;
	const { values } = parseArgs({ args: rest, options: OPTIONS as any });
	if (!TRANSPORTS[values.transport as string])
		throw new Refuse(`unknown transport ${values.transport}`);
	switch (cmd) {
		case "snapshot": return cmdSnapshot(values);
		case "verify": return cmdVerify(values);
		case "restore": return cmdRestore(values);
		default:
			console.error("usage: pi-roam-migrate <snapshot|verify|restore> [options]");
			return 64;
	}
}

if (import.meta.url === `file://${process.argv[1]}`) {
	try {
		process.exit(main(process.argv.slice(2)));
	} catch (e) {
		if (e instanceof Refuse) {
			console.error(`refused: ${e.message}`);
			process.exit(2);
		}
		throw e;
	}
}
