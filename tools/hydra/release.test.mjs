import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydraLockChanged } from "../../scripts/lib/hydra-lock-impact.ts";
import { planHydraChecks, routeHydra } from "../../scripts/route-hydra-checks.ts";
import {
	cargoNotice,
	daemonPin,
	nativeDependencies,
	productionPackages,
	validateDaemonPackage,
	validateElf,
	validateVersion,
} from "./release.mjs";

const version = "2.10.3";
const versionInputs = () => [
	{ name: "rcarmo.hydra", version },
	{ name: "pi-roam-hydra", version },
	{ name: "pi-roam-hydra", version },
	[
		{ name: "other", version: "2.0.0" },
		{ name: "pi-roam-hydra", version },
	],
];

test("separates Hydra native inputs, tooling-only checks and unrelated diffs", () => {
	const full = { native: true, tooling: true };
	const none = { native: false, tooling: false };
	const tooling = { native: false, tooling: true };
	for (const path of [
		"book/memo.md",
		"plugins/hydra/web.tsx",
		"plugins/hydra/README.md",
		"plugins/flint/test/flint-pane.test.tsx",
		"bun.lock",
	]) {
		assert.deepEqual(planHydraChecks([path]), none, path);
	}
	for (const path of [
		"shared/resource-dashboard/refresh.ts",
		"tools/hydra/Cargo.lock",
		"tools/hydra/install.sh",
		"tools/hydra/android/install-android.py",
		"plugins/hydra/grants.ts",
		"plugins/hydra/skills/hydra-provision/SKILL.md",
		"NODE_VERSION",
		"LICENSE",
	]) {
		assert.deepEqual(planHydraChecks([path]), full, path);
	}
	for (const path of [
		".github/workflows/hydra.yml",
		"tools/hydra/test-install.py",
		"tools/hydra/release.test.mjs",
		"tools/hydra/handoff-ssh.ts",
	]) {
		assert.deepEqual(planHydraChecks([path]), tooling, path);
	}
	assert.deepEqual(planHydraChecks(["bun.lock"], true), full);
	assert.deepEqual(routeHydra(".", "workflow_dispatch", "", ""), full);
	assert.throws(() => routeHydra(".", "push", "unavailable", ""), /verified Hydra routing endpoints/);
});

test("checks Hydra native dependency identity through hoisting, and refuses ambiguous lock evidence", () => {
	const env = "@earendil-works/pi-env";
	const sdk = "@earendil-works/pi-roam";
	const row = (id, dependencies = {}) => [id, "", { dependencies }, "fixture-integrity"];
	const old = {
		lockfileVersion: 2,
		configVersion: 1,
		workspaces: {
			"": { devDependencies: { [sdk]: "^1.12.0" } },
			"plugins/hydra": { name: "pi-roam-hydra", version: "1.2.1" },
		},
		packages: {
			[env]: row(`${env}@1.12.0`),
			[sdk]: row(`${sdk}@1.12.0`, { [env]: "1.12.0", tslib: "2.9.1" }),
			tslib: row("tslib@2.9.1"),
		},
	};
	const compare = (after) => hydraLockChanged(JSON.stringify(old), JSON.stringify(after));
	assert.equal(compare({ ...old, packages: { ...old.packages, pagedjs: row("pagedjs@0.4.3") } }), false);
	const rehoist = {
		...old,
		packages: { ...old.packages, [`${sdk}/tslib`]: old.packages.tslib, tslib: row("tslib@1.14.1") },
	};
	assert.equal(compare(rehoist), false);
	assert.equal(
		compare({ ...old, packages: { ...old.packages, [env]: [...old.packages[env].slice(0, 3), "changed"] } }),
		true,
	);
	assert.equal(
		compare({ ...old, packages: { ...old.packages, [sdk]: row(`${sdk}@1.12.0`, { [env]: "1.13.0" }) } }),
		true,
	);
	assert.equal(
		compare({ ...old, packages: { ...old.packages, [`pi-roam-hydra/${sdk}`]: row(`${sdk}@1.13.0`) } }),
		true,
	);
	assert.equal(compare({ ...old, overrides: { [env]: "1.13.0" } }), true);
	const missing = structuredClone(old);
	delete missing.packages[env];
	assert.throws(() => compare(missing), /Missing hoisted/);
	assert.throws(() => compare({ ...old, lockfileVersion: 90 }), /Unsupported Bun lock format/);
	assert.throws(() => hydraLockChanged("bad JSON", JSON.stringify(old)));
});

test("a release tag must match the plugin manifests, Rust manifest and locked package", () => {
	assert.equal(validateVersion(...versionInputs()), version);
	assert.equal(validateVersion(...versionInputs(), `pi-roam-hydra-v${version}`), version);
	for (const tag of [
		"",
		`v${version}`,
		`pi-roam-hydra-v${version}-rc.1`,
		"pi-roam-hydra-v2.10.4",
		`pi-roam-hydra-v${version}\n`,
	]) {
		assert.throws(() => validateVersion(...versionInputs(), tag), /Hydra release tag/);
	}
	const labels = [/version/, /Hydra package.json version/, /Hydra Cargo.toml version/, /Hydra Cargo.lock version/];
	for (const [i, label] of labels.entries()) {
		const inputs = versionInputs();
		(i === 3 ? inputs[i][1] : inputs[i]).version = "99.0.invalid";
		assert.throws(() => validateVersion(...inputs), label);
	}
	const inputs = versionInputs();
	inputs[0].version += "\n";
	assert.throws(() => validateVersion(...inputs), /version/);
});

test("pi-env must match the reviewed pin, locked connector and installed packages", () => {
	const name = "@earendil-works/pi-env";
	const roam = "@earendil-works/pi-roam";
	const connector = { dependencies: { [name]: daemonPin.version } };
	const daemon = { name, version: daemonPin.version, license: "MIT" };
	const lock = {
		packages: {
			[name]: [`${name}@${daemonPin.version}`, "", {}, daemonPin.integrity],
			[roam]: [`${roam}@${daemonPin.version}`, "", connector, "dummy-integrity"],
		},
	};
	validateDaemonPackage(lock, connector, daemon);
	const wrongIntegrity = structuredClone(lock);
	wrongIntegrity.packages[name][3] = "unreviewed";
	assert.throws(() => validateDaemonPackage(wrongIntegrity, connector, daemon), /bun.lock pi-env integrity/);
	const wrongConnector = structuredClone(lock);
	wrongConnector.packages[roam][2].dependencies[name] = "2.0.0";
	assert.throws(() => validateDaemonPackage(wrongConnector, connector, daemon), /locked connector pi-env version/);
	assert.throws(() => validateDaemonPackage(lock, { dependencies: {} }, daemon), /installed connector pi-env version/);
	assert.throws(
		() => validateDaemonPackage(lock, connector, { ...daemon, version: "2.0.0" }),
		/installed pi-env version/,
	);
	assert.throws(() => validateDaemonPackage(lock, connector, { ...daemon, license: "custom" }), /review the upstream/);
});

test("the reviewed pi-env pin matches the workspace lock and installed SDK", () => {
	const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
	validateDaemonPackage(
		Bun.JSONC.parse(read("bun.lock")),
		JSON.parse(read("node_modules/@earendil-works/pi-roam/package.json")),
		JSON.parse(read("node_modules/@earendil-works/pi-env/package.json")),
	);
	assert.ok(read("tools/hydra/install.sh").includes(`[ "$ev" = 'pi-env ${daemonPin.version}' ]`));
});

function elf(machine) {
	const header = Buffer.alloc(64);
	header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
	header.writeUInt16LE(3, 16);
	header.writeUInt16LE(machine, 18);
	header.writeUInt32LE(1, 20);
	return header;
}

test("Linux executables require a native ELF machine and a 64-bit little-endian executable header", () => {
	validateElf(elf(62), "x64", "test");
	validateElf(elf(183), "arm64", "test");
	assert.throws(() => validateElf(elf(62), "arm64", "test"), /wrong ELF architecture/);
	assert.throws(() => validateElf(elf(62), "__proto__", "test"), /unsupported Linux architecture/);
	assert.throws(() => validateElf(Buffer.alloc(12), "arm64", "test"), /expected.*64-bit/);
	for (const [offset, value] of [
		[4, 1],
		[5, 2],
		[7, 9],
		[16, 1],
	]) {
		const wrong = elf(62);
		wrong[offset] = value;
		assert.throws(() => validateElf(wrong, "x64", "test"), /expected.*64-bit/);
	}
});

test("notices follow native normal and build dependencies without dev-only packages", () => {
	const dep = (pkg, kind) => ({ pkg, dep_kinds: [{ kind }] });
	const node = (id, ...deps) => ({ id, deps });
	const graph = {
		root: "hydra",
		nodes: [
			node("hydra", dep("normal", null), dep("build", "build"), dep("dev", "dev")),
			node("normal", dep("transitive", null), dep("build", "build")),
			node("transitive"),
			node("build", dep("transitive", null)),
			node("dev", dep("dev-transitive", null)),
			node("dev-transitive"),
		],
	};
	const packages = graph.nodes.map(({ id }) => ({ id }));
	const collected = nativeDependencies({ packages, resolve: graph });
	assert.deepEqual(
		collected.map(({ id }) => id),
		["build", "normal", "transitive"],
	);
	assert.throws(
		() => nativeDependencies({ packages: packages.filter(({ id }) => id !== "normal"), resolve: graph }),
		/incomplete Cargo dependency graph/,
	);
});

test("declared notices must resolve to regular files inside the crate", () => {
	const root = mkdtempSync(join(tmpdir(), "hydra-notices-"));
	try {
		const dir = join(root, "crate");
		mkdirSync(dir);
		mkdirSync(join(dir, "docs"));
		writeFileSync(join(dir, "docs", "COPYING.txt"), "Example licence\n");
		writeFileSync(join(root, "outside.txt"), "Not a dependency notice\n");
		symlinkSync(join(root, "outside.txt"), join(dir, "out"));
		const manifest = { name: "crate", version: "1.0.0", manifest_path: join(dir, "Cargo.toml"), source: "fixture" };
		assert.match(cargoNotice({ ...manifest, license_file: "docs/COPYING.txt" }), /Example licence/);
		for (const license_file of ["../outside.txt", join(root, "outside.txt"), "out"]) {
			assert.throws(() => cargoNotice({ ...manifest, license_file }), /notice outside crate/);
		}
		assert.throws(() => cargoNotice({ ...manifest, license_file: "docs" }), /not a regular file/);
		writeFileSync(join(dir, "LICENSE"), "TBD (open to suggestions)\n");
		assert.throws(() => cargoNotice({ ...manifest, license_file: "LICENSE" }), /supply a reviewed license notice/);
		// The one temporary exception is exact-version only (Rui,
		// 2027-01-02): 0.1.2 passes with the exception notice recorded,
		// any other version of the same crate still fails.
		const bonjour = { ...manifest, name: "iroh-mdns-peer-lookup", license_file: "LICENSE" };
		assert.match(
			cargoNotice({ ...bonjour, version: "0.1.2" }),
			/Temporary licence exception \(Rui, 2027-01-02\).*not a licence grant/s,
		);
		assert.throws(
			() => cargoNotice({ ...bonjour, version: "0.1.3" }),
			/supply a reviewed license notice/,
		);
	} finally {
		rmSync(root, { force: true, recursive: true });
	}
});

test("exclude features enabled only by the fixture server, never omit a production package", () => {
	const items = [
		{ name: "iroh-relay", version: "1.7.0" },
		{ name: "fixture-only", version: "1" },
	];
	const tree = "pi-roam-hydra v0.1.0 (here)\niroh-relay v1.7.0\niroh-relay v1.7.0 (proc-macro) (*)\n";
	assert.deepEqual(productionPackages(items, tree), items.slice(0, 1));
	assert.throws(() => productionPackages(items, `${tree}missing v1\n`));
	assert.throws(() => productionPackages([], ""));
});
