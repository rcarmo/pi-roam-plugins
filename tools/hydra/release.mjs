// Build-time checks and metadata for the native Linux archives. Run with Bun.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const src = import.meta.dirname;
const root = resolve(src, "../..");
const hydra = "pi-roam-hydra";
const piEnv = "@earendil-works/pi-env";
const cargoManifest = join(src, "Cargo.toml");

export const architectures = {
	x64: { machine: 62, target: "x86_64-unknown-linux-gnu" },
	arm64: { machine: 183, target: "aarch64-unknown-linux-gnu" },
};

// A frozen npm install is necessary but does not detect changes in an already
// installed tree. Review each new upstream daemon and notice before repinning.
export const daemonPin = {
	version: "1.12.0",
	integrity: "sha512-g1i+gRxSFqPMsupkKV0UPrKIAI86Ot1TB5340Kc6RBfwCtZmFOcfybwbnsd+i8c3paByTs/ySMSdc3LxO7IT6w==",
	sha256: {
		x64: "0a39d50ad7ce1e39bbece011bc144bd0f326f8aa1f53731351ea10fc7a4c9e58",
		arm64: "32c1ddc5e32748e834922575fbf2abb777dcc2ae01a2e4c5f687df53c4a48214",
	},
	noticesSha256: "de1919bf82c64f44adfcff86343d9ae9fc60e60ac28d9c56429a482d825a1075",
};

const text = (path) => readFileSync(path, "utf8");
const json = (path) => JSON.parse(text(path));
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

export function validateVersion(manifest, npm, cargo, locked, tag) {
	const version = manifest.version;
	assert.equal(manifest.name, "rcarmo.hydra");
	assert.equal(npm.name, hydra);
	assert.equal(cargo.name, hydra);
	assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, "Hydra manifest version");
	assert.equal(version, version.trim(), "Hydra manifest version whitespace");
	assert.equal(npm.version, version, "Hydra package.json version");
	assert.equal(cargo.version, version, "Hydra Cargo.toml version");
	assert.deepEqual(
		locked.filter((p) => p.name === hydra).map((p) => p.version),
		[version],
		"Hydra Cargo.lock version",
	);
	if (tag !== undefined) assert.equal(tag, `${hydra}-v${version}`, "Hydra release tag");
	return version;
}

function versionFor(tag) {
	return validateVersion(
		json(join(root, "plugins/hydra/plugin.json")),
		json(join(root, "plugins/hydra/package.json")),
		Bun.TOML.parse(text(cargoManifest)).package,
		Bun.TOML.parse(text(join(src, "Cargo.lock"))).package,
		tag,
	);
}

export function validateDaemonPackage(lock, connector, daemon) {
	const locked = lock.packages[piEnv];
	assert.equal(locked?.[0], `${piEnv}@${daemonPin.version}`, "bun.lock pi-env version");
	assert.equal(locked?.[3], daemonPin.integrity, "bun.lock pi-env integrity");
	assert.equal(
		lock.packages["@earendil-works/pi-roam"][2].dependencies[piEnv],
		daemonPin.version,
		"locked connector pi-env version",
	);
	assert.equal(connector.dependencies[piEnv], daemonPin.version, "installed connector pi-env version");
	assert.equal(daemon.name, piEnv);
	assert.equal(daemon.version, daemonPin.version, "installed pi-env version");
	assert.equal(daemon.license, "MIT", "review the upstream pi-env license");
}

export function validateElf(header, arch, path) {
	assert.ok(Object.hasOwn(architectures, arch), `unsupported Linux architecture: ${arch}`);
	assert.ok(
		header.length >= 64 &&
			header.subarray(0, 7).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1])) &&
			(header[7] === 0 || header[7] === 3) &&
			[2, 3].includes(header.readUInt16LE(16)) &&
			header.readUInt32LE(20) === 1,
		`${path}: expected a little-endian 64-bit Linux ELF executable`,
	);
	assert.equal(header.readUInt16LE(18), architectures[arch].machine, `${path}: wrong ELF architecture for ${arch}`);
}

export function validateExecutable(path, arch, name, version) {
	validateElf(readFileSync(path), arch, path);
	assert.equal(
		execFileSync(path, ["--version"], { encoding: "utf8", timeout: 5000 }),
		`${name} ${version}\n`,
		`${name} --version`,
	);
}

// Some published crates omit upstream license files. Keep the exception exact
// to the crate version so a lockfile change cannot use stale notices silently.
const licenseFallbacks = {
	"enum-assoc@1.5.0": ["Apache-2.0", "Griffin O'Neill; Cargo.toml declares MIT OR Apache-2.0."],
	"iroh-base@1.7.0": ["iroh-1.7.0.MIT", "n0-computer/iroh@21eba9a79aacee3542db5ca2e820c8414e36f26f/LICENSE-MIT"],
	"iroh-dns@1.7.0": ["iroh-1.7.0.MIT", "n0-computer/iroh@21eba9a79aacee3542db5ca2e820c8414e36f26f/LICENSE-MIT"],
	"iroh-metrics-derive@1.0.1": [
		"n0-2026.MIT",
		"n0-computer/iroh-metrics@a9afb7cd49bb3804fffefec61647993851f9b8c8/LICENSE-MIT",
	],
	"n0-error-macros@1.0.3": [
		"n0-2026.MIT",
		"n0-computer/n0-error@43c4be4c27ad4601b722ad2b97dc85b768756ac9/LICENSE-MIT",
	],
	"netwatch@0.20.3": [
		"netwatch-0.20.3.MIT",
		"n0-computer/net-tools@900a2e64d244f21bbf0dfd610506d511fae5a45a/LICENSE-MIT",
	],
	// Bonjour (iroh-mdns-peer-lookup) transitive crates that omit their
	// license files. Dual-licensed crates take the Apache-2.0 option.
	"agnostic-io@0.2.0": ["Apache-2.0", "al8n/agnostic; Cargo.toml declares MIT OR Apache-2.0."],
	"agnostic-lite@0.6.2": ["Apache-2.0", "al8n/agnostic; Cargo.toml declares MIT OR Apache-2.0."],
	"agnostic-net@0.3.1": ["Apache-2.0", "al8n/agnostic; Cargo.toml declares MIT OR Apache-2.0."],
	"builder-pattern@0.4.2": [
		"builder-pattern-0.4.2.MIT",
		"SeokminHong/builder-pattern LICENSE; Cargo.toml declares MIT.",
	],
	"builder-pattern-macro@0.4.2": [
		"builder-pattern-0.4.2.MIT",
		"SeokminHong/builder-pattern LICENSE; Cargo.toml declares MIT.",
	],
	"hick@0.2.0": ["Apache-2.0", "al8n/hick; Cargo.toml declares MIT OR Apache-2.0."],
	"hick-reactor@0.2.0": ["Apache-2.0", "al8n/hick; Cargo.toml declares MIT OR Apache-2.0."],
	"hick-trace@0.1.0": ["Apache-2.0", "al8n/hick; Cargo.toml declares MIT OR Apache-2.0."],
	"hick-udp@0.1.0": ["Apache-2.0", "al8n/hick; Cargo.toml declares MIT OR Apache-2.0."],
	"mdns-proto@0.3.0": ["Apache-2.0", "al8n/hick; Cargo.toml declares MIT OR Apache-2.0."],
	"portmapper@0.20.3": ["Apache-2.0", "n0-computer/net-tools; Cargo.toml declares MIT OR Apache-2.0."],
};

export function nativeDependencies({ packages, resolve: graph }) {
	const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
	const dependencies = new Set([graph.root]);
	for (const id of dependencies) {
		for (const dep of nodes.get(id).deps) {
			if (dep.dep_kinds.some(({ kind }) => kind !== "dev")) dependencies.add(dep.pkg);
		}
	}
	dependencies.delete(graph.root);
	const result = packages.filter((p) => dependencies.has(p.id));
	assert.equal(result.length, dependencies.size, "incomplete Cargo dependency graph");
	return result.sort((a, b) => (a.id < b.id ? -1 : Number(a.id > b.id)));
}

export function productionPackages(packages, tree) {
	const [root, ...lines] = tree.trimEnd().split("\n");
	assert.ok(root.startsWith("pi-roam-hydra v") && lines.length, "missing production dependency tree");
	const expected = new Set(lines.map((line) => line.replace(/ \(\*\)$/, "").replace(/ \(proc-macro\)$/, "")));
	const result = packages.filter((pkg) => expected.has(`${pkg.name} v${pkg.version}`));
	assert.equal(result.length, expected.size, "incomplete production dependency list");
	for (const pkg of result) assert.ok(expected.delete(`${pkg.name} v${pkg.version}`), "ambiguous package source");
	return result;
}

function noticePath(dir, file) {
	const inside = (path) => {
		const name = relative(dir, path);
		assert.ok(name && !isAbsolute(name) && name !== ".." && !name.startsWith(`..${sep}`), "notice outside crate");
		return name;
	};
	const path = resolve(dir, file);
	const name = inside(path);
	const found = realpathSync(path);
	inside(found);
	assert.ok(statSync(found).isFile(), "crate notice is not a regular file");
	return { name, found };
}

export function cargoNotice(pkg) {
	const dir = realpathSync(dirname(pkg.manifest_path));
	const files = readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter(
			(f) =>
				f.isFile() &&
				/^(licen[cs]e|copying|copyright|notice|unlicense|authors|third[_-]party[_-]notices)(?:[_.-].*)?$/i.test(
					f.name,
				),
		)
		.map((f) => relative(dir, join(f.parentPath, f.name)));
	if (pkg.license_file) files.push(pkg.license_file);
	const id = `${pkg.name}@${pkg.version}`;
	const paths = new Map(
		files.map((file) => {
			const { name, found } = noticePath(dir, file);
			return [name, found];
		}),
	);
	let notices = [...paths.keys()].sort().map((name) => `${name}:\n\n${text(paths.get(name)).trimEnd()}`);
	// A placeholder is not a license, and this guard still refuses one
	// for every crate except the single temporary exception below.
	// Rui's decision, 2027-01-02: keep iroh-mdns-peer-lookup 0.1.2 as-is
	// for Bonjour ("the license will get sorted"), poke upstream
	// (https://codeberg.org/nfnitloop/sned) to pick a licence, and
	// remove the crate and this exception if the licence lands
	// unfavourable or is not sorted. The exception is exact-version
	// only: any other version, or any other TBD placeholder, still
	// fails here. It records the absence of a licence; it is not a
	// licence grant and must not be read as one.
	const temporaryException = id === "iroh-mdns-peer-lookup@0.1.2";
	if (notices.some((notice) => /^[^:]*:\n\nTBD\b/.test(notice))) {
		assert.ok(temporaryException, `${id}: supply a reviewed license notice`);
		notices = [
			"Temporary licence exception (Rui, 2027-01-02): upstream " +
				"iroh-mdns-peer-lookup 0.1.2 ships LICENSE as \"TBD (open to " +
				"suggestions)\" and declares no licence. Hydra ships it for " +
				"Bonjour pending upstream picking a licence " +
				"(https://codeberg.org/nfnitloop/sned); if the licence lands " +
				"unfavourable or is not sorted, the crate and this exception " +
				"are removed. This notice is not a licence grant.",
			...notices,
		];
	}
	// An ancillary notice in a subdirectory does not replace the crate's license.
	if (!pkg.license_file && !files.some((file) => /^(licen[cs]e|copying|unlicense)[^/]*$/i.test(file))) {
		const fallback = licenseFallbacks[id];
		assert.ok(
			fallback && (pkg.license === "MIT OR Apache-2.0" || pkg.license === "MIT"),
			`${id}: supply a reviewed license notice`,
		);
		notices = [`${fallback[1]}\n\n${text(join(src, "release-licenses", fallback[0])).trimEnd()}`, ...notices];
	}
	assert.ok(pkg.license || pkg.license_file, `${id}: missing license metadata`);
	return `${id} — ${pkg.license ?? pkg.license_file}\n${pkg.repository ?? pkg.source}\n\n${notices.join("\n\n")}`;
}

function copyRustNotices(dest) {
	const sysroot = execFileSync("rustc", ["--print", "sysroot"], { encoding: "utf8" }).trim();
	const docs = join(sysroot, "share/doc/rust");
	const output = join(dest, "RUST-COPYRIGHT.html");
	copyFileSync(join(docs, "COPYRIGHT-library.html"), output);
	chmodSync(output, 0o644);
	return ["MIT", "Apache-2.0"].map((id) => text(join(docs, "licenses", `${id}.txt`)).trimEnd()).join("\n\n");
}

function stage(arch, binary, dest) {
	assert.ok(Object.hasOwn(architectures, arch), `unsupported Linux architecture: ${arch}`);
	assert.equal(process.platform, "linux", "package on Linux");
	assert.equal(process.arch, arch, "package and test on the target architecture");
	const version = versionFor();
	const envDir = join(root, "node_modules", piEnv);
	validateDaemonPackage(
		Bun.JSONC.parse(text(join(root, "bun.lock"))),
		json(join(root, "node_modules/@earendil-works/pi-roam/package.json")),
		json(join(envDir, "package.json")),
	);

	for (const [file, from, mode] of [
		[hydra, binary, 0o755],
		["pi-env", join(envDir, `bin/pi-env-linux-${arch}/pi-env`), 0o755],
		["LICENSE", join(root, "LICENSE"), 0o644],
		["SKILL.md", join(root, "plugins/hydra/skills/hydra-provision/SKILL.md"), 0o644],
		...["install-android.sh", "install-android.py", "pi-hydra-boot.sh", "termux_hydra.py"].map((file) => [
			file,
			join(src, "android", file),
			0o644,
		]),
		...["install.sh", "run-env"].map((file) => [file, join(src, file), 0o755]),
		...[
			"LICENSE.pi-env",
			"pi-hydra.service",
			"pi-hydra@.service",
			"pi-hydra-env.socket",
			"pi-hydra-env@.service",
		].map((file) => [file, join(src, file), 0o644]),
	]) {
		copyFileSync(from, join(dest, file));
		chmodSync(join(dest, file), mode);
	}
	for (const file of ["LICENSE", "LICENSE.pi-env"])
		assert.match(text(join(dest, file)), /Permission is hereby granted/);
	const upstreamNotice = join(envDir, "THIRD_PARTY_NOTICES.md");
	assert.equal(sha256(upstreamNotice), daemonPin.noticesSha256, "review pi-env third-party notices");
	assert.equal(sha256(join(dest, "pi-env")), daemonPin.sha256[arch], "pi-env binary integrity");
	validateExecutable(join(dest, "pi-env"), arch, "pi-env", daemonPin.version);
	validateExecutable(join(dest, hydra), arch, hydra, version);

	const metadata = JSON.parse(
		execFileSync(
			"cargo",
			[
				"metadata",
				"--format-version",
				"1",
				"--locked",
				"--offline",
				"--manifest-path",
				cargoManifest,
				"--filter-platform",
				architectures[arch].target,
			],
			{ maxBuffer: 32 * 1024 * 1024 },
		),
	);
	// `metadata` unions features enabled by dev-dependencies (our local relay
	// server) into shared packages. Use Cargo's production-only resolution for
	// the archive, and require an unambiguous notice for every listed package.
	const tree = execFileSync(
		"cargo",
		[
			"tree",
			"--locked",
			"--offline",
			"--manifest-path",
			cargoManifest,
			"--target",
			architectures[arch].target,
			"--edges",
			"normal,build",
			"--prefix",
			"none",
			"--format",
			"{p}",
		],
		{ encoding: "utf8" },
	);
	const notices = productionPackages(nativeDependencies(metadata), tree).map(cargoNotice);
	const rustLicenses = copyRustNotices(dest);
	writeFileSync(
		join(dest, "THIRD_PARTY_NOTICES"),
		`${[
			"Dependency notices for this native Linux Hydra archive",
			`pi-env ${daemonPin.version}: see LICENSE.pi-env. Upstream third-party notices follow.`,
			text(upstreamNotice).trimEnd(),
			"Rust standard library: see RUST-COPYRIGHT.html for copyright and dependency notices.",
			rustLicenses,
			"Cargo dependencies (native normal and build graph):",
			notices.join("\n\n----------------------------------------\n\n"),
		].join("\n\n")}\n`,
		{ mode: 0o644 },
	);
	writeFileSync(
		join(dest, "RELEASE.json"),
		`${JSON.stringify(
			{
				name: hydra,
				version,
				os: "linux",
				arch,
				sha256: sha256(join(dest, hydra)),
				piEnv: { name: piEnv, version: daemonPin.version, sha256: daemonPin.sha256[arch] },
			},
			null,
			2,
		)}\n`,
		{ mode: 0o644 },
	);
}

if (import.meta.main) {
	const [command, ...args] = process.argv.slice(2);
	if (command === "version" && args.length <= 1) console.log(versionFor(args[0]));
	else if (command === "stage" && args.length === 3) stage(...args);
	else throw new Error("usage: bun release.mjs version [TAG] | stage ARCH BINARY DEST");
}
