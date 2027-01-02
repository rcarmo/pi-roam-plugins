import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
	constant,
	BACKGROUND_CONTEXT as context,
	defineFacet,
	editor,
	obj,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type ThingOrWorkspaceId,
	until,
	type WorkspaceId,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing, thingServer, workspaceServer } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { builtInPlugin, ids, kindServer, Place, pluginFacet, within } from "@earendil-works/pi-roam/v1/testing";
import { serveHydraDashboard } from "../catalog.server.ts";
import { type CatalogRow, Hydra, HydraDashboard, type HydraDashboardId } from "../contract.ts";
import { hydraPlugin } from "../plugin.ts";

const Leaf = hydraPlugin.workspace("test-leaf", { leaf: true, input: obj({}), make: { atLeast: editor } });
const server = defineFacet((host) => {
	workspaceServer(host, Leaf, {});
	thingServer(host, Hydra, {
		implement: () => ({
			status: constant("unavailable"),
			linkPath: constant("unpaired"),
			paired: constant(false),
			setupMode: constant(""),
			pairingRevision: constant(0),
			suggestedLabel: constant(""),
			orphanedLabel: constant(""),
			bonjourAdvertise: constant(false),
			invite: async () => assert.fail("never"),
			inviteRecord: async () => assert.fail("never"),
			inviteWith: async () => assert.fail("never"),
			setBonjourAdvertise: async () => assert.fail("never"),
			revoke: async () => assert.fail("never"),
		}),
	});
	serveHydraDashboard(host);
});
const by = { kind: "plugin", plugin: ids.plugin("test.maker") } as const;

async function open() {
	const k = await kindServer(
		{ name: hydraPlugin.name, root: fileURLToPath(new URL("../", import.meta.url)), server },
		Hydra,
		context,
		await Promise.all(
			["environments", "sessions"].map((name) => pluginFacet(builtInPlugin(name), "server", context)),
		),
	);
	const place = (name: string, parent = k.pi, kind = Place.name) =>
		k.things.makeWorkspace({ name, kind, workspace: parent, input: {}, by }, context);
	const session = async (parent: WorkspaceId, name: string, shared: boolean) => {
		const maker = await k.person(`Maker of ${name}`, parent);
		// This test needs a real session, but not a scratch folder on This device.
		const device = await k.host.root(
			async (ctx) => (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value,
			context,
		);
		if (device) await k.role(parent, device, { kind: "person", person: maker.person }, "none");
		return k.things.makeWorkspace(
			{
				name,
				kind: SessionWorkspace.name,
				workspace: parent,
				input: { shared, model: null, location: null },
				by: { kind: "person", person: maker.person },
			},
			context,
		);
	};
	const dashboard = async (workspace: WorkspaceId) =>
		(await k.things.make(
			{ kind: HydraDashboard.name, name: "Dashboard", workspace, input: {}, by },
			context,
		)) as HydraDashboardId;
	const person = async (name: string, assignments: [WorkspaceId, ThingOrWorkspaceId, "viewer" | "editor"][] = []) => {
		const person = await k.things.createPerson({ name, madeBy: by }, context);
		for (const [where, target, role] of assignments) await k.role(where, target, { kind: "person", person }, role);
		return { kind: "person", person, name } as const;
	};
	return { k, place, session, dashboard, person };
}

it("uses actual placement and authorised contexts, including direct grants and inherited reads through a leaf", async () => {
	const { k, place, dashboard, person } = await open();
	try {
		const scope = await place("Project");
		const team = await place("Team", scope);
		const session = await place("Leaf", team, Leaf.name);
		const other = await place("Sibling");
		const thing = await dashboard(scope);
		const outside = await k.thingIn(other, "Sibling machine");
		const rootMachine = await k.thingIn(k.pi, "Root machine");
		const parent = await k.thingIn(scope, "Project machine");
		const teamMachine = await k.thingIn(team, "Team machine");
		const local = await k.thingIn(session, "Leaf machine");
		const direct = await person("Direct", [
			[scope, thing, "viewer"],
			[team, teamMachine, "editor"],
			[other, outside, "viewer"],
		]);
		const empty = await person("Dashboard-only", [[scope, thing, "viewer"]]);
		const inherited = await person("Team guest", [
			[scope, thing, "viewer"],
			[team, team, "editor"],
		]);
		const leaf = await person("Session guest", [
			[scope, thing, "viewer"],
			[session, session, "viewer"],
			[session, local, "viewer"],
		]);
		const noDashboard = await person("No dashboard", [[team, teamMachine, "viewer"]]);
		const owner = await person("Owner");
		await k.things.setOwner({ person: owner.person, owner: true }, context);
		const rows = (principal: PiRoamPrincipal, workspace = scope) =>
			k.host.root(
				async (ctx) => {
					const ref = withTicks(await ctx.get(HydraDashboard.contract, { workspace, thing }), "read")!;
					const view = await ref.machines.watch(within("dashboard rows", ctx));
					try {
						return view.value.rows;
					} finally {
						await view.stop();
					}
				},
				context,
				{ principal },
			);
		const offers = (rows: CatalogRow[]) =>
			rows.map(({ machine, workspace, canPair }) => [machine, workspace, canPair]);
		assert.deepEqual(offers(await rows(direct)), [[teamMachine, team, true]]);
		assert.deepEqual(await rows(empty), []);
		assert.deepEqual(offers(await rows(inherited)), [
			[parent, team, false],
			[teamMachine, team, true],
		]);
		assert.deepEqual(offers(await rows(leaf)), [
			[parent, session, false],
			[teamMachine, session, false],
		]);
		assert.deepEqual(offers(await rows(owner, team)), [
			[parent, scope, true],
			[teamMachine, team, true],
		]);
		assert.ok(!(await rows(owner)).some(({ machine }) => [local, rootMachine, outside].includes(machine)));
		await assert.rejects(() => rows(noDashboard));
		await assert.rejects(() => rows({ kind: "worker", session: ids.session("no-person") }));
	} finally {
		await k.close();
	}
});

it("follows permissions, names, visibility, placement, archive and deletion without reopening", async () => {
	const { k, place, dashboard, person } = await open();
	try {
		const scope = await place("Project");
		const team = await place("Team", scope);
		const destination = await place("Elsewhere");
		const dash = await dashboard(scope);
		const parent = await k.thingIn(scope, "Inherited");
		const local = await k.thingIn(team, "Local");
		const guest = await person("Guest", [
			[scope, dash, "viewer"],
			[team, team, "editor"],
		]);
		const owner = await person("Owner");
		await k.things.setOwner({ person: owner.person, owner: true }, context);
		await k.host.root(
			async (ctx) => {
				const raw = await ctx.get(HydraDashboard.contract, { workspace: scope, thing: dash });
				const ref = withTicks(raw, "read")!;
				const watch = await ref.machines.watch(ctx);
				const expect = (test: (rows: CatalogRow[]) => boolean) =>
					until(ref.machines, ({ rows }) => test(rows), within("live dashboard", ctx));
				try {
					assert.equal(watch.value.rows.length, 2);
					await k.things.rename({ thing: local, name: "Renamed" }, context);
					await expect((rows) => rows.some((row) => row.machine === local && row.name === "Renamed"));
					await k.role(team, local, { kind: "person", person: guest.person }, "viewer");
					await expect((rows) => rows.some((row) => row.machine === local && !row.canPair));
					await k.things.setSwitch(
						{ workspace: team, item: { kind: "thing", thing: parent }, shown: false },
						context,
					);
					await expect((rows) => rows.length === 1 && rows[0]?.machine === local);
					await k.things.setSwitch(
						{ workspace: team, item: { kind: "thing", thing: parent }, shown: true },
						context,
					);
					await expect((rows) => rows.length === 2);
					await k.things.move({ thing: local, from: team, workspace: destination }, context);
					await expect((rows) => rows.length === 1 && rows[0]?.machine === parent);
					await k.things.setArchived({ parent: scope, workspace: team, archived: true }, context);
					await expect((rows) => rows.length === 0);
					await k.things.setArchived({ parent: scope, workspace: team, archived: false }, context);
					await expect((rows) => rows.length === 1 && rows[0]?.machine === parent);
					await k.things.remove({ workspace: scope, thing: parent }, context);
					await expect((rows) => rows.length === 0);
					await k.role(scope, dash, { kind: "person", person: guest.person }, "none");
					await until(raw.state, (state) => state.kind !== "live", within("revoked dashboard", ctx));
					await assert.rejects(() => ref.moreMachines(ctx));
				} finally {
					await watch.stop();
				}
			},
			context,
			{ principal: guest },
		);
		await k.things.move({ thing: dash, from: scope, workspace: destination }, context);
		await k.host.root(
			async (ctx) => {
				const ref = withTicks(
					await ctx.get(HydraDashboard.contract, { workspace: destination, thing: dash }),
					"read",
				)!;
				const watch = await ref.machines.watch(ctx);
				try {
					assert.deepEqual(
						watch.value.rows.map((row) => row.machine),
						[local],
					);
				} finally {
					await watch.stop();
				}
			},
			context,
			{ principal: owner },
		);
	} finally {
		await k.close();
	}
});

it("uses native 50-row windows beyond 512 and releases a cancelled follow", async () => {
	const { k, place, session, dashboard, person } = await open();
	try {
		const scope = await place("Project");
		const leaf = await session(scope, "Last page", true);
		const dash = await dashboard(scope);
		const owner = await person("Owner");
		await k.things.setOwner({ person: owner.person, owner: true }, context);
		for (let i = 0; i < 520; i++) await k.thingIn(scope, `Machine ${String(i).padStart(3, "0")}`);
		const last = await k.thingIn(leaf, "Machine 520");
		await k.host.root(
			async (ctx) => {
				const ref = withTicks(await ctx.get(HydraDashboard.contract, { workspace: scope, thing: dash }), "read")!;
				const cancelled = withCancel(ctx);
				const early = ref.machines.watch(cancelled.context);
				cancelled.cancel();
				await assert.rejects(early);
				const watch = await ref.machines.watch(ctx);
				try {
					assert.equal(watch.value.rows.length, 50);
					for (let expected = 100; expected <= 550; expected += 50) {
						assert.equal(ref.machines.value.moreAfter, true);
						await ref.moreMachines(ctx);
						await until(
							ref.machines,
							({ rows }) => rows.length === Math.min(expected, 521),
							within("next native page", ctx),
						);
					}
					assert.equal(ref.machines.value.moreAfter, false);
					assert.equal(ref.machines.value.rows.at(-1)?.machine, last);
					assert.equal(ref.machines.value.rows.at(-1)?.workspace, leaf);
				} finally {
					await watch.stop();
				}
			},
			context,
			{ principal: owner },
		);
	} finally {
		await k.close();
	}
});

it("reanchors an inherited dashboard hold when its home moves and ignores the detached subtree", async () => {
	const { k, place, dashboard, person } = await open();
	try {
		const project = await place("Project");
		const team = await place("Team", project);
		const sibling = await place("Sibling");
		const dash = await dashboard(project);
		const withinProject = await k.thingIn(project, "Project machine");
		const outside = await k.thingIn(sibling, "Sibling machine");
		const reader = await person("Reader", [
			[team, team, "viewer"],
			[sibling, outside, "viewer"],
		]);
		await k.host.root(
			async (ctx) => {
				const ref = withTicks(await ctx.get(HydraDashboard.contract, { workspace: team, thing: dash }), "read")!;
				const watch = await ref.machines.watch(ctx);
				const matches = (fn: (rows: CatalogRow[]) => boolean) =>
					until(ref.machines, ({ rows }) => fn(rows), within("moved dashboard", ctx));
				try {
					assert.deepEqual(
						watch.value.rows.map(({ machine }) => machine),
						[withinProject],
					);
					await k.things.move({ thing: dash, from: project, workspace: k.pi }, context);
					await matches(
						(rows) =>
							rows.length === 2 &&
							rows.some(({ machine, workspace }) => machine === outside && workspace === sibling),
					);
					const values: CatalogRow[][] = [];
					watch.start(async (event) => {
						if (event.kind === "value") values.push(event.value.rows);
					});
					await k.things.move({ thing: dash, from: k.pi, workspace: project }, context);
					await k.things.rename({ thing: outside, name: "Late sibling update" }, context);
					await matches((rows) => rows.length === 1 && rows[0]?.machine === withinProject);
					assert.ok(values.every((rows) => rows.every(({ name }) => name !== "Late sibling update")));
				} finally {
					await watch.stop();
				}
			},
			context,
			{ principal: reader },
		);
	} finally {
		await k.close();
	}
});

it("lists shared session-local machines only for readers, without spilling private rows or session names", async () => {
	const { k, place, session, dashboard, person } = await open();
	try {
		const scope = await place("Project");
		const elsewhere = await place("Elsewhere");
		const shared = await session(scope, "Shared session title", true);
		const priv = await session(scope, "Private session title", false);
		const dash = await dashboard(scope);
		const local = await k.thingIn(shared, "Shared machine");
		const denied = await k.thingIn(shared, "Denied machine");
		const secret = await k.thingIn(priv, "Private machine");
		const direct = await k.thingIn(priv, "Direct grant");
		const reader = await person("Folder reader", [[scope, scope, "viewer"]]);
		const grantee = await person("Direct grantee", [
			[scope, dash, "viewer"],
			[priv, direct, "editor"],
		]);
		const readerParty = { kind: "person", person: reader.person } as const;
		const granteeParty = { kind: "person", person: grantee.person } as const;
		await k.role(shared, denied, readerParty, "none");
		const follow = (
			principal: PiRoamPrincipal,
			run: (
				initial: CatalogRow[],
				next: (test: (rows: CatalogRow[]) => boolean) => Promise<unknown>,
			) => Promise<void>,
		) =>
			k.host.root(
				async (ctx) => {
					const raw = await ctx.get(HydraDashboard.contract, { workspace: scope, thing: dash });
					const ref = withTicks(raw, "read")!;
					const watch = await ref.machines.watch(ctx);
					try {
						await run(watch.value.rows, (test) =>
							until(ref.machines, ({ rows }) => test(rows), within("session-local rows", ctx)),
						);
					} finally {
						await watch.stop();
					}
				},
				context,
				{ principal },
			);
		const offer = (machine: string, workspace: string, name: string, canPair: boolean) => ({
			machine,
			workspace,
			name,
			sortName: name.toLowerCase(),
			canPair,
		});
		const sharedRow = offer(local, shared, "Shared machine", false);
		const secretRow = offer(secret, priv, "Private machine", false);
		const directRow = offer(direct, priv, "Direct grant", false);
		const matches = (expected: unknown[]) => (rows: CatalogRow[]) => isDeepStrictEqual(rows, expected);
		await follow(reader, async (rows, next) => {
			assert.deepEqual(rows, [sharedRow]);
			await k.role(priv, priv, readerParty, "viewer");
			await next(matches([directRow, secretRow, sharedRow]));
			await k.role(priv, priv, readerParty, undefined);
			await next(matches([sharedRow]));
			await k.things.setArchived({ parent: scope, workspace: shared, archived: true }, context);
			await next(matches([]));
			await k.things.setArchived({ parent: scope, workspace: shared, archived: false }, context);
			await next(matches([sharedRow]));
			await k.things.move({ thing: local, from: shared, workspace: elsewhere }, context);
			await next(matches([]));
		});
		await follow(grantee, async (rows, next) => {
			assert.deepEqual(rows, [{ ...directRow, canPair: true }]);
			await k.role(priv, direct, granteeParty, "viewer");
			await next(matches([directRow]));
			await k.role(priv, direct, granteeParty, undefined);
			await next(matches([]));
		});
		await k.role(scope, dash, granteeParty, undefined);
		await assert.rejects(() => follow(grantee, async () => assert.fail("dashboard must be refused")));
	} finally {
		await k.close();
	}
});

it("lists readable session-local machines from Pi's top-level dashboard", async () => {
	const { k, place, session, dashboard, person } = await open();
	try {
		const project = await place("Project");
		const privateProject = await place("Private project");
		await k.things.setPrivate({ workspace: privateProject, private: true }, context);
		const rootSession = await session(k.pi, "Session at Pi", true);
		const projectSession = await session(project, "Project session", true);
		const privateSession = await session(privateProject, "Private session", false);
		const dash = await dashboard(k.pi);
		const rootMachine = await k.thingIn(rootSession, "A root machine");
		const projectMachine = await k.thingIn(projectSession, "B project machine");
		const privateMachine = await k.thingIn(privateSession, "C private machine");
		const owner = await person("Owner");
		await k.things.setOwner({ person: owner.person, owner: true }, context);
		const reader = await person("Downstream reader", [
			[k.pi, dash, "viewer"],
			[projectSession, projectSession, "viewer"],
			[privateSession, privateMachine, "viewer"],
		]);
		const rootRow = [rootMachine, rootSession, "A root machine"];
		const projectRow = [projectMachine, projectSession, "B project machine"];
		const privateRow = [privateMachine, privateSession, "C private machine"];
		const offers = (rows: CatalogRow[]) => rows.map(({ machine, workspace, name }) => [machine, workspace, name]);
		for (const [principal, complete, archived] of [
			[owner, [rootRow, projectRow, privateRow], [rootRow, privateRow]],
			[reader, [projectRow, privateRow], [privateRow]],
		] as const) {
			await k.host.root(
				async (ctx) => {
					const ref = withTicks(
						await ctx.get(HydraDashboard.contract, { workspace: PI_WORKSPACE, thing: dash }),
						"read",
					)!;
					const watch = await ref.machines.watch(ctx);
					const rowsAre = (expected: readonly string[][]) =>
						until(
							ref.machines,
							({ rows }) => isDeepStrictEqual(offers(rows), expected),
							within("Pi dashboard rows", ctx),
						);
					try {
						assert.deepEqual(offers(watch.value.rows), complete);
						await k.things.setArchived({ parent: k.pi, workspace: project, archived: true }, context);
						await rowsAre(archived);
						await k.things.setArchived({ parent: k.pi, workspace: project, archived: false }, context);
						await rowsAre(complete);
					} finally {
						await watch.stop();
					}
				},
				context,
				{ principal },
			);
		}
	} finally {
		await k.close();
	}
});
