import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as ctx,
	sessionOf,
	type ThingId,
	ThingsList,
	type ViewId,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	Place,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	targetPath,
	testHarness,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { Hydra, HydraDashboard, HydraDashboardView } from "../contract.ts";
import { slotOf } from "../grants.ts";

it(
	"lays out native Hydra controls and keeps keyboard focus through refresh and scheme changes",
	{
		skip: BROWSER_SKIP,
		timeout: 90_000,
	},
	async (t) => {
		const root = await mkdtemp(join(tmpdir(), "hydra-dashboard-browser-"));
		const dir = join(root, "diagnostics");
		const previous = process.env.PI_HYDRA_DIR;
		process.env.PI_HYDRA_DIR = dir;
		t.after(async () => {
			if (previous === undefined) delete process.env.PI_HYDRA_DIR;
			else process.env.PI_HYDRA_DIR = previous;
			await rm(root, { force: true, recursive: true });
		});
		await mkdir(dir, { mode: 0o700 });
		const plugin = await stagePlugin(join(root, "catalog"), "hydra");
		let path = "relay";
		const parent = createServer((s) => s.once("data", () => s.end(`${path}\n`)));
		parent.listen(join(dir, "connect"));
		await once(parent, "listening");
		t.after(() => new Promise<void>((done) => parent.close(() => done())));
		const page = await openPage(
			{ plugins: [join(root, "catalog"), TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP },
			ctx,
		);
		try {
			const { server, browser, as } = page;
			const pi = await server.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
			const harness = await testHarness(server, { plugins: [plugin], settings: "agent thing" }, ctx);
			try {
				const { workspace } = harness;
				const name = "A machine with a long name to check card layout";
				const { thing } = await server.host.root(
					async (c) =>
						(await c.get(Workspace, { workspace })).makeThing!({ kind: Hydra.name, name, input: {} }, c),
					ctx,
					{ principal: as },
				);
				await writeFile(join(dir, slotOf(thing), "peer"), "fixture");
				const pane = targetPath(
					[pi, workspace],
					{ kind: "workspace", workspace },
					{ kind: "app", app: "pi.coding.app" as ViewId },
					["~side", "rcarmo.hydra.pane"],
				);
				const settings = `button[aria-label="Open machine settings for ${name}"]`;
				const refresh = `button[aria-label="Refresh link for ${name}"]`;
				const query = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;
				const tab = async () => {
					for (const type of ["keyDown", "keyUp"])
						await browser.call("Input.dispatchKeyEvent", {
							type,
							key: "Tab",
							code: "Tab",
							windowsVirtualKeyCode: 9,
						});
				};
				for (const viewport of [DESKTOP, PHONE]) {
					path = "relay";
					await browser.size(viewport);
					await browser.colorScheme("light");
					await page.open(pane);
					await browser.wait(`${query(refresh)}?.closest('li').dataset.hydraStatus === 'relay'`);
					await browser.evaluate(`${query(settings)}.focus()`);
					await tab();
					for (const scheme of ["light", "dark"] as const) {
						await browser.colorScheme(scheme);
						await browser.wait(
							`matchMedia('(prefers-color-scheme: ${scheme})').matches && document.activeElement === ${query(refresh)}`,
						);
						assert.equal(
							await browser.evaluate(`getComputedStyle(${query(refresh)}).outlineStyle !== 'none'`),
							true,
						);
						const [gear, button] = await Promise.all([browser.box(settings), browser.box(refresh)]);
						assert.ok(
							gear.x >= 0 && gear.x + gear.width <= button.x && button.x + button.width <= viewport.width,
						);
					}
					path = "direct";
					await browser.enter();
					await browser.wait(
						`${query(refresh)}?.closest('li').dataset.hydraStatus === 'direct' && document.activeElement === ${query(refresh)}`,
					);
					await browser.evaluate(`${query(settings)}.focus()`);
					await browser.enter();
					await browser.wait(`document.body.textContent.includes('Link status')`);
					assert.equal(
						await browser.evaluate("location.pathname + location.search"),
						targetPath(
							[pi, workspace],
							{ kind: "thing", workspace, thing },
							{ kind: "app", app: "pi.coding.app" as ViewId },
							["~settings"],
						),
					);
				}
				assert.deepEqual(browser.errors, []);
			} finally {
				await harness.close(ctx);
			}
		} finally {
			await page.close(ctx);
		}
	},
);

it(
	"scopes real folder and Pi dashboards and updates session-local access in the open browser",
	{
		skip: BROWSER_SKIP,
		timeout: 120_000,
	},
	async (t) => {
		const root = await mkdtemp(join(tmpdir(), "hydra-scoped-browser-"));
		const previous = process.env.PI_HYDRA_DIR;
		process.env.PI_HYDRA_DIR = join(root, "diagnostics");
		await mkdir(process.env.PI_HYDRA_DIR, { mode: 0o700 });
		t.after(async () => {
			if (previous === undefined) delete process.env.PI_HYDRA_DIR;
			else process.env.PI_HYDRA_DIR = previous;
			await rm(root, { force: true, recursive: true });
		});
		await stagePlugin(join(root, "catalog"), "hydra");
		const by = { kind: "plugin", plugin: ids.plugin("test.maker") } as const;
		let fixture:
			| {
					path: string;
					topPath: string;
					scope: WorkspaceId;
					team: WorkspaceId;
					shared: WorkspaceId;
					leaf: WorkspaceId;
					direct: ThingId;
					inherited: ThingId;
					sessionLocal: ThingId;
					sessionSettings: string;
			  }
			| undefined;
		const page = await openPage(
			{
				plugins: [join(root, "catalog"), TEST_MODEL_PROVIDER, TEST_PLACES],
				viewport: DESKTOP,
				as: async (server) => {
					const things = await thingsStore(server.host, ctx);
					const pi = await server.host.root(async (call) => (await call.get(Things, {})).pi({}, call), ctx);
					const scope = await things.makeWorkspace(
						{ workspace: pi, kind: Place.name, name: "Project", by, input: {} },
						ctx,
					);
					const team = await things.makeWorkspace(
						{ workspace: scope, kind: Place.name, name: "Team", by, input: {} },
						ctx,
					);
					const shared = await things.makeWorkspace(
						{ workspace: scope, kind: Place.name, name: "No folder role", by, input: {} },
						ctx,
					);
					const sibling = await things.makeWorkspace(
						{ workspace: pi, kind: Place.name, name: "Elsewhere", by, input: {} },
						ctx,
					);
					const leaf = await things.makeWorkspace(
						{
							workspace: team,
							kind: SessionWorkspace.name,
							name: "Session",
							by,
							input: { shared: true, model: null, location: null },
						},
						ctx,
					);
					const admin = await owner(server, ctx);
					const make = (workspace: WorkspaceId, name: string, kind = Hydra.name) =>
						things.make({ workspace, name, kind, input: {}, by: { kind: "person", person: admin.person } }, ctx);
					const dash = await make(scope, "Scope dashboard", HydraDashboard.name);
					const top = await make(pi, "Pi dashboard", HydraDashboard.name);
					const direct = await make(shared, "Direct link");
					const inherited = await make(scope, "Inherited link");
					const unrelated = await make(sibling, "Sibling link");
					const above = await make(pi, "Root link");
					const sessionLocal = await make(leaf, "Session link");
					const reader = await person(server, { name: "Dashboard guest", in: [team], role: "viewer" }, ctx);
					const party = { kind: "person", person: reader.person } as const;
					for (const [workspace, thing, role] of [
						[scope, dash, "viewer"],
						[pi, top, "viewer"],
						[shared, direct, "editor"],
						[pi, above, "viewer"],
						[sibling, unrelated, "viewer"],
						[leaf, sessionLocal, "editor"],
					] as const)
						await things.setRole({ workspace, thing, role, party, source: by, by }, ctx);
					// Use the worker of the actual session above, whose own workspace already gives it a role.
					const session = sessionOf(leaf);
					await server.host.root(
						async (call) => {
							const workspace = await call.get(Workspace, { workspace: leaf });
							assert.equal(workspace.info.value.present, true);
							await assert.rejects(
								() => call.get(HydraDashboard.contract, { workspace: leaf, thing: dash }),
								"an admitted session worker must not be able to open the dashboard",
							);
							const listing = await call.get(ThingsList, {
								workspace: leaf,
								kind: HydraDashboard.name,
								from: "above",
							});
							const watch = await listing.list.watch(call);
							try {
								assert.ok(watch.value.rows.every(({ thing }) => thing !== dash));
							} finally {
								await watch.stop();
							}
						},
						ctx,
						{ principal: { kind: "worker", session } },
					);
					fixture = {
						path: targetPath(
							[pi, scope],
							{ kind: "thing", workspace: scope, thing: dash },
							{ kind: "view", view: HydraDashboardView },
						),
						topPath: targetPath(
							[pi],
							{ kind: "thing", workspace: pi, thing: top },
							{ kind: "view", view: HydraDashboardView },
						),
						scope,
						team,
						shared,
						leaf,
						direct,
						inherited,
						sessionLocal,
						sessionSettings: targetPath(
							[pi, scope, team, leaf],
							{ kind: "thing", workspace: leaf, thing: sessionLocal },
							{ kind: "settings" },
						),
					};
					return reader;
				},
			},
			ctx,
		);
		try {
			const { browser, server, as } = page;
			const { path, topPath, team, shared, leaf, direct, inherited, sessionLocal, sessionSettings } = fixture!;
			const things = await thingsStore(server.host, ctx);
			const section = "[data-hydra-dashboard]";
			const search = `${section} input[placeholder="Find a machine"]`;
			const gear = (name: string) =>
				`${section} button[aria-label=${JSON.stringify(`Open machine settings for ${name}`)}]`;
			const body = `document.querySelector(${JSON.stringify(section)})?.textContent`;
			await page.open(path);
			await browser.wait(
				`${body}?.includes('Inherited link') && document.querySelector(${JSON.stringify(gear("Direct link"))})`,
			);
			assert.equal(await browser.evaluate(`/Root link|Sibling link/.test(${body})`), false);
			const sessionGear = `document.querySelector(${JSON.stringify(gear("Session link"))})`;
			// Metrics only admits this machine at the session address, where it actually lives.
			await browser.wait(`${sessionGear}?.closest('li').dataset.hydraStatus === 'unpaired'`);
			await browser.type(search, "link");
			for (const viewport of [DESKTOP, PHONE]) {
				await browser.size(viewport);
				for (const scheme of ["dark", "light"] as const) {
					await browser.colorScheme(scheme);
					assert.equal(
						await browser.evaluate(
							`document.activeElement === document.querySelector(${JSON.stringify(search)})`,
						),
						true,
					);
					assert.equal(await browser.evaluate(`document.activeElement.value`), "link");
					assert.ok((await browser.box(search)).x >= 0);
				}
			}
			await things.rename({ thing: direct, name: "Direct link renamed" }, ctx);
			await browser.wait(`document.querySelector(${JSON.stringify(gear("Direct link renamed"))})`);
			const party = { kind: "person", person: as.person } as const;
			await things.setRole({ workspace: shared, thing: direct, role: "viewer", party, source: by, by }, ctx);
			await browser.wait(
				`document.querySelector(${JSON.stringify(gear("Direct link renamed"))}) === null && ${body}?.includes('Direct link renamed')`,
			);
			await things.setSwitch({ workspace: team, item: { kind: "thing", thing: inherited }, shown: false }, ctx);
			await browser.wait(`${body} && !${body}.includes('Inherited link')`);
			await things.unsetRole({ workspace: shared, thing: direct, party }, ctx);
			await browser.wait(`${body} && !${body}.includes('Direct link renamed')`);
			assert.equal(
				await browser.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(search)})`),
				true,
			);

			await page.open(topPath);
			await browser.wait(`${body}?.includes('Root link') && ${body}?.includes('Sibling link')`);
			// The top-level page must still hold metrics and open Settings at the machine's session.
			await browser.wait(`${sessionGear}?.closest('li').dataset.hydraStatus === 'unpaired'`);
			await browser.evaluate(`${sessionGear}.focus()`);
			await browser.enter();
			await browser.wait(`document.body.textContent.includes('Link status')`);
			assert.equal(await browser.evaluate("location.pathname + location.search"), sessionSettings);
			await page.open(topPath);
			await browser.wait(`${sessionGear}?.closest('li').dataset.hydraStatus === 'unpaired'`);
			await things.setRole({ workspace: leaf, thing: sessionLocal, role: "none", party, source: by, by }, ctx);
			await browser.wait(
				`${body}?.includes('Root link') && !${body}.includes('Session link') && ${sessionGear} === null`,
			);
			assert.deepEqual(browser.errors, []);
			// Native settings also tries to read kept terminals. This synthetic machine has no Hydra parent.
			assert.deepEqual(
				server.errors.filter(
					(event) =>
						!(
							event.kind === "host" &&
							event.error.kind === "follow_failed" &&
							event.error.object === `pi.terminals.kept-rows(${leaf}|${sessionLocal})` &&
							event.error.error instanceof Error &&
							event.error.error.message.endsWith("Hydra parent unavailable")
						),
				),
				[],
			);
		} finally {
			await page.close(ctx);
		}
	},
);
