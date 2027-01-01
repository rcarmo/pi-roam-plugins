import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context, type Reference, until, Workspace } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, person, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import {
	type RepositoryId,
	RepositoryKind,
	RepositoryKindV1,
	RepositoryKindV2,
	RepositoryKindV3,
	RepositoryKindV4,
	type RepositorySummaryV2,
	ResticDraft,
} from "../contract.ts";
import { migrateRepositoryRecord } from "../server.ts";

// Fingerprint computed by importing the untouched contract.ts at merge f21917c (Restic 0.1.0).
const RELEASED_FINGERPRINT = "2307606f30301114";
// Fingerprint computed by importing the untouched contract.ts at c6c63a1 (Restic 0.2.0).
const SNAPSHOT_TOOLS_FINGERPRINT = "8cf660e74af86f42";
const SCHEDULE_FINGERPRINT = "7197899b03762924";
const ROTATION_FINGERPRINT = "2b33232525898100";
const password = "synthetic-restic-upgrade-317b9f";
const retention = { keepLast: 1, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 };

/** Optional: use `git archive f21917c package.json plugins/restic shared` extracted in a disposable directory,
 * and pass that directory as RESTIC_RELEASED_CATALOGUE with Restic on PATH to exercise the exact release server. */
async function stageFoundation(root: string, released?: string) {
	if (released) return copyRelease(root, released, "0.1.0");
	const plugin = await stagePlugin(root, "restic");
	// Stage the current manifests as the earliest release, whatever version they carry.
	for (const name of ["plugin.json", "package.json"]) {
		const path = join(plugin, name);
		const manifest = JSON.parse(await readFile(path, "utf8"));
		assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
		await writeFile(path, JSON.stringify({ ...manifest, version: "0.1.0" }));
	}
	await writeFile(join(plugin, "server.ts"), 'export { default } from "./test/fixtures/foundation-server.ts";\n');
}

async function copyRelease(root: string, released: string, version: string) {
	const manifest = JSON.parse(await readFile(join(released, "plugins", "restic", "plugin.json"), "utf8"));
	assert.equal(manifest.name, "rcarmo.restic");
	assert.equal(manifest.version, version);
	await mkdir(join(root, "plugins"), { recursive: true });
	await Promise.all([
		cp(join(released, "package.json"), join(root, "package.json")),
		cp(join(released, "plugins", "restic"), join(root, "plugins", "restic"), { recursive: true }),
		cp(join(released, "shared"), join(root, "shared"), { recursive: true }),
	]);
}

async function applyServer(server: TestServer) {
	const applied = await server.apply(context);
	const loaded = applied.steps.find((step) => step.name === "server")?.hosts.find((host) => host.kind === "reloaded");
	assert.ok(loaded?.kind === "reloaded");
	assert.deepEqual(loaded.report.failed, []);
}

test("keeps earlier wire fingerprints and evolves the same repository to version 5", () => {
	assert.equal(RepositoryKindV1.contract.version, 1);
	assert.equal(RepositoryKindV1.contract.fingerprint, RELEASED_FINGERPRINT);
	assert.equal(RepositoryKindV2.contract.version, 2);
	assert.equal(RepositoryKindV2.contract.fingerprint, SNAPSHOT_TOOLS_FINGERPRINT);
	assert.equal(RepositoryKind.contract.name, RepositoryKindV1.contract.name);
	assert.equal(RepositoryKind.contract.name, RepositoryKindV2.contract.name);
	assert.equal(RepositoryKindV3.contract.version, 3);
	assert.equal(RepositoryKindV3.contract.fingerprint, SCHEDULE_FINGERPRINT);
	assert.equal(RepositoryKind.contract.name, RepositoryKindV3.contract.name);
	assert.equal(RepositoryKindV4.contract.version, 4);
	assert.equal(RepositoryKindV4.contract.fingerprint, ROTATION_FINGERPRINT);
	assert.equal(RepositoryKind.contract.version, 5);
});

test("passes a populated v4 repository record through without losing data or its vault token", () => {
	const populated = {
		configRevision: 17,
		repository: "/srv/restic/projects",
		machine: "fixture-machine",
		paths: ["/srv/projects/"],
		retention,
		excludes: ["*.tmp", "cache/**"],
		tags: ["daily", "offsite"],
		secretToken: "sealed-v4-token",
		snapshots: [
			{
				id: "1".repeat(64),
				shortId: "11111111",
				time: "2026-12-31T00:00:00Z",
				hostname: "build-box",
				paths: ["/srv/projects"],
				tags: ["daily"],
			},
		],
		snapshotsAt: 1234,
		history: [
			{
				kind: "backup",
				trigger: "scheduled",
				startedAt: 1000,
				finishedAt: 1100,
				ok: true,
				exitCode: 0,
				summary: "complete",
			},
		],
	};
	assert.deepEqual(migrateRepositoryRecord(populated, 4), populated);
});

test(
	"live SDK apply upgrades repository records while keeping the v1 and v2 wires usable",
	{ timeout: 120_000 },
	async (t) => {
		const root = await mkdtemp(join(await realpath(tmpdir()), "restic-upgrade-"));
		let server: TestServer | undefined;
		t.after(async () => {
			try {
				await server?.close(context);
			} finally {
				await rm(root, { force: true, recursive: true });
			}
		});
		const staged = join(root, "catalogue");
		const released = process.env.RESTIC_RELEASED_CATALOGUE;
		// Optional exact #392 checkout, staged between v1 and v3. No production repository is used.
		const snapshotTools = process.env.RESTIC_SNAPSHOT_CATALOGUE;
		await stageFoundation(staged, released);
		server = await testServer({ plugins: [staged] }, context);
		const as = await owner(server, context);
		const client = await server.client(as, context);
		const { workspace, machine } = await server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const one = await ctx.get(OneThing, { kind: ThisDevice.name });
			return {
				workspace: await things.pi({}, ctx),
				machine: (await until(one.thing, Boolean, within("native This device", ctx))) as MachineId,
			};
		}, context);
		const source = join(root, "source");
		const repository = join(root, "repository");
		await mkdir(source);
		await writeFile(join(source, "example.txt"), "stored before apply");
		const thing = await client.root(async (ctx) => {
			const ws = await ctx.get(Workspace, { workspace });
			const draft = await ctx.get(ResticDraft, {});
			const credential = await draft.stageCredential({ password }, ctx);
			return (
				await ws.makeThing!(
					{
						kind: RepositoryKindV1.name,
						name: "Upgrade fixture",
						input: { ...credential, machine, repository, paths: [source], retention },
					},
					ctx,
				)
			).thing as RepositoryId;
		}, context);
		const params = { workspace, thing };
		// Keep the same explicitly held WebSocket reference across apply, both read and method capabilities.
		const old = await client.get(RepositoryKindV1.contract, params, context);
		const initial = await until(
			old.summary!,
			(value) => value.credentialConfigured,
			within("v1 credential sealed", context),
		);
		if (released) {
			assert.equal(
				(await old.init!({ expectedRevision: initial.configRevision, confirm: "init" }, context)).ok,
				true,
			);
			assert.equal((await old.backup!({}, context)).ok, true);
			assert.equal((await old.listSnapshots!({}, context)).snapshots.length, 1);
		}
		const before = await until(
			old.summary!,
			(value) => value.credentialConfigured && (!released || value.snapshots.length === 1),
			within("old persisted state", context),
		);
		assert.equal("excludes" in before, false);
		assert.equal("tags" in before, false);

		let v2: Reference<typeof RepositoryKindV2.contract> | undefined;
		let v2Record: RepositorySummaryV2 = { ...before, excludes: [], tags: [] };
		if (snapshotTools) {
			await copyRelease(staged, snapshotTools, "0.2.0");
			await applyServer(server);
			v2 = await client.get(RepositoryKindV2.contract, params, context);
			const v2Ready = await until(
				v2.summary!,
				(value) => value.credentialConfigured,
				within("v2 migrated from v1", context),
			);
			assert.deepEqual(v2Ready, v2Record);
			v2Record = await v2.setRepository!(
				{ expectedRevision: v2Ready.configRevision, excludes: ["*.cache"], tags: ["v2-fixture"] },
				context,
			);
		}

		await stagePlugin(staged, "restic");
		await applyServer(server);
		v2 ??= await client.get(RepositoryKindV2.contract, params, context);

		const current = await client.get(RepositoryKind.contract, params, context);
		const migrated = await until(
			current.summary!,
			(value) => value.credentialConfigured,
			within("upgraded record", context),
		);
		assert.deepEqual(migrated, v2Record);
		assert.deepEqual(
			await until(v2.summary!, (value) => value.credentialConfigured, within("v2 hold after v4 apply", context)),
			v2Record,
		);
		assert.equal(v2.browseSnapshot !== undefined, true);
		assert.equal("schedule" in v2, false);
		assert.ok(current.browseSnapshot && current.previewRestore && current.diffSnapshots);
		assert.equal(
			(await until(old.summary!, (value) => value.credentialConfigured, within("v1 hold after apply", context)))
				.configRevision,
			v2Record.configRevision,
		);

		if (released) {
			const snapshot = migrated.snapshots[0]!;
			assert.ok(snapshot);
			const opened = until(
				current.summary!,
				(value) => value.running === "browse",
				within("v2 browse in progress", context),
			);
			const listingCall = current.browseSnapshot!(
				{ snapshotId: snapshot.id, directory: source, expectedRevision: migrated.configRevision },
				context,
			);
			const [listing] = await Promise.all([
				listingCall,
				opened.then(() => {
					assert.equal(old.summary!.value.running, null);
					assert.equal(old.summary!.value.progress, null);
				}),
			]);
			assert.ok(listing.entries.some(({ path }) => path === join(source, "example.txt")));
			assert.equal(
				(await old.check!({}, context)).ok,
				true,
				"v1 still unlocks the existing repository without resealing",
			);
			const target = join(root, "restored");
			assert.equal(
				(
					await old.restore!(
						{
							snapshotId: snapshot.id,
							expectedRevision: migrated.configRevision,
							target,
							confirm: snapshot.shortId,
						},
						context,
					)
				).ok,
				true,
			);
			assert.equal(await readFile(join(target, source, "example.txt"), "utf8"), "stored before apply");
		} else {
			// Runner's path error is after withSecret opened the old vault token and parsed its payload.
			await assert.rejects(old.check!({}, context), /canonical path without symlinks or aliases/);
		}

		const tagged = await until(
			current.summary!,
			(value) => value.history[0]?.trigger === "manual",
			within("v3 trigger in history", context),
		);
		const currentRow = tagged.history[0]!;
		const { trigger: _trigger, ...legacyRow } = currentRow;
		const [projectedV1, projectedV2] = await Promise.all([
			until(
				old.summary!,
				(value) => value.history[0]?.startedAt === currentRow.startedAt,
				within("v1 history projected", context),
			),
			until(
				v2.summary!,
				(value) => value.history[0]?.startedAt === currentRow.startedAt,
				within("v2 history projected", context),
			),
		]);
		assert.deepEqual(projectedV1.history[0], legacyRow);
		assert.deepEqual(projectedV2.history[0], legacyRow);

		const options = { excludes: ["*.tmp"], tags: ["upgrade"] };
		const configured = await v2.setRepository!({ expectedRevision: migrated.configRevision, ...options }, context);
		const edited = await old.setRepository!(
			{ expectedRevision: configured.configRevision, retention: { ...retention, keepLast: 3 } },
			context,
		);
		assert.equal(edited.configRevision, configured.configRevision + 1);
		assert.equal(edited.credentialConfigured, true);
		assert.equal("excludes" in edited, false);
		assert.equal("tags" in edited, false);
		const latest = await until(
			current.summary!,
			(row) => row.configRevision === edited.configRevision,
			within("v1 partial edit", context),
		);
		assert.equal("trigger" in configured.history[0]!, false);
		assert.equal("trigger" in edited.history[0]!, false);
		assert.deepEqual(
			{ ...latest, history: latest.history.map(({ trigger: _trigger, ...row }) => row) },
			{ ...edited, ...options },
		);
		await assert.rejects(
			old.setRepository!({ expectedRevision: configured.configRevision, retention }, context),
			/settings changed/,
		);

		const viewer = await person(server, { name: "Reader", in: [workspace], role: "viewer" }, context);
		const readClient = await server.client(viewer, context);
		const oldReader = await readClient.get(RepositoryKindV1.contract, params, context);
		const newReader = await readClient.get(RepositoryKind.contract, params, context);
		assert.ok(oldReader.summary && newReader.browseSnapshot);
		assert.equal(oldReader.setRepository, undefined);
		assert.equal(newReader.restore, undefined);

		const stagedAgain = await (await client.get(ResticDraft, {}, context)).stageCredential({ password }, context);
		const replaced = await old.setCredential!({ ...stagedAgain, expectedRevision: latest.configRevision }, context);
		assert.equal(replaced.credentialConfigured, true);
		assert.equal("tags" in replaced, false);
		const cleared = await old.clearCredential!({ expectedRevision: replaced.configRevision }, context);
		assert.equal(cleared.credentialConfigured, false);
		assert.equal("excludes" in cleared, false);
		assert.deepEqual(server.errors, []);
	},
);

test("live apply preserves a populated v4 record and its sealed credential", { timeout: 120_000 }, async (t) => {
	const root = await mkdtemp(join(await realpath(tmpdir()), "restic-v4-upgrade-"));
	let server: TestServer | undefined;
	t.after(async () => {
		try {
			await server?.close(context);
		} finally {
			await rm(root, { force: true, recursive: true });
		}
	});
	const staged = join(root, "catalogue");
	const plugin = await stagePlugin(staged, "restic");
	await writeFile(join(plugin, "server.ts"), 'export { default } from "./test/fixtures/rotation-v4-server.ts";\n');
	server = await testServer({ plugins: [staged] }, context);
	const as = await owner(server, context);
	const client = await server.client(as, context);
	const source = join(root, "source");
	await mkdir(source);
	const { workspace, machine } = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const one = await ctx.get(OneThing, { kind: ThisDevice.name });
		return { workspace: await things.pi({}, ctx), machine: (await until(one.thing, Boolean, ctx)) as MachineId };
	}, context);
	const thing = await client.root(async (ctx) => {
		const credential = await (await ctx.get(ResticDraft, {})).stageCredential({ password }, ctx);
		const ws = await ctx.get(Workspace, { workspace });
		return (
			await ws.makeThing!(
				{
					kind: RepositoryKindV4.name,
					name: "v4 record fixture",
					input: {
						...credential,
						machine,
						repository: "/srv/restic/projects",
						paths: [source],
						retention,
						excludes: ["*.tmp"],
						tags: ["daily"],
					},
				},
				ctx,
			)
		).thing as RepositoryId;
	}, context);
	const params = { workspace, thing };
	const old = await client.get(RepositoryKindV4.contract, params, context);
	const before = await until(old.summary!, (value) => value.credentialConfigured, within("v4 sealed record", context));
	assert.equal(before.configRevision, 17);
	assert.deepEqual(before.excludes, ["*.tmp"]);
	assert.deepEqual(before.tags, ["daily"]);
	assert.equal(before.snapshots.length, 1);
	assert.equal(before.history[0]?.trigger, "scheduled");
	await stagePlugin(staged, "restic");
	await applyServer(server);
	const current = await client.get(RepositoryKind.contract, params, context);
	const after = await until(
		current.summary!,
		(value) => value.credentialConfigured,
		within("v5 retained record", context),
	);
	assert.deepEqual(after, before);
	assert.ok(current.backup, "the retained sealed credential remains usable through the v5 server");
});
