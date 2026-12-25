import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	type PiRoamPrincipal,
	until,
	type WithTicks,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, person, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import { PHOTO_MAP_SPEC } from "../../../shared/system-map/examples.ts";
import { cards } from "../../../shared/system-map/interaction.ts";
import { MapKind } from "../contract.ts";
import { compute } from "../feed.worker.ts";
import { applyFeedUpdates } from "../sample.ts";
import { endpoint, pinFolder, readEndpoint, readWorkspaceFile } from "../sources.server.ts";

it("bounds worker execution and accepts only card and chart updates", async () => {
	const input = JSON.stringify({ now: 4, file: "3", api: { quantity: 2 }, charts: { jobs: { level: 1 } } });
	assert.deepEqual(
		await compute(
			`if(typeof process!=='undefined'||typeof fetch!=='undefined'||typeof require!=='undefined'||typeof setTimeout!=='undefined') throw Error();return [{node:'jobs',append:[now,Number(file),api.quantity,charts.jobs.level]}]`,
			input,
		),
		[{ node: "jobs", append: [4, 3, 2, 1] }],
	);
	assert.deepEqual(await compute('return [{node:"jobs",subtitle:null,status:"normal"}]', input), [
		{ node: "jobs", subtitle: null, status: "normal" },
	]);
	for (const body of [
		"while(true){}",
		'return [{node:"jobs",title:"edited",status:"warning"}]',
		'return [{node:"jobs",status:"critical"}]',
		'return [{node:"jobs",subtitle:"x".repeat(161)}]',
		'return [{node:"jobs",span:2}]',
		'return [{node:"jobs",values:[Infinity]}]',
		"return []",
		"return new ArrayBuffer(30000000)",
	])
		await assert.rejects(compute(body, input));
});
it("updates existing cards atomically, including cards without charts and cards in sections", () => {
	const spec = structuredClone(PHOTO_MAP_SPEC);
	const zone = spec.zones[1]!;
	const [api, ...otherNodes] = zone.nodes!;
	zone.nodes = otherNodes;
	zone.sections = [{ nodes: [api!] }];
	const original = structuredClone(spec);
	const next = applyFeedUpdates(spec, [
		{ node: "worker", append: [4], keep: 2, subtitle: "4 waiting", status: "active" },
		{ node: "api", subtitle: null, status: "offline" },
	]);
	const expected = structuredClone(spec);
	const target = cards(expected).find((card) => card.id === "worker")!;
	target.chart!.values = [12, 4];
	target.subtitle = "4 waiting";
	target.status = "active";
	const endpoint = cards(expected).find((card) => card.id === "api")!;
	delete endpoint.subtitle;
	endpoint.status = "offline";
	assert.deepEqual(next, expected);
	const invalidUpdates: Parameters<typeof applyFeedUpdates>[1] = [
		{ node: "unknown", status: "active" },
		{ node: "worker", status: "normal" },
		{ node: "api", append: [5], status: "active" },
		{ node: "api", keep: 2, status: "active" },
		{ node: "api" },
	];
	for (const invalid of invalidUpdates) {
		assert.throws(() => applyFeedUpdates(spec, [{ node: "worker", subtitle: "Must not save" }, { ...invalid }]));
		assert.deepEqual(spec, original);
	}
});
it("only requests an approved HTTPS URL with bounded JSON and never follows a redirect", async () => {
	for (const url of [
		"http://example.test/",
		"https://user:pass@example.test",
		"file:///tmp/file",
		"https://example.test/#secret",
	])
		assert.throws(() => endpoint(url));
	const signal = AbortSignal.timeout(2000);
	const url = "https://metrics.example.test/depth";
	const result = await readEndpoint(url, "example", signal, async (input, init) => {
		assert.equal(input, url);
		assert.equal(init?.redirect, "error");
		assert.equal(new Headers(init?.headers).get("authorization"), "Bearer example");
		return Response.json({ depth: 42 });
	});
	assert.deepEqual(result, { depth: 42 });
	for (const body of ['{"token":"example"}', JSON.stringify("x".repeat(65536)), "plain"])
		await assert.rejects(readEndpoint(url, "example", signal, async () => new Response(body)));
});
it(
	"reads only regular workspace files without following links or changed roots",
	{ skip: process.platform !== "linux" },
	async (t) => {
		const root = await mkdtemp(join(tmpdir(), "map-files-"));
		t.after(() => rm(root, { recursive: true, force: true }));
		const folder = join(root, "workspace");
		await mkdir(join(folder, "metrics"), { recursive: true });
		const pin = await pinFolder(folder);
		await writeFile(join(folder, "metrics/value"), "2");
		await writeFile(join(root, "other"), "3");
		await symlink(root, join(folder, "redirect"));
		await symlink(join(root, "other"), join(folder, "file"));
		await link(join(root, "other"), join(folder, "hard"));
		assert.equal(await readWorkspaceFile(folder, pin, "metrics/value"), "2");
		for (const path of [
			"../other",
			"/etc/passwd",
			"redirect/other",
			"file",
			"hard",
			"metrics/../file",
			".env",
			"metrics",
			"a\\b",
		])
			await assert.rejects(readWorkspaceFile(folder, pin, path));
		await assert.rejects(readWorkspaceFile(root, pin, "other"));
	},
);
it("saves disabled feeds, tests without writing, runs on the clock and rejects stale changes", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "map-job-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const plugin = await stagePlugin(root, "systemmap");
	const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, context);
	try {
		const machine = await server.host.root(
			async (ctx) => (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId,
			context,
		);
		const folder = await mkdtemp(join(tmpdir(), "map-workspace-"));
		t.after(() => rm(folder, { recursive: true, force: true }));
		await writeFile(join(folder, "depth.json"), '{"depth":33}');
		const harness = await testHarness(
			server,
			{ plugins: [plugin], location: { machine, folder: folder as FolderPath } },
			context,
		);
		try {
			const principal = await owner(server, context);
			const workspace = harness.workspace;
			const { thing } = await server.host.root(
				async (ctx) =>
					makeThing(
						await ctx.get(Things, {}),
						MapKind,
						{ workspace, name: "Queues", by: { kind: "person", person: principal.person }, input: {} },
						ctx,
					),
				context,
			);
			function asAgent<T>(
				fn: (agent: WithTicks<typeof MapKind.contract, ["edit"]>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
			) {
				return server.host.root(
					async (ctx) => fn(withTicks(await ctx.get(MapKind.contract, { thing, workspace }), "edit")!, ctx),
					context,
					{ principal: { kind: "worker", session: harness.session } },
				);
			}
			const participant = await person(
				server,
				{ name: "Participant", in: [workspace], role: "participant" },
				context,
			);
			await server.host.root(
				async (ctx) => {
					const editor = withTicks(await ctx.get(MapKind.contract, { thing, workspace }), "edit")!;
					assert.equal(await editor.feeds({ action: "list" }, ctx), null);
					assert.equal(
						await editor.feeds(
							{
								action: "save",
								name: "refused",
								version: "",
								url: "https://example.test",
								code: "return []",
								path: "",
								seconds: 10,
							},
							ctx,
						),
						null,
					);
				},
				context,
				{ principal: participant },
			);
			await server.host.root(
				async (ctx) => {
					const editor = withTicks(await ctx.get(MapKind.contract, { thing, workspace }), "edit")!;
					const name = "depth";
					const script = {
						name,
						seconds: 10,
						code: `const depth = ${process.platform === "linux" ? "JSON.parse(file).depth" : "33"};
							return [{node:'worker',append:[depth],subtitle:depth+' previews waiting',status:'warning'},
							        {node:'api',status:'active'}]`,
					};
					await editor.propose({ revision: 1, script }, ctx);
					const list = async () => (await editor.feeds({ action: "list" }, ctx))!.items;
					await assert.rejects(editor.propose({ revision: 1, script }, ctx));
					await assert.rejects(editor.propose({ revision: 2, script: { ...script, name: "old" } }, ctx));
					const draft = (await list())[0]!;
					assert.equal(draft.enabled, false);
					const endpoint = {
						...script,
						action: "save" as const,
						path: "",
						url: "https://metrics.example.test/v1",
					};
					const sealed = await editor.feeds(
						{ ...endpoint, version: draft.version, token: "private-test-bearer" },
						ctx,
					);
					assert.equal(sealed?.items[0]?.hasToken, true);
					assert.ok(!JSON.stringify(sealed).includes("private-test-bearer"));
					await asAgent(async (agent, c) => {
						const linked = {
							...script,
							name: "linked",
							tokenFrom: name,
							...(process.platform === "linux" ? { path: "depth.json" } : {}),
						};
						await assert.rejects(
							agent.propose(
								{ revision: 1, script: { ...linked, url: "https://metrics.example.test/other" } },
								c,
							),
						);
						await assert.rejects(agent.propose({ revision: 1, script: { ...linked, path: "../outside" } }, c));
						await assert.rejects(
							agent.propose({ revision: 1, script: { ...linked, url: "http://metrics.example.test/" } }, c),
						);
						await agent.propose({ revision: 1, script: linked }, c);
						const metadata = await agent.sources({ revision: 1 }, c);
						assert.doesNotMatch(
							JSON.stringify(metadata),
							/private-test-bearer|metrics.example|depth.json|JSON.parse/,
						);
						const source = metadata.scripts.find((s) => s.name === "linked")!;
						assert.equal(source.tokenFrom, name);
						assert.ok(source.hasUrl && source.hasToken && !source.enabled);
						assert.equal(await agent.feeds({ action: "list" }, c), null);
						await assert.rejects(
							agent.sources(
								{
									revision: 1,
									set: { name, version: sealed!.items[0]!.version, url: "https://metrics.example.test/v2" },
								},
								c,
							),
						);
						await assert.rejects(
							agent.sources(
								{ revision: 1, set: { name: "linked", version: source.version, path: "a/../outside" } },
								c,
							),
						);
					});
					const linked = (await list()).find((row) => row.name === "linked")!;
					assert.ok(linked.proposed && linked.hasToken);
					assert.equal(linked.url, endpoint.url);
					if (process.platform === "linux") assert.equal(linked.path, "depth.json");
					const moved = await editor.feeds(
						{ ...endpoint, version: sealed!.items[0]!.version, url: "https://metrics.example.test/v2" },
						ctx,
					);
					const changed = moved!.items.find((row) => row.name === name)!;
					assert.equal(changed.hasToken, false);
					await assert.rejects(editor.feeds({ action: "enable", name: "linked", version: linked.version }, ctx));
					await editor.feeds({ action: "remove", name: "linked", version: linked.version }, ctx);
					const changedSource = await asAgent((agent, c) =>
						agent.sources(
							{
								revision: 1,
								set: {
									name,
									version: changed.version,
									url: "",
									path: process.platform === "linux" ? "depth.json" : "",
								},
							},
							c,
						),
					);
					const saved = (await list())[0]!;
					assert.equal(saved.proposed, true);
					if (process.platform === "linux") assert.equal(saved.folder, folder);
					const version = changedSource.scripts[0]!.version;
					assert.equal(saved.version, version);
					await assert.rejects(editor.feeds({ action: "enable", name, version: draft.version }, ctx));
					const preview = await editor.feeds({ action: "test", name, version }, ctx);
					assert.deepEqual(JSON.parse(preview!.preview!), [
						{ node: "worker", append: [33], subtitle: "33 previews waiting", status: "warning" },
						{ node: "api", status: "active" },
					]);
					assert.deepEqual(await editor.readMap({}, ctx), { revision: 1, spec: PHOTO_MAP_SPEC });
					const enabled = await editor.feeds({ action: "enable", name, version }, ctx);
					assert.ok(enabled!.items[0]?.enabled);
					await assert.rejects(
						asAgent((agent, c) =>
							agent.sources(
								{
									revision: 1,
									set: { name, version: enabled!.items[0]!.version, url: "https://metrics.example.test" },
								},
								c,
							),
						),
					);
					const snapshot = await until(
						editor.snapshot,
						(x) => x.revision === 2,
						withAbortSignal(AbortSignal.timeout(18000), ctx),
					);
					const updated = cards(snapshot.spec);
					const worker = updated.find((card) => card.id === "worker")!;
					assert.equal(worker.chart?.values?.at(-1), 33);
					assert.equal(worker.subtitle, "33 previews waiting");
					assert.equal(worker.status, "warning");
					assert.equal(updated.find((card) => card.id === "api")?.status, "active");
					const state = (await list())[0]!;
					assert.equal(state.status, "ok");
					const stopped = await editor.feeds({ action: "disable", name, version: state.version }, ctx);
					assert.equal(stopped!.items[0]!.enabled, false);
					await editor.feeds({ action: "remove", name, version: stopped!.items[0]!.version }, ctx);
					assert.deepEqual(await list(), []);
				},
				context,
				{ principal },
			);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
	}
});
