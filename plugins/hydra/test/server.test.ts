import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, type SessionId, sessionOf, until } from "@earendil-works/pi-roam/v1";
import { builtInPlugin, kindServer, pluginFacet, within } from "@earendil-works/pi-roam/v1/testing";
import { Hydra, type HydraId } from "../contract.ts";
import { invite, slotOf } from "../invite.ts";
import { LinkMetrics } from "../metrics.ts";
import { Targets } from "../own.ts";
import { hydraPlugin } from "../plugin.ts";
import server from "../server.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const distribution = `127.0.0.1:41234 https://example.invalid/release ${"a".repeat(64)} ${"b".repeat(64)}`;
const pairingOptions = { mode: "direct", relay: "", rendezvous: false };
it("only owners pair or revoke; live path is redacted and deletion retires the slot", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "hydra-test-"));
	const prev = process.env.PI_HYDRA_DIR;
	process.env.PI_HYDRA_DIR = dir;
	t.after(async () => {
		if (prev === undefined) delete process.env.PI_HYDRA_DIR;
		else process.env.PI_HYDRA_DIR = prev;
		await rm(dir, { recursive: true, force: true });
	});
	await writeFile(join(dir, "public"), "0".repeat(64));
	await writeFile(join(dir, "distribution"), distribution);
	const k = await kindServer({ root, name: hydraPlugin.name, server }, Hydra, ctx, [
		await pluginFacet(builtInPlugin("environments"), "server", ctx),
	]);
	try {
		const admin = await k.person("Owner");
		const editor = await k.person("Editor");
		const make = (person: typeof admin.person) =>
			k.things.make(
				{ kind: Hydra.name, name: "test", workspace: k.pi, input: {}, by: { kind: "person", person } },
				ctx,
			);
		await assert.rejects(make(editor.person));
		await k.things.setOwner({ person: admin.person, owner: true }, ctx);
		const thing = (await make(admin.person)) as HydraId;
		const session = "test-worker" as SessionId;
		const principal = { kind: "worker", session } as const;
		const diagnostics = (caller: typeof principal | typeof editor) =>
			k.host.root(
				async (c) => {
					const metrics = await c.get(LinkMetrics, { workspace: k.pi, machine: thing, scale: "day" });
					await until(metrics.report, (report) => report.path === "unpaired", within("an unpaired status", c));
				},
				ctx,
				{ principal: caller },
			);
		await diagnostics(editor);
		await k.role(k.pi, thing, { kind: "person", person: editor.person }, "none");
		await assert.rejects(diagnostics(editor));
		await k.role(k.pi, thing, { kind: "person", person: editor.person }, "editor");
		const grantForWorker = () =>
			k.host.root(
				async (c) => (await c.get(Targets, { workspace: k.pi, machine: thing, binding: "fixture" })).open(c),
				ctx,
				{
					principal,
				},
			);
		await k.role(k.pi, thing, { kind: "agent", session }, "none");
		await assert.rejects(grantForWorker());
		await k.role(k.pi, thing, { kind: "agent", session }, "editor");
		await assert.rejects(diagnostics(principal));
		const workspace = await k.workspace(session);
		const linkSession = sessionOf(workspace);
		const linkMachine = (await k.things.make(
			{
				kind: Hydra.name,
				workspace,
				name: "Diagnostics fixture",
				input: {},
				by: { kind: "person", person: admin.person },
			},
			ctx,
		)) as HydraId;
		const linkParty = { kind: "agent", session: linkSession } as const;
		await k.role(workspace, workspace, linkParty, "editor");
		const readLink = () =>
			k.host.root(
				async (c) => {
					const ref = await c.get(LinkMetrics, { workspace, machine: linkMachine, scale: "hour" });
					return await until(ref.report, (report) => report.path !== "loading", within("worker diagnostics", c));
				},
				ctx,
				{ principal: { kind: "worker", session: linkSession } },
			);
		assert.deepEqual(await readLink(), { path: "unpaired", samples: [] });
		await k.role(workspace, linkMachine, linkParty, "none");
		await assert.rejects(readLink(), /access denied/i);
		await assert.rejects(grantForWorker());
		await k.holding(principal, k.pi, thing, async (ref) => {
			assert.equal(typeof ref.inviteRecord, "undefined");
			assert.equal(typeof ref.inviteWith, "undefined");
		});
		const initialPin = join(dir, slotOf(thing), "peer");
		await writeFile(initialPin, "temporary pairing", { mode: 0o600 });
		await k.host.root(
			async (c) => {
				const target = await c.get(Targets, { workspace: k.pi, machine: thing, binding: "fixture" });
				const grant = await target.open(c);
				assert.ok((await stat(grant)).isSocket());
				await k.role(k.pi, thing, { kind: "agent", session }, "none");
				for (
					let i = 0;
					i < 100 &&
					(await stat(grant).then(
						() => true,
						() => false,
					));
					i++
				)
					await new Promise((r) => setTimeout(r, 20));
				await assert.rejects(stat(grant), { code: "ENOENT" });
			},
			ctx,
			{ principal },
		);
		await rm(initialPin);
		await k.holding(editor, k.pi, thing, async (ref, c) => {
			assert.ok(ref.invite && ref.inviteWith && ref.inviteRecord);
			await assert.rejects(ref.invite(c));
			await assert.rejects(ref.inviteWith(pairingOptions, c));
			await assert.rejects(ref.inviteRecord(pairingOptions, c));
		});
		await rm(join(dir, "distribution"));
		const folder = join(dir, slotOf(thing));
		const grant = join(folder, "invite");
		await assert.rejects(stat(grant), { code: "ENOENT" });
		await k.holding(admin, k.pi, thing, async (ref, c) => {
			assert.ok(ref.invite && ref.inviteWith && ref.inviteRecord && ref.setupMode);
			await until(ref.setupMode, (value) => value === "unavailable", within("missing distribution", c));
			await writeFile(join(dir, "distribution"), distribution);
			await until(ref.setupMode, (value) => value === "direct", within("configured while held", c));
			const command = await ref.invite(c);
			assert.ok(command.includes("x86_64") && command.includes("aarch64") && !command.includes("--user"));
			const legacy = await ref.inviteWith(pairingOptions, c);
			assert.ok(legacy.includes("sh ./install.sh --name 00000000 <<") && !legacy.includes("--user"));
			const firstTicket = await readFile(grant, "utf8");
			for (const executionUser of ["root", "pi-hydra-link", "A", "-x", "x;id", "x\n", "x ", "x".repeat(33)]) {
				const options = { ...pairingOptions, executionUser };
				await assert.rejects(ref.inviteWith(options, c));
				await assert.rejects(ref.inviteRecord(options, c));
				assert.equal((await readFile(grant, "utf8")) === firstTicket, true);
			}
			for (const label of ["-lab", "lab-", "Lab", "current", "previous", "lab pi", "x".repeat(33)]) {
				const options = { ...pairingOptions, label };
				await assert.rejects(ref.inviteWith(options, c));
				await assert.rejects(ref.inviteRecord(options, c));
				assert.equal((await readFile(grant, "utf8")) === firstTicket, true);
			}
			const manual = await ref.inviteRecord({ ...pairingOptions, executionUser: "_test-2", label: "lab-pi" }, c);
			const secondTicket = await readFile(grant, "utf8");
			assert.notEqual(firstTicket, secondTicket);
			assert.equal(manual === `${"0".repeat(64)} 127.0.0.1:41234 ${slotOf(thing)} ${secondTicket}`, true);
			const fresh = await ref.inviteWith({ ...pairingOptions, executionUser: "_test-2", label: "lab-pi" }, c);
			assert.ok(fresh.includes("sh ./install.sh --user _test-2 --name lab-pi"));
			assert.equal(fresh.includes(secondTicket), false);
		});
		const pin = join(folder, "peer");
		const syntheticPeer = "2".repeat(64);
		const history = join(folder, "history.v1");
		let path = "relay\n";
		let report = "relay\n";
		const probes: string[] = [];
		const peer = createServer((socket) =>
			socket.once("data", (frame) => {
				const request = frame.toString();
				probes.push(request);
				socket.end(request.startsWith("?") ? path : report);
			}),
		);
		peer.listen(join(dir, "connect"));
		await once(peer, "listening");
		t.after(() => new Promise<void>((resolve, reject) => peer.close((error) => (error ? reject(error) : resolve()))));
		const first = await readFile(grant, "utf8");
		assert.equal(first.length, 64);
		assert.equal((await stat(grant)).mode & 0o077, 0);
		const command = await invite(dir, thing);
		assert.ok(!command.includes(first));
		await k.holding(admin, k.pi, thing, async (ref, c) => {
			assert.ok(ref.paired && ref.linkPath && ref.pairingRevision && ref.revoke && ref.invite);
			assert.ok(ref.suggestedLabel && ref.orphanedLabel);
			await until(ref.suggestedLabel, (value) => value === "00000000", within("derived suggested label", c));
			assert.equal(ref.paired.value, false);
			await until(ref.linkPath, (value) => value === "unpaired", within("unpaired before claiming", c));
			assert.equal(probes.length, 0);
			await assert.rejects(ref.revoke(0, c));
			await writeFile(pin, syntheticPeer, { mode: 0o600 });
			await until(ref.linkPath, (value) => value === "relay", within("the live relay path", c));
			assert.ok(probes.length > 0);
			assert.ok(probes.every((frame) => frame === `?${slotOf(thing)}`));
			await k.role(k.pi, thing, { kind: "person", person: editor.person }, "viewer");
			await k.host.root(
				async (reader) => {
					const hour = await reader.get(LinkMetrics, { workspace: k.pi, machine: thing, scale: "hour" });
					const week = await reader.get(LinkMetrics, { workspace: k.pi, machine: thing, scale: "week" });
					await until(hour.report, (value) => value.path === "relay", within("hourly diagnostics", reader));
					await until(week.report, (value) => value.path === "relay", within("weekly diagnostics", reader));
					const start = probes.length;
					report = "direct\n3600 3601 direct 1234 3000 125000 3000 2500 1000 0 65536000\n";
					try {
						await week.refresh(reader);
						const refreshed = await until(
							week.report,
							(value) => value.path === "direct",
							within("refreshed weekly diagnostics", reader),
						);
						assert.equal(refreshed.samples[0]?.rtt, 1.234);
						assert.equal(hour.report.value.path, "relay");
						assert.deepEqual(
							probes.slice(start).filter((frame) => !frame.startsWith("?")),
							[`W${slotOf(thing)}`],
						);
						await k.role(k.pi, thing, { kind: "person", person: editor.person }, "none");
						await until(week.state, (state) => state.kind !== "live", within("revoked read access", reader));
						await assert.rejects(week.refresh(reader));
						assert.deepEqual(
							probes.slice(start).filter((frame) => !frame.startsWith("?")),
							[`W${slotOf(thing)}`],
						);
					} finally {
						await k.role(k.pi, thing, { kind: "person", person: editor.person }, "editor");
					}
				},
				ctx,
				{ principal: editor },
			);
			const staleRevision = await until(ref.pairingRevision, Boolean, within("owner revision", c));
			assert.ok(staleRevision);
			await assert.rejects(invite(dir, thing), /Already paired/);
			await k.holding(editor, k.pi, thing, async (other, editorCtx) => {
				assert.ok(other.revoke && other.pairingRevision && other.linkPath);
				assert.equal(other.pairingRevision.value, 0);
				assert.equal(other.suggestedLabel?.value, "");
				assert.equal(other.orphanedLabel?.value, "");
				assert.equal(other.linkPath.value, "relay");
				await assert.rejects(other.revoke(staleRevision, editorCtx));
			});
			// Simulate a new pin generation with the same peer while an old
			// confirmation remains open in another tab.
			await writeFile(join(folder, ".new"), syntheticPeer, { mode: 0o600 });
			await rename(join(folder, ".new"), pin);
			await writeFile(history, "history");
			await assert.rejects(ref.revoke(staleRevision, c));
			assert.equal(await readFile(pin, "utf8"), syntheticPeer);
			assert.equal(await readFile(history, "utf8"), "history");
			// A malformed or incompatible parent is distinct from an offline peer.
			path = "https://private-origin.invalid/key";
			await until(ref.linkPath, (value) => value === "unavailable", within("a redacted failure", c));
			path = "offline\n";
			await until(ref.linkPath, (value) => value === "offline", within("the offline path", c));
			const revision = await until(
				ref.pairingRevision,
				(value) => value > 0 && value !== staleRevision,
				within("fresh revision", c),
			);
			assert.ok(revision);
			await ref.revoke(revision, c);
			for (const removed of [pin, grant, history]) await assert.rejects(stat(removed), { code: "ENOENT" });
			assert.ok((await stat(folder)).isDirectory());
			await until(ref.linkPath, (value) => value === "unpaired", within("unpaired after revoke", c));
			await until(ref.orphanedLabel, (value) => value === "00000000", within("orphaned namespace label", c));
			await assert.rejects(ref.revoke(revision, c));
			const fresh = await ref.invite(c);
			assert.ok(fresh.includes(await readFile(grant, "utf8")));
			assert.ok(!fresh.includes(first));
		});
		await k.things.remove({ thing, workspace: k.pi }, ctx);
		for (
			let i = 0;
			i < 100 &&
			(await stat(folder).then(
				() => true,
				() => false,
			));
			i++
		)
			await new Promise((r) => setTimeout(r, 20));
		await assert.rejects(stat(folder), { code: "ENOENT" });
	} finally {
		await k.close();
	}
});
