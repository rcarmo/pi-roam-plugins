import assert from "node:assert/strict";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	admin,
	BACKGROUND_CONTEXT as ctx,
	Request,
	RequestInbox,
	type SessionId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { reconnectMachine } from "@earendil-works/pi-roam/v1/server/environments";
import {
	owner,
	person,
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { Hydra, type HydraId } from "../contract.ts";
import { invite, inviteRecord, provisionDistribution, provisionInvitation, slotOf } from "../invite.ts";
import { executeInstall } from "../provision.server.ts";
import { Provision, ProvisionReview, type ProvisionStatus } from "../provision-contract.ts";
import { archivePreparation } from "../setup.ts";
import { Fixture } from "./fixtures/provision-machine.ts";

it("requires a live owner approval, then installs once via private native stdin", { timeout: 90_000 }, async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "hydra-provision-"));
	const previous = process.env.PI_HYDRA_DIR;
	process.env.PI_HYDRA_DIR = dir;
	const parent = createServer((socket) => socket.end());
	t.after(async () => {
		if (previous === undefined) delete process.env.PI_HYDRA_DIR;
		else process.env.PI_HYDRA_DIR = previous;
		await new Promise<void>((resolve) => parent.close(() => resolve()));
		await rm(dir, { recursive: true, force: true });
	});
	parent.listen(join(dir, "connect"));
	await once(parent, "listening");
	await writeFile(join(dir, "public"), "0".repeat(64));
	const distribution = `auto https://release.invalid/hydra ${"1".repeat(64)} ${"2".repeat(64)}`;
	await writeFile(join(dir, "distribution"), distribution);
	await writeFile(join(dir, "trace"), "");
	await writeFile(join(dir, "writes"), "");
	await writeFile(join(dir, "mode"), "ok");
	const trace = async () =>
		(await readFile(join(dir, "trace"), "utf8"))
			.trim()
			.split("\n")
			.filter(Boolean)
			.map((row) => JSON.parse(row));
	const root = join(dir, "source");
	const plugin = await stagePlugin(root, "hydra");
	const fixture = join(dir, "fixture");
	await mkdir(fixture);
	await writeFile(
		join(fixture, "plugin.json"),
		JSON.stringify({
			name: "test.hydramachine",
			version: "0.0.1",
			title: "Mock transport",
			description: "A private native transport fixture.",
			requires: ["pi.environments"],
		}),
	);
	await copyFile(new URL("./fixtures/provision-machine.ts", import.meta.url), join(fixture, "server.ts"));
	const server = await testServer({ plugins: [root, fixture, TEST_MODEL_PROVIDER] }, ctx);
	try {
		const harness = await testHarness(server, { plugins: [plugin] }, ctx);
		try {
			const by = await owner(server, ctx);
			const other = await person(server, { name: "Workspace admin", in: [harness.workspace], role: admin }, ctx);
			const things = await thingsStore(server.host, ctx);
			const worker = { kind: "worker", session: harness.session } as const;
			const make = (kind: typeof Hydra.name | typeof Fixture.name, name: string) =>
				things.make(
					{ kind, name, workspace: harness.workspace, input: {}, by: { kind: "person", person: by.person } },
					ctx,
				);
			const machine = (await make(Hydra.name, "Hydra endpoint")) as HydraId;
			const transport = (await make(Fixture.name, "Trusted Linux guest")) as MachineId;
			const propose = (machine: HydraId, via = transport, execution_user?: string, namespace_label?: string) =>
				server.host.root(
					async (c) =>
						(await c.get(Provision, {})).propose(
							{
								machine,
								transport: via,
								...(execution_user === undefined ? {} : { execution_user }),
								...(namespace_label === undefined ? {} : { namespace_label }),
							},
							c,
						),
					ctx,
					{ principal: worker },
				);
			const status = (operation: string, principal: typeof worker | typeof by = worker) =>
				server.host.root(async (c) => (await c.get(Provision, {})).status({ operation }, c), ctx, {
					principal,
				});
			const review = () =>
				server.host.root(
					async (c) => {
						const inbox = await c.get(RequestInbox, {});
						const page = await inbox.page({ closed: false, limit: 10 }, c);
						const row = page.rows.find(
							(row) => row.type === ProvisionReview.name && row.workspace === harness.workspace,
						);
						assert.ok(row, "owner has a native review");
						return row;
					},
					ctx,
					{ principal: by },
				);
			const answer = (request: Awaited<ReturnType<typeof review>>["request"], allow: boolean, principal = by) =>
				server.host.root(async (c) => (await c.get(Request, { request })).answer!({ answer: { allow } }, c), ctx, {
					principal,
				});
			const finished = async (operation: string, expected: ProvisionStatus) => {
				for (let i = 0; i < 120; i++) {
					const current = (await status(operation)).status;
					if (current !== "awaiting approval" && current !== "installing") {
						assert.equal(current, expected);
						return;
					}
					await delay(25);
				}
				assert.fail("Provisioning did not finish");
			};

			for (const invalid of ["root", "pi-hydra-link", "not an account", "--bad", "me\n"]) {
				await assert.rejects(propose(machine, transport, invalid));
			}
			for (const invalid of ["-lab", "lab-", "Lab", "current", "previous", "lab pi"])
				await assert.rejects(propose(machine, transport, undefined, invalid));
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `return await tools.rcarmo__hydra__provision__request(${JSON.stringify({ machine, transport, execution_user: "me" })})`,
						}),
						{ stopReason: "toolUse" },
					),
				() => fauxAssistantMessage("Review requested."),
			]);
			assert.equal((await harness.ask("Ask the owner to provision the fixture", ctx)).status, "done");
			const [result] = harness.results();
			assert.ok(result && !result.isError, result?.text);
			const { operation } = JSON.parse(result.text.slice(result.text.indexOf("{")));
			assert.deepEqual(await status(operation), { status: "awaiting approval" });
			const row = await review();
			assert.match(
				row.description,
				/Hydra endpoint.*as root on Trusted Linux guest.*existing Linux account me\. Pair into the machine namespace “00000000”.*Rendezvous lookup stays off/,
			);
			assert.equal((row.input as { execution_user?: string }).execution_user, "me");
			assert.equal(
				Object.keys(row.input as object)
					.sort()
					.join(),
				"execution_user,machine,machineName,namespace_label,transport,transportKind,transportName",
			);
			await assert.rejects(answer(row.request, true, other));
			await assert.rejects(status(operation, { kind: "worker", session: "different-session" as SessionId }));
			await assert.rejects(status(operation, by));
			await assert.rejects(propose(machine));
			await assert.rejects(stat(join(dir, slotOf(machine), "invite")));
			assert.equal(await readFile(join(dir, "trace"), "utf8"), "");
			await writeFile(join(dir, "mode"), "ok");
			await answer(row.request, true);
			await finished(operation, "paired");
			await assert.rejects(propose(machine));
			const [{ argv, cwd, env, inheritEnv, ...rest }] = await trace();
			assert.deepEqual(rest, { op: "process" });
			assert.equal(cwd, "/");
			assert.deepEqual(env, { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C" });
			assert.equal(inheritEnv, false);
			assert.deepEqual(argv.slice(0, 3), ["/bin/sh", "-eu", "-c"]);
			assert.match(
				argv[3],
				/id -u\)[\s\S]*sha256sum -c[\s\S]*hydra-installer-ready-v1[\s\S]*--user "\$user"[\s\S]*--name "\$label"[\s\S]*\/bin\/sh \.\/install\.sh "\$@"/,
			);
			assert.ok(argv[3].includes(archivePreparation({ base: "$1", x64: "$2", arm64: "$3" }).join("\n")));
			assert.deepEqual(argv.slice(4), [
				"hydra-install",
				"https://release.invalid/hydra",
				"1".repeat(64),
				"2".repeat(64),
				"me",
				"00000000",
			]);
			assert.equal(await readFile(join(dir, slotOf(machine), "label"), "utf8"), "00000000");

			for (const [mode, expected] of [
				["reject", "refused"],
				["exit", "failed"],
				["lost", "unknown"],
				["unconfirmed", "unknown"],
			] as const) {
				const next = (await make(Hydra.name, mode)) as HydraId;
				await writeFile(join(dir, "mode"), mode);
				const receipt = await propose(next);
				const defaultReview = await review();
				assert.match(defaultReview.description, /managed or retained Linux account/);
				await answer(defaultReview.request, mode !== "reject");
				await finished(receipt.operation, expected);
				await assert.rejects(stat(join(dir, slotOf(next), "invite")), { code: "ENOENT" });
			}
			assert.ok((await trace()).slice(1).every(({ argv }) => argv.at(-2) === "" && argv.at(-1) === "00000000"));
			for (const mode of ["nonroot", "no-ready", "unexpected"]) {
				const next = (await make(Hydra.name, mode)) as HydraId;
				await writeFile(join(dir, "mode"), mode);
				const receipt = await propose(next, transport, "me");
				await answer((await review()).request, true);
				await finished(receipt.operation, "failed");
				for (const name of ["invite", ".provisioning"]) {
					await assert.rejects(stat(join(dir, slotOf(next), name)), { code: "ENOENT" });
				}
			}
			assert.equal(await readFile(join(dir, "writes"), "utf8"), "write\n".repeat(4), "no stdin without readiness");
			const processes = (await trace()).length;
			assert.equal(processes, 7);
			const stale = (await make(Hydra.name, "stale review")) as HydraId;
			const nonlinux = (await make(Fixture.name, "Non-Linux endpoint")) as MachineId;
			await writeFile(join(dir, "mode"), "nonlinux");
			await assert.rejects(propose(stale, stale));
			const wrongPlatform = await propose(stale, nonlinux);
			await answer((await review()).request, true);
			await finished(wrongPlatform.operation, "failed");
			assert.equal((await trace()).length, processes, "no process on a non-Linux endpoint");
			await assert.rejects(stat(join(dir, slotOf(stale), "invite")), { code: "ENOENT" });

			for (const malformed of [
				distribution.replace("https://", "http://"),
				distribution.replace("release.invalid", "account@release.invalid"),
				distribution.replace("1".repeat(64), "1".repeat(63)),
				`${distribution}${" ".repeat(4096)}`,
			]) {
				await writeFile(join(dir, "distribution"), malformed);
				await assert.rejects(propose(stale));
				await assert.rejects(invite(dir, stale));
				await assert.rejects(stat(join(dir, slotOf(stale), "invite")), { code: "ENOENT" });
			}
			await writeFile(join(dir, "distribution"), distribution);
			const staleDistribution = await propose(stale);
			await writeFile(join(dir, "distribution"), distribution.replace("1".repeat(64), "3".repeat(64)));
			await answer((await review()).request, true);
			await finished(staleDistribution.operation, "refused");
			await writeFile(join(dir, "distribution"), distribution);
			const staleName = await propose(stale);
			await things.rename({ thing: transport, name: "Renamed guest" }, ctx);
			await answer((await review()).request, true);
			await finished(staleName.operation, "refused");
			await assert.rejects(stat(join(dir, slotOf(stale), "invite")), { code: "ENOENT" });
			await writeFile(join(dir, "mode"), "ok");
			const staleConnection = await propose(stale);
			// An SSH settings change also drops the kept connection. The Thing and name stay the same.
			await server.host.root((c) => reconnectMachine(transport, c), ctx);
			await answer((await review()).request, true);
			await finished(staleConnection.operation, "refused");
			await assert.rejects(stat(join(dir, slotOf(stale), "invite")), { code: "ENOENT" });

			const manual = await propose(stale);
			const manualOptions = { mode: "auto", relay: "", rendezvous: true, executionUser: "labuser" };
			const manualRecord = await inviteRecord(dir, stale, manualOptions);
			const ticketMatches = async () =>
				manualRecord.endsWith(await readFile(join(dir, slotOf(stale), "invite"), "utf8"));
			await answer((await review()).request, true);
			await finished(manual.operation, "refused");
			assert.equal(await ticketMatches(), true);
			assert.equal((await trace()).length, processes, "no process for stale reviews or a pending manual record");

			const revoked = (await make(Hydra.name, "revoked")) as HydraId;
			const receipt = await propose(revoked);
			const role = {
				workspace: harness.workspace,
				thing: transport,
				party: { kind: "agent", session: harness.session },
				source: { kind: "manual" },
				by: { kind: "person", person: by.person },
			} as const;
			await things.setRole({ ...role, role: "none" }, ctx);
			await answer((await review()).request, true);
			await finished(receipt.operation, "refused");
			await assert.rejects(propose(revoked));
			await assert.rejects(stat(join(dir, slotOf(revoked), "invite")), { code: "ENOENT" });

			// Change Work after the process has opened but before it receives anything on stdin.
			await things.setRole({ ...role, role: "editor" }, ctx);
			await writeFile(join(dir, "mode"), "paused");
			const paused = await propose(revoked);
			await answer((await review()).request, true);
			for (let i = 0; i < 120 && (await trace()).length === processes; i++) await delay(25);
			assert.equal((await trace()).length, processes + 1);
			assert.equal(await readFile(join(dir, "writes"), "utf8"), "write\n".repeat(4), "process start is not ready");
			await things.setRole({ ...role, role: "none" }, ctx);
			await writeFile(join(dir, "resume"), "");
			await finished(paused.operation, "failed");
			assert.equal(await readFile(join(dir, "writes"), "utf8"), "write\n".repeat(4));
			await assert.rejects(stat(join(dir, slotOf(revoked), "invite")), { code: "ENOENT" });

			// The same approval works for a private handoff; agents cannot supply or read its script.
			const waiting = (await make(Hydra.name, "Handoff target")) as HydraId;
			const handoffs = join(dir, "handoffs");
			await mkdir(handoffs, { mode: 0o700 });
			const profileFile = join(handoffs, "guest.json");
			const signalFile = join(dir, "handoff-called");
			const pinFolder = join(dir, slotOf(waiting));
			const script = `umask 077
set -f
record=
while IFS= read -r line; do
  case "$line" in '  sh ./install.sh --user me --name lab-pi '*) IFS= read -r record;; esac
done
set -- $record
[ "$#" = 4 ] && [ "$2" = public ] && [ "$3" = '${slotOf(waiting)}' ]
[ "$4" = "$(cat '${pinFolder}/invite')" ]
printf '%s' '${"4".repeat(64)}' > '${pinFolder}/peer'
printf '%s\n' handoff >> '${signalFile}'
printf '%s\n' "$record" >&2`;
			const profile = {
				workspace: harness.session,
				label: "Lab QEMU handoff",
				destination: "Lab cluster, VM 42",
				delivery: "retained-payload",
				script,
			};
			const save = (next = profile) => writeFile(profileFile, JSON.stringify(next), { mode: 0o600 });
			await save();
			const access = <T>(
				run: (c: Parameters<Parameters<typeof server.host.root>[0]>[0]) => Promise<T>,
				session = harness.session,
			) => server.host.root(run, ctx, { principal: { kind: "worker", session } });
			const list = (session = harness.session) =>
				access(async (c) => (await c.get(Provision, {})).handoffs(c), session);
			const ask = (extra: object = {}) =>
				access(async (c) =>
					(await c.get(Provision, {})).propose(
						{
							machine: waiting,
							handoff: "guest",
							execution_user: "me",
							namespace_label: "lab-pi",
							...extra,
						},
						c,
					),
				);
			assert.deepEqual(await list(), {
				handoffs: [{ id: "guest", label: "Lab QEMU handoff", delivery: "retained-payload" }],
			});
			assert.deepEqual(await list("different-session" as SessionId), { handoffs: [] });
			await assert.rejects(ask({ transport }));
			await assert.rejects(ask({ handoff: "unknown" }));
			const pendingProfile = await ask();
			const handoffReview = await review();
			assert.match(
				handoffReview.description,
				/Lab cluster, VM 42.*Linux account me.*namespace “lab-pi”.*may retain the setup block/,
			);
			assert.equal("script" in (handoffReview.input as object), false);
			await assert.rejects(stat(signalFile), { code: "ENOENT" });
			await assert.rejects(stat(join(pinFolder, "invite")), { code: "ENOENT" });
			await save({ ...profile, destination: "Changed destination" });
			await answer(handoffReview.request, true);
			await finished(pendingProfile.operation, "refused");
			await assert.rejects(stat(signalFile), { code: "ENOENT" });
			await save();
			const chosenProfile = await ask();
			await answer((await review()).request, true);
			await finished(chosenProfile.operation, "paired");
			assert.equal(await readFile(signalFile, "utf8"), "handoff\n");
			assert.equal(await readFile(join(pinFolder, "label"), "utf8"), "lab-pi");
			await assert.rejects(stat(join(pinFolder, "invite")), { code: "ENOENT" });

			// An automatic install cannot replace a live manual invite or be displaced mid-run by one.
			const setup = await provisionDistribution(dir, revoked);
			assert.equal(setup.route, "public");
			const allowed = async () => {};
			const automated = await provisionInvitation(dir, revoked, setup, "lab-pi", allowed);
			await assert.rejects(invite(dir, revoked), /installation is in progress/);
			await assert.rejects(inviteRecord(dir, revoked, manualOptions), /installation is in progress/);
			const expired = new Date(Date.now() - 11 * 60_000);
			await utimes(join(dir, slotOf(revoked), ".provisioning"), expired, expired);
			await invite(dir, revoked);
			// Retiring a superseded attempt must not burn the replacement ticket.
			const newer = await readFile(join(dir, slotOf(revoked), "invite"), "utf8");
			await automated.retire();
			assert.equal((await readFile(join(dir, slotOf(revoked), "invite"), "utf8")) === newer, true);
			await assert.rejects(
				provisionInvitation(dir, revoked, setup, "lab-pi", allowed),
				/invitation is already pending/,
			);
			const folder = join(dir, slotOf(revoked));
			await rm(join(folder, "invite"));

			// Cancellation at the hand-off burns our invitation and releases the durable lease.
			const abort = new AbortController();
			let recordRequested = false;
			assert.equal(
				await executeInstall(
					dir,
					revoked,
					setup,
					"lab-pi",
					async (_archive, stdin) => {
						abort.abort();
						await assert.rejects(stdin());
						recordRequested = true;
						abort.signal.throwIfAborted();
						return true;
					},
					allowed,
					withAbortSignal(abort.signal, ctx),
				),
				"failed",
			);
			assert.equal(recordRequested, true);
			for (const name of ["invite", ".provisioning"]) {
				await assert.rejects(stat(join(folder, name)), { code: "ENOENT" });
			}

			// Losing authority after durable publication cannot leave a redeemable record.
			let authorityChecks = 0;
			await assert.rejects(
				provisionInvitation(dir, revoked, setup, "lab-pi", async () => {
					if (++authorityChecks === 3) throw new Error("fixture revoked authority");
				}),
				/fixture revoked authority/,
			);
			for (const name of ["invite", ".provisioning"]) {
				await assert.rejects(stat(join(folder, name)), { code: "ENOENT" });
			}

			const thatAttempt = await provisionInvitation(dir, revoked, setup, "lab-pi", allowed);
			await thatAttempt.validate();
			await utimes(join(folder, ".provisioning"), expired, expired);
			await assert.rejects(thatAttempt.validate());
			await thatAttempt.retire();
			assert.equal((await trace()).length, processes + 1, "no extra dispatch or replay");
		} finally {
			await harness.close(ctx);
		}
	} finally {
		await server.close(ctx);
	}
});

it(
	"opens an upgraded review after a native Inbox form was recorded under version one",
	{ timeout: 90_000 },
	async (t) => {
		const root = await mkdtemp(join(tmpdir(), "hydra-review-upgrade-"));
		t.after(() => rm(root, { recursive: true, force: true }));
		const plugin = await stagePlugin(join(root, "source"), "hydra");
		const file = join(plugin, "provision-contract.ts");
		const current = await readFile(file, "utf8");
		// Pi persists the first fingerprint under a form's version. Simulate a v1
		// declaration that predates displaying the destination in the Inbox.
		const previous = current
			.replace(/(hydraPlugin\.request\("provision-review", \{\n\tversion: )\d+/, (_match, prefix) => `${prefix}1`)
			.replace("\t\tdestination: opt(str()),\n", "")
			.replace("\n\t\tdestination,", "")
			.replace(/ → \$\{destination\}/, "")
			.replace("\n\tmigrate: { input: unchangedReview, answer: unchangedReview },", "");
		assert.notEqual(previous, current);
		await writeFile(file, previous);
		const server = await testServer({ plugins: [join(root, "source"), TEST_MODEL_PROVIDER] }, ctx);
		try {
			const harness = await testHarness(server, { plugins: [plugin] }, ctx);
			try {
				const by = await owner(server, ctx);
				const raise = (input: { destination?: string }) =>
					server.host.root(
						async (c) =>
							(await c.get(Things, {})).raise(
								{
									type: ProvisionReview.name,
									workspace: harness.workspace,
									input: {
										machine: "fixture-machine",
										machineName: "Hydra endpoint",
										handoff: "fixture",
										transportName: "Private handoff",
										transportKind: "handoff",
										...input,
									},
									by: { kind: "agent", session: harness.session },
									to: [by.person],
									why: "Check the review form across a reload.",
								},
								c,
							),
						ctx,
					);
				const old = await raise({});
				assert.equal(old.status, "open");
				await writeFile(file, current);
				await server.apply(ctx);
				const fresh = await raise({ destination: "Test target" });
				assert.equal(fresh.status, "open");
				assert.notEqual(fresh.request, old.request);
			} finally {
				await harness.close(ctx);
			}
		} finally {
			await server.close(ctx);
		}
	},
);
