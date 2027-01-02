import assert from "node:assert/strict";
import { it } from "node:test";
import { PortainerClient, runPortainerWorkflow } from "../client.ts";
import { CHECK, EXITED, PULLED_IMAGE_ID, RUNNING, TEST_AUTH, upgradeFixture } from "./fixtures/container-upgrade.ts";

const REMOVE_OLD = "DELETE /containers/old-web?force=false&v=false";
const REMOVE_NEW = "DELETE /containers/new-web?force=false&v=false";
const HEALTHY = { State: { ...RUNNING, Health: { Status: "healthy", Log: [{ Output: "private health log" }] } } };
const STARTING = { State: { ...RUNNING, Health: { Status: "starting" } } };
const UNHEALTHY = { State: { ...RUNNING, Health: { Status: "unhealthy" } } };
const request = { name: "web", image: "web:2" };
const client = (fixture: ReturnType<typeof upgradeFixture>, signal?: AbortSignal) =>
	new PortainerClient(TEST_AUTH, { ...fixture, signal, upgradePollMs: 0, upgradeNow: fixture.now });

it("copies the effective container config and resolves every anonymous volume without losing options", async () => {
	const config = {
		Env: ["PATH=/bin", "PRIVATE=hidden environment value"],
		Cmd: ["serve-v1"],
		Entrypoint: ["/entry-v1"],
		User: "1000",
		StopSignal: "SIGQUIT",
		Healthcheck: CHECK,
		Labels: { secret: "hidden label value" },
		Volumes: { "/cache": {} },
	};
	const typed = { Type: "volume", Source: "", Target: "/typed", VolumeOptions: { NoCopy: true }, ReadOnly: true };
	const fixture = upgradeFixture({
		old: {
			Config: config,
			HostConfig: { Binds: ["named:/data/:z", "/target-only:ro", "/srv/conf:/conf:ro,rslave"], Mounts: [typed] },
			Mounts: [
				{ Type: "volume", Name: "named", Destination: "/data", RW: true },
				{ Type: "volume", Name: "target-volume", Destination: "/target-only", RW: false },
				{ Type: "volume", Name: "typed-volume", Destination: "/typed", RW: false },
				{ Type: "bind", Source: "/srv/conf", Destination: "/conf", RW: false },
				{ Type: "volume", Name: "cache-volume", Destination: "/cache", RW: true },
			],
		},
		health: [HEALTHY],
	});
	const res = await runPortainerWorkflow(
		{ ...TEST_AUTH, allowDestructive: true },
		{ endpoint_id: 1, workflow: "container.upgrade", ...request, force: true },
		{ transport: fixture.transport },
	);
	assert.deepEqual(fixture.created(), {
		...config,
		Image: "web:2",
		HostConfig: {
			AutoRemove: false,
			Binds: ["named:/data/:z", "target-volume:/target-only:ro", "/srv/conf:/conf:ro,rslave"],
			Mounts: [
				{ ...typed, Source: "typed-volume" },
				{ Type: "volume", Source: "cache-volume", Target: "/cache" },
			],
		},
	});
	assert.match(res.summary, /^Completed/);
	assert.ok(fixture.writes.includes(REMOVE_OLD), "force does not delete volumes or force removal");
	assert.doesNotMatch(
		JSON.stringify(res),
		/hidden environment value|hidden label value|private health log|raw pull body|raw create warning/,
	);
});

it("preserves VolumesFrom and rolls back a source mismatch without starting the replacement", async () => {
	const mount = { Type: "volume", Name: "inherited-data", Destination: "/data", RW: false };
	const old = { HostConfig: { VolumesFrom: ["data-owner:ro"] }, Mounts: [mount] };
	const intact = upgradeFixture({ old });
	const result = await client(intact).upgradeContainer(1, request);
	assert.equal(result.health, "running");
	assert.deepEqual(intact.created().HostConfig, { ...old.HostConfig, AutoRemove: false });
	assert.ok(intact.writes.includes(REMOVE_OLD));

	const wrong = upgradeFixture({ old, mountReplacement: [{ ...mount, Name: "empty-new-volume" }] });
	const mismatch = await client(wrong).upgradeContainer(1, request);
	assert.equal(mismatch.outcome, "rolled_back");
	assert.match(String(mismatch.detail), /did not mount the original sources/);
	assert.ok(!wrong.writes.includes("POST /containers/new-web/start"));
	assert.deepEqual(wrong.writes.slice(-3), [
		REMOVE_NEW,
		"POST /containers/old-web/rename?name=web",
		"POST /containers/old-web/start",
	]);

	const missing = upgradeFixture({ old: { HostConfig: { Binds: ["/missing"] } } });
	await assert.rejects(client(missing).upgradeContainer(1, request), /original mounts/);
	assert.deepEqual(missing.writes, []);
	assert.ok(!missing.requests.includes("POST /images/create"));
});

it("refuses previously absent mounts, changed bind sources and a moved image tag before start", async () => {
	const bind = { Type: "bind", Source: "/srv/db", Destination: "/data", RW: true };
	const old = { HostConfig: { Binds: ["/srv/db:/data"] }, Mounts: [bind] };
	for (const mounts of [
		[bind, { Type: "volume", Name: "new-empty", Destination: "/data/db", RW: true }],
		[{ ...bind, Source: "/other/db" }],
	]) {
		const fixture = upgradeFixture({ old, mountReplacement: mounts });
		assert.equal((await client(fixture).upgradeContainer(1, request)).outcome, "rolled_back");
		assert.ok(!fixture.writes.includes("POST /containers/new-web/start"));
		assert.ok(!fixture.writes.includes(REMOVE_OLD));
	}
	const moved = upgradeFixture({ createdImage: `sha256:${"b".repeat(64)}` });
	const result = await client(moved).upgradeContainer(1, request);
	assert.equal(moved.created().Image, "web:2", "keep the requested tag for future upgrades");
	assert.equal(result.stage, "verify_replacement");
	assert.equal(result.outcome, "needs_review");
	assert.equal(moved.writes.at(-1), "POST /containers/create?name=web");
	assert.ok(moved.requests.includes("GET /images/web%3A2/json"));
});

it("leaves the original untouched unless AutoRemove is explicitly off and the pulled image ID is known", async () => {
	for (const AutoRemove of [true, undefined]) {
		const fixture = upgradeFixture({ old: { HostConfig: { AutoRemove } } });
		await assert.rejects(client(fixture).upgradeContainer(1, request), /AutoRemove is off/);
		assert.deepEqual(fixture.writes, []);
		assert.ok(!fixture.requests.includes("POST /images/create"));
	}
	const unverified = upgradeFixture({
		afterReply(_req, response, transition) {
			return transition === "GET /images/web%3A2/json" ? { ...response, bodyText: "{}" } : response;
		},
	});
	await assert.rejects(client(unverified).upgradeContainer(1, request), /verify the pulled image ID/);
	assert.deepEqual(unverified.writes, []);
});

it("rechecks the exact replacement after verifying the backup, before deletion", async () => {
	for (const drift of [
		UNHEALTHY,
		{ State: { ...HEALTHY.State, Paused: true } },
		{ ...HEALTHY, RestartCount: 1 },
		{ State: { ...HEALTHY.State, StartedAt: "2027-01-01T11:10:00Z" } },
		{ ...HEALTHY, Image: PULLED_IMAGE_ID.replaceAll("a", "b") },
		{ ...HEALTHY, Mounts: [{ Type: "volume", Name: "unreviewed", Destination: "/data", RW: true }] },
	]) {
		const fixture = upgradeFixture({ health: [HEALTHY, drift] });
		const result = await client(fixture).upgradeContainer(1, request);
		assert.equal(result.outcome, "needs_review");
		assert.equal(result.stage, "verify_before_removing_backup");
		assert.equal(fixture.writes.at(-1), "POST /containers/new-web/start");
		assert.deepEqual(fixture.requests.slice(-3), [
			"GET /containers/new-web/json",
			"GET /containers/old-web/json",
			"GET /containers/new-web/json",
		]);
	}
	const deadline = upgradeFixture({
		old: { Config: { Healthcheck: CHECK } },
		health: [HEALTHY],
		healthElapsedMs: 4_000,
	});
	assert.equal((await client(deadline).upgradeContainer(1, request)).outcome, "needs_review");
	assert.ok(!deadline.writes.includes(REMOVE_OLD));
});

it("recovers definitive Docker refusals only after verifying the exact safe state", async () => {
	const create = upgradeFixture({ refuse: { "POST /containers/create": 400 } });
	assert.equal((await client(create).upgradeContainer(1, request)).outcome, "rolled_back");
	assert.deepEqual(create.writes.slice(-2), [
		"POST /containers/old-web/rename?name=web",
		"POST /containers/old-web/start",
	]);
	assert.ok(!create.writes.some((write) => write.startsWith("DELETE")));

	let lists = 0;
	const occupied = upgradeFixture({
		refuse: { "POST /containers/create": 409 },
		afterReply(_req, response, transition) {
			if (transition !== "GET /containers/json" || ++lists === 1) return response;
			return {
				...response,
				bodyText: JSON.stringify([...JSON.parse(response.bodyText!), { Id: "someone-else", Names: ["/web"] }]),
			};
		},
	});
	assert.equal((await client(occupied).upgradeContainer(1, request)).outcome, "needs_review");
	assert.equal(occupied.writes.at(-1), "POST /containers/create?name=web");

	const start = upgradeFixture({ refuse: { "POST /containers/new-web/start": 409 } });
	const status = await client(start).upgradeContainer(1, request);
	assert.equal(status.outcome, "rolled_back");
	assert.deepEqual(start.writes.slice(-3), [
		REMOVE_NEW,
		"POST /containers/old-web/rename?name=web",
		"POST /containers/old-web/start",
	]);
	assert.doesNotMatch(JSON.stringify(status), /raw refusal body/);

	const active = upgradeFixture({
		afterReply(_req, response, transition) {
			return transition === "POST /containers/new-web/start" ? { ...response, status: 409 } : response;
		},
	});
	assert.equal((await client(active).upgradeContainer(1, request)).outcome, "needs_review");
	assert.equal(active.writes.at(-1), "POST /containers/new-web/start");

	for (const status of [401, 403, 429, 500]) {
		const unknown = upgradeFixture({ refuse: { "POST /containers/new-web/start": status } });
		assert.equal((await client(unknown).upgradeContainer(1, request)).outcome, "needs_review");
		assert.equal(unknown.writes.at(-1), "POST /containers/new-web/start");
	}
});

it("uses a monotonic health budget including reads, retries transient reads, and never deletes on unknown readiness", async () => {
	const old = { Config: { Healthcheck: CHECK } };
	const retries = upgradeFixture({ old, health: [503, STARTING, HEALTHY] });
	assert.equal((await client(retries).upgradeContainer(1, request)).health, "healthy");
	assert.ok(retries.writes.includes(REMOVE_OLD));

	for (const [health, elapsed] of [
		[[{ State: { ...RUNNING, Paused: true, Health: { Status: "healthy" } } }], 1000],
		[[{ State: RUNNING }], 1000],
		[[{ State: { ...RUNNING, Health: { Status: "unexpected" } } }], 1000],
		[[{ Id: "not-the-replacement", ...HEALTHY }], 1000],
		[[503], 1000],
		[[HEALTHY], 7000],
	] as const) {
		const uncertain = upgradeFixture({ old, health, healthElapsedMs: elapsed });
		const status = await client(uncertain).upgradeContainer(1, request);
		assert.equal(status.outcome, "needs_review");
		assert.equal(status.old_id, "old-web");
		assert.equal(status.new_id, "new-web");
		assert.equal(status.previous_container_deleted, false);
		assert.ok(!uncertain.writes.some((write) => write.startsWith("DELETE")));
	}
	const stopped = upgradeFixture({ old: { State: EXITED } });
	assert.equal((await client(stopped).upgradeContainer(1, request)).outcome, "stopped");
	assert.ok(!stopped.writes.some((write) => write.includes("/start") || write.startsWith("DELETE")));
});

it("rolls back verified failures by exact ID and confirms deletion and name before restarting", async () => {
	for (const [observation, reason, stop] of [
		[UNHEALTHY, /failed its health check/, true],
		[{ State: EXITED }, /not running after start/, false],
		[{ RestartCount: 1 }, /keeps restarting/, true],
	] as const) {
		const fixture = upgradeFixture({ health: [observation] });
		const result = await client(fixture).upgradeContainer(1, request);
		assert.equal(result.outcome, "rolled_back");
		assert.match(String(result.detail), reason);
		assert.equal(fixture.writes.includes("POST /containers/new-web/stop"), stop);
		assert.deepEqual(fixture.writes.slice(-3), [
			REMOVE_NEW,
			"POST /containers/old-web/rename?name=web",
			"POST /containers/old-web/start",
		]);
		assert.deepEqual(fixture.requests.slice(-7), [
			"DELETE /containers/new-web",
			"GET /containers/new-web/json",
			"GET /containers/old-web/json",
			"POST /containers/old-web/rename",
			"GET /containers/old-web/json",
			"POST /containers/old-web/start",
			"GET /containers/old-web/json",
		]);
	}
});

it("does not roll back a replacement whose failed state is no longer verified", async () => {
	const recovered = upgradeFixture({ health: [UNHEALTHY, HEALTHY] });
	assert.equal((await client(recovered).upgradeContainer(1, request)).outcome, "needs_review");
	assert.equal(recovered.writes.at(-1), "POST /containers/new-web/start");
});

it("does not take another mutating action after a lost acknowledgement", async () => {
	for (const lost of [
		"POST /containers/old-web/stop",
		"POST /containers/old-web/rename",
		"POST /containers/create",
		"POST /containers/new-web/start",
		"POST /containers/new-web/stop",
		"DELETE /containers/new-web",
		"DELETE /containers/old-web",
		"POST /containers/old-web/start",
	]) {
		const fixture = upgradeFixture({
			health: [lost === "DELETE /containers/old-web" ? HEALTHY : UNHEALTHY],
			afterReply(_req, response, transition) {
				if (transition === lost) throw new Error("private transport detail");
				return response;
			},
		});
		const result = await client(fixture).upgradeContainer(1, request);
		assert.equal(result.outcome, "needs_review", lost);
		assert.ok(fixture.writes.at(-1)?.startsWith(lost), lost);
		assert.doesNotMatch(JSON.stringify(result), /private transport detail/);
	}
	const lostRestore = upgradeFixture({
		health: [UNHEALTHY],
		afterReply(req, response, transition) {
			if (transition === "POST /containers/old-web/rename" && new URL(req.url).searchParams.get("name") === "web") {
				throw new Error("lost restore acknowledgement");
			}
			return response;
		},
	});
	assert.equal((await client(lostRestore).upgradeContainer(1, request)).outcome, "needs_review");
	assert.equal(lostRestore.writes.at(-1), "POST /containers/old-web/rename?name=web");
});

it("revalidates the original after pull and serializes the same target across clients", async () => {
	const changed = upgradeFixture({ afterPull: { Config: { User: "changed" } } });
	await assert.rejects(client(changed).upgradeContainer(1, request), /changed during the image pull/);
	assert.deepEqual(changed.writes, []);
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const held = upgradeFixture({
		health: [HEALTHY],
		async afterReply(_req, response, transition) {
			if (transition === "POST /images/create") {
				started.resolve();
				await release.promise;
			}
			return response;
		},
	});
	const pending = client(held).upgradeContainer(1, request);
	try {
		await started.promise;
		await assert.rejects(client(held).upgradeContainer(1, { container_id: "old-web" }), /already in progress/);
	} finally {
		release.resolve();
	}
	assert.equal((await pending).outcome, "upgraded");
});

it("reports interrupted outcomes without completing a batch or changing authority", async () => {
	const fixture = upgradeFixture({
		afterReply(_req, response, transition) {
			if (transition === "POST /containers/create") throw new Error("create response lost");
			return response;
		},
	});
	const res = await runPortainerWorkflow(
		TEST_AUTH,
		{
			workflow: "container.upgrade_many",
			endpoint_id: 1,
			names: ["web", "another"],
			image: "web:2",
		},
		{ transport: fixture.transport },
	);
	assert.match(res.summary, /paused for upgrade review/);
	assert.match(JSON.stringify(res.result), /"pending":1/);
	assert.match(JSON.stringify(res.result), /"upgraded":0/);
	assert.doesNotMatch(JSON.stringify(res.result), /another/);
	assert.equal(fixture.requests.filter((r) => r === "GET /containers/json").length, 1);

	const stop = new AbortController();
	const cancelled = upgradeFixture({
		afterReply(_req, response, transition) {
			if (transition === "GET /containers/new-web/json" && cancelled.replacementStarted()) stop.abort();
			return response;
		},
	});
	await assert.rejects(client(cancelled, stop.signal).upgradeContainer(1, request), { name: "AbortError" });
	assert.equal(cancelled.writes.at(-1), "POST /containers/new-web/start");
});
