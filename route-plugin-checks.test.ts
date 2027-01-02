import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	lastValidatedMainPush,
	PUSH_VALIDATION_MARKER,
	readActions,
	VALIDATION_MARKER,
} from "./scripts/lib/main-push-baseline.ts";
import { requestedPlugins } from "./scripts/lib/plugin-selection.ts";
import { changedFilesForEvent, planChecks } from "./scripts/route-plugin-checks.ts";

const repository = "rcarmo/pi-roam-plugins";
const exampleSha = "a".repeat(40);
const completed = (name: string, conclusion = "success") => ({ name, conclusion, status: "completed" });
const attemptJobs = (siteOnly = false) => [
	{
		...completed("deploy"),
		steps: [completed(PUSH_VALIDATION_MARKER), completed("Deploy to GitHub Pages", "skipped")],
	},
	{
		...completed("build"),
		steps: [
			completed("Build the catalogue and run repository and site tests"),
			completed("Validate catalog, manifests, TypeScript, and Biome", siteOnly ? "skipped" : "success"),
			completed("Validate catalogue metadata for the site", siteOnly ? "success" : "skipped"),
		],
	},
	{
		...completed("Plugin tests (shard 1)", siteOnly ? "skipped" : "success"),
		steps: siteOnly ? [] : [completed("Run plugin test suites")],
	},
];
const pushRun = (head_sha = exampleSha) => ({
	id: 42,
	run_attempt: 2,
	path: ".github/workflows/build.yml",
	event: "push",
	head_branch: "main",
	status: "completed",
	conclusion: "success",
	repository: { full_name: repository },
	head_repository: { full_name: repository },
	head_sha,
});
const jobsPage = (jobs: ReturnType<typeof attemptJobs>, head_sha = exampleSha) => ({
	total_count: jobs.length,
	jobs: jobs.map((job) => ({ ...job, run_id: 42, run_attempt: 2, head_sha })),
});
const fixtureRead = (runs: unknown, jobs: unknown) => async (path: string) => {
	if (path.includes("/workflows/")) return { workflow_runs: runs };
	return jobs;
};

async function withHistory(
	run: (fixture: {
		dir: string;
		git: (...args: string[]) => string;
		commit: (name: string) => string;
	}) => Promise<void>,
) {
	const dir = await mkdtemp(join(tmpdir(), "plugin-route-history-"));
	try {
		const git = (...args: string[]) => {
			const res = Bun.spawnSync(
				[
					"git",
					"-c",
					"user.name=CI fixture",
					"-c",
					"user.email=ci@example.invalid",
					"-c",
					"commit.gpgsign=false",
					...args,
				],
				{ cwd: dir },
			);
			if (res.exitCode !== 0) throw new Error(res.stderr.toString());
			return res.stdout.toString().trim();
		};
		const commit = (name: string) => {
			git("add", ".");
			git("commit", "--allow-empty", "-qm", name);
			return git("rev-parse", "HEAD");
		};
		git("init", "-q", "--initial-branch=main", "--object-format=sha1");
		await run({ dir, git, commit });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

const checkedHead = (sha: string, siteOnly = false) =>
	fixtureRead([pushRun(sha)], jobsPage(attemptJobs(siteOnly), sha));

async function writeFixture(dir: string, files: Record<string, string>) {
	for (const [relative, content] of Object.entries(files)) {
		const path = join(dir, relative);
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, content);
	}
}

describe("validated main push baseline", () => {
	test("reads only the latest main push and the exact successful attempt, including a validated stale tip", async () => {
		const paths: string[] = [];
		for (const siteOnly of [false, true]) {
			const read = fixtureRead([pushRun()], jobsPage(attemptJobs(siteOnly)));
			expect(
				await lastValidatedMainPush(repository, async (path) => {
					paths.push(path);
					return await read(path);
				}),
			).toBe(exampleSha);
		}
		const expected = [
			`repos/${repository}/actions/workflows/build.yml/runs?branch=main&event=push&status=completed&per_page=30`,
			`repos/${repository}/actions/runs/42/attempts/2/jobs?per_page=100`,
		];
		expect(paths).toEqual([...expected, ...expected]);
	});

	test("rejects unsuccessful, manual, forked, foreign, or unavailable run records", async () => {
		const run = pushRun();
		for (const runs of [
			[],
			{},
			[{ ...run, status: "in_progress" }],
			[{ ...run, conclusion: "failure" }],
			[{ ...run, conclusion: "cancelled" }],
			[{ ...run, event: "workflow_dispatch" }],
			[{ ...run, event: "pull_request" }],
			[{ ...run, head_branch: "another-branch" }],
			[{ ...run, head_repository: { full_name: "somebody/fork" } }],
			[{ ...run, repository: { full_name: "somebody/other-repo" } }],
			[{ ...run, path: ".github/workflows/other.yml" }],
			[{ ...run, head_sha: "0".repeat(40) }],
			[{ ...run, run_attempt: 0 }],
		]) {
			expect(await lastValidatedMainPush(repository, fixtureRead(runs, jobsPage(attemptJobs())))).toBeUndefined();
		}
	});

	test("rejects truncated jobs pages, deploy-only retries, old marker-less runs and incorrect matrix results", async () => {
		const jobs = attemptJobs();
		const [deploy, build, shard] = jobs;
		const complete = jobsPage(jobs);
		for (const page of [
			{ ...complete, total_count: 101 }, // Do not trust a potentially incomplete page.
			{ ...complete, jobs: complete.jobs.map((job) => ({ ...job, run_attempt: 1 })) },
			jobsPage(jobs, "b".repeat(40)), // Never read results for a different commit.
			jobsPage([deploy!]), // A deploy-only retry is missing this attempt's checks.
			jobsPage([{ ...deploy!, steps: [completed("Deploy to GitHub Pages")] }, build!, shard!]),
			jobsPage([deploy!, build!]),
			jobsPage([deploy!, build!, { ...shard!, conclusion: "skipped" }]),
			jobsPage([deploy!, build!, { ...shard!, conclusion: "failure" }]),
			jobsPage([deploy!, build!, { ...shard!, steps: [completed("Run plugin test suites", "failure")] }]),
		]) {
			expect(await lastValidatedMainPush(repository, fixtureRead([pushRun()], page))).toBeUndefined();
		}
	});

	test("falls back for either API lookup failure without forwarding or exposing the token", async () => {
		const token = "fixture-not-a-real-token";
		const options: RequestInit[] = [];
		const read = readActions("https://api.example.invalid/", token, async (_url, init) => {
			options.push(init);
			return new Response(token, { status: 403 });
		});
		expect(await lastValidatedMainPush(repository, read)).toBeUndefined();
		expect(options).toHaveLength(1);
		expect(options[0]?.redirect).toBe("error");
		expect(new Headers(options[0]?.headers).get("authorization")).toBe(`Bearer ${token}`);
		await expect(read("some-path")).rejects.toThrow(/^GitHub Actions API returned 403$/);
		expect(
			await lastValidatedMainPush(repository, async (path) => {
				if (path.includes("/workflows/")) return { workflow_runs: [pushRun()] };
				throw new Error("jobs request unavailable");
			}),
		).toBeUndefined();
		expect(
			await lastValidatedMainPush(
				repository,
				readActions("https://api.example.invalid", "", async () => {
					throw new Error("should not make an unauthenticated request");
				}),
			),
		).toBeUndefined();
	});
});

test("catalogue and Hydra CI install and verify the exact Bun pin", async () => {
	const setup = "./.github/actions/setup-pinned-bun";
	for (const [file, names] of [
		["build", ["routes", "repository", "plugin-tests", "site"]],
		["hydra", ["gate", "build"]],
	] as const) {
		const fileBody = await Bun.file(join(import.meta.dir, `.github/workflows/${file}.yml`)).text();
		const workflow = Bun.YAML.parse(fileBody) as {
			jobs: Record<string, { steps: { uses?: string }[] }>;
			on: Record<string, { paths?: string[] }>;
		};
		for (const name of names) expect(workflow.jobs[name]?.steps.some((step) => step.uses === setup)).toBe(true);
		expect(fileBody).not.toContain("bun-version-file:");
		if (file === "hydra") {
			for (const event of ["pull_request", "push"]) {
				expect(workflow.on[event]?.paths).toContain(".github/actions/setup-pinned-bun/**");
			}
		}
	}
	const action = Bun.YAML.parse(await Bun.file(join(import.meta.dir, setup, "action.yml")).text()) as {
		runs: { steps: { id?: string; run?: string; with?: Record<string, string>; env?: Record<string, string> }[] };
	};
	const [read, install, verify] = action.runs.steps;
	expect(read?.id).toBe("pin");
	expect(install?.with?.["bun-version"]).toBe(`\${{ steps.pin.outputs.version }}`);
	expect(verify?.env?.EXPECTED_BUN_VERSION).toBe(`\${{ steps.pin.outputs.version }}`);
	const dir = await mkdtemp(join(tmpdir(), "ci-bun-pin-"));
	try {
		const version = join(dir, "BUN_VERSION");
		const output = join(dir, "github-output");
		const shell = (source: string, variables: Record<string, string> = {}) =>
			Bun.spawnSync(["bash", "-c", source], {
				env: {
					...process.env,
					PATH: `${dir}:${process.env.PATH}`,
					GITHUB_WORKSPACE: dir,
					GITHUB_OUTPUT: output,
					...variables,
				},
			});
		await writeFile(version, "9.8.7\n");
		expect(shell(read!.run!).exitCode).toBe(0);
		expect(await Bun.file(output).text()).toBe("version=9.8.7\n");
		await writeFile(output, "");
		await writeFile(version, "latest\n");
		expect(shell(read!.run!).exitCode).not.toBe(0);
		expect(await Bun.file(output).text()).toBe("");
		await writeFile(
			join(dir, "bun"),
			'#!/bin/sh\n[ "$1" = --version ] || exit 99\nprintf "%s\\n" "$FIXTURE_BUN_VERSION"\n',
			{ mode: 0o700 },
		);
		const expected = { EXPECTED_BUN_VERSION: "9.8.7" };
		expect(shell(verify!.run!, { ...expected, FIXTURE_BUN_VERSION: "9.8.7" }).exitCode).toBe(0);
		expect(shell(verify!.run!, { ...expected, FIXTURE_BUN_VERSION: "9.8.8" }).exitCode).not.toBe(0);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

const newJobs = (plugins: string[], site: boolean, shared = false) => [
	{ ...completed("routes"), steps: [completed("Route checks from pull request or push diff")] },
	{
		...completed("repository"),
		steps: [
			completed("Check catalogue and shared sources"),
			completed("Run repository tests"),
			completed("Run shared component tests", shared ? "success" : "skipped"),
		],
	},
	{
		...completed("site", site ? "success" : "skipped"),
		steps: site ? [completed("Build and validate the catalogue site")] : [],
	},
	{
		...completed("validation"),
		steps: [
			completed(VALIDATION_MARKER),
			completed(`Validated selection: plugins=${plugins.join(",") || "-"}; site=${site}; shared=${shared}`),
		],
	},
	{ ...completed("deploy", site ? "failure" : "skipped"), steps: [] },
	...plugins.map((plugin) => ({
		...completed(`Plugin checks (${plugin})`),
		steps: [completed("Check selected plugin"), completed("Test selected plugin")],
	})),
];

test("new validation evidence covers the exact attempt, independent of publication", async () => {
	const accepted = async (jobs: ReturnType<typeof newJobs>) =>
		lastValidatedMainPush(repository, fixtureRead([{ ...pushRun(), conclusion: "failure" }], jobsPage(jobs)));
	const full = newJobs(["flint", "proxmox"], true, true);
	expect(await accepted(full)).toBe(exampleSha);
	expect(await accepted(newJobs([], false))).toBe(exampleSha);
	expect(await accepted([...newJobs([], false), { ...completed("plugin-tests", "skipped"), steps: [] }])).toBe(
		exampleSha,
	);
	for (const name of [
		"routes",
		"repository",
		"site",
		"validation",
		"Plugin checks (flint)",
		"Plugin checks (proxmox)",
	]) {
		expect(await accepted(full.filter((job) => job.name !== name))).toBeUndefined();
		expect(
			await accepted(full.map((job) => (job.name === name ? { ...job, conclusion: "failure" } : job))),
		).toBeUndefined();
	}
	expect(await accepted([...full, full[0]!])).toBeUndefined();
	expect(await accepted([...newJobs([], false), full.at(-1)!])).toBeUndefined();
	const failedStep = full.map((job) =>
		job.name === "Plugin checks (flint)"
			? { ...job, steps: [completed("Check selected plugin"), completed("Test selected plugin", "failure")] }
			: job,
	);
	expect(await accepted(failedStep)).toBeUndefined();
});

test("a failed or partial newer run is not the independently validated ancestor", async () => {
	const partial = { ...pushRun("b".repeat(40)), id: 77, conclusion: "failure" };
	const old = pushRun();
	expect(
		await lastValidatedMainPush(repository, async (path) =>
			path.includes("/workflows/")
				? { workflow_runs: [partial, old] }
				: path.includes("/runs/77/")
					? jobsPage(newJobs(["flint"], true).slice(-1))
					: jobsPage(attemptJobs()),
		),
	).toBe(exampleSha);
});

test("CI check and test CLI selection cannot default to all, accept a batch, or accept an unknown slug", () => {
	const known = ["flint", "proxmox"];
	for (const bad of [undefined, "", " flint", "flint,proxmox", "flint,", "unknown", "../flint"]) {
		expect(() => requestedPlugins(known, bad, true)).toThrow("exactly one known");
	}
	expect(requestedPlugins(known, "flint", true)).toEqual(["flint"]);
	expect(requestedPlugins(known, undefined, false)).toEqual(known);
});

test("site, publication, and exact one-plugin entries have separate triggers", () => {
	const slugs = ["flint", "hydra", "proxmox"];
	for (const file of [
		"bun.lock",
		"package.json",
		"BUN_VERSION",
		"README.md",
		"shared/test/README.md",
		"shared/test/preview/index.ts",
		"shared/test/preview/client.ts",
		"shared/node_modules/README.md",
		"shared/.fixtures/README.md",
		"AGENTS.md",
		".github/workflows/build.yml",
		"shared/markdown-source/view.ts",
		"plugins/flint/docs/agent-guide.md",
		"plugins/deleted/test/example.md",
	]) {
		const plan = planChecks("push", [file], [file], slugs);
		expect(plan.plugins, file).toBe("");
		expect([plan.siteCheck, plan.publish], file).toEqual([false, false]);
	}
	for (const file of [
		"book/memo.md",
		"build.ts",
		"scripts/site/book/theme.ts",
		"scripts/lib/catalog-order.ts",
		"DESIGN.md",
		"catalog.json",
		"assets/screenshots/page.png",
		"assets/icons/brand.svg",
		"plugins/flint/README.md",
		"plugins/flint/CHANGELOG.md",
		"shared/README.md",
		"shared/testing/README.md",
		"shared/viewport/README.md",
		"shared/viewport/preview/client.ts",
	]) {
		expect(planChecks("push", [file], [file], slugs).publish, file).toBe(true);
		expect(planChecks("pull_request", [file], [file], slugs), file).toMatchObject({
			siteCheck: true,
			publish: false,
		});
	}
	const files = [
		"plugins/flint/test/a\nb.md",
		"plugins/proxmox/server.ts",
		"plugins/flint/worker.ts",
		"plugins/hydra/skills/hydra-provision/SKILL.md",
	];
	expect(planChecks("push", files, files, slugs)).toMatchObject({
		plugins: "flint,hydra,proxmox",
		matrix: { include: [{ plugin: "flint" }, { plugin: "hydra" }, { plugin: "proxmox" }] },
		siteCheck: false,
		publish: false,
	});
	expect(planChecks("push", ["site-layout.test.ts"], ["site-layout.test.ts"], slugs)).toMatchObject({
		siteCheck: true,
		publish: false,
	});
});

test("uses NUL diff names, both sides of renames, PR merge base and separate deployed baseline on main", async () => {
	await withHistory(async ({ dir, git, commit }) => {
		await writeFixture(dir, { "plugins/flint/test/old.md": "fixture" });
		const original = commit("published");
		git("update-ref", "refs/remotes/origin/gh-pages", commit(`deploy: ${original}`));
		await writeFixture(dir, { "book/memo.md": "pending publish" });
		const validated = commit("validated without publication");
		git("switch", "-qc", "feature");
		await mkdir(join(dir, "plugins/proxmox/test"), { recursive: true });
		git("mv", "plugins/flint/test/old.md", "plugins/proxmox/test/new\nname.md");
		const head = commit("move fixture");
		git("switch", "-q", "main");
		await writeFixture(dir, { "plugins/hydra/server.ts": "base drift" });
		const advanced = commit("main moved");
		git("switch", "-q", "feature");
		const context = { repository, ref: "refs/heads/main", event: "pull_request", prBase: advanced, head };
		const paths = ["plugins/flint/test/old.md", "plugins/proxmox/test/new\nname.md"];
		expect(await changedFilesForEvent(dir, context, checkedHead(validated))).toEqual({
			base: validated,
			publishedBase: validated,
			files: paths,
			publishedFiles: paths,
			previewInputs: new Set(),
			dependencies: { validation: false, published: false },
		});
		for (const event of ["push", "workflow_dispatch"]) {
			const result = await changedFilesForEvent(dir, { ...context, event }, checkedHead(validated));
			expect(result).toMatchObject({ base: validated, publishedBase: original, files: paths });
			expect(planChecks(event, result.files, result.publishedFiles, ["flint", "proxmox"])).toMatchObject({
				plugins: "flint,proxmox",
				publish: true,
			});
			await expect(changedFilesForEvent(dir, { ...context, event }, checkedHead(advanced))).rejects.toThrow(
				"validated main push ancestor",
			);
		}
		await expect(
			changedFilesForEvent(
				dir,
				{ ...context, event: "workflow_dispatch", ref: "refs/heads/feature" },
				checkedHead(validated),
			),
		).rejects.toThrow("No unique trusted diff base");
		git("update-ref", "refs/remotes/origin/gh-pages", head);
		await expect(changedFilesForEvent(dir, { ...context, event: "push" }, checkedHead(validated))).rejects.toThrow(
			"deployed Pages source",
		);
	});
});

const workflow = async () =>
	Bun.YAML.parse(await Bun.file(join(import.meta.dir, ".github/workflows/build.yml")).text()) as {
		permissions: Record<string, string>;
		jobs: Record<
			string,
			{
				steps: {
					name?: string;
					id?: string;
					uses?: string;
					run?: string;
					if?: string;
					with?: Record<string, string>;
				}[];
				permissions?: Record<string, string>;
				strategy?: Record<string, unknown>;
				needs?: string[];
				if?: string;
			}
		>;
	};

describe("publication workflow", () => {
	test("checks one plugin per job and the exact same-attempt site without write access", async () => {
		const { jobs, permissions } = await workflow();
		expect(permissions).toEqual({ contents: "read" });
		expect(jobs.routes?.permissions).toEqual({ contents: "read", actions: "read" });
		expect(jobs["plugin-tests"]?.strategy).toMatchObject({ "fail-fast": false, "max-parallel": 6 });
		expect(jobs["plugin-tests"]?.steps.map((step) => step.name)).toEqual(
			expect.arrayContaining(["Check selected plugin", "Test selected plugin"]),
		);
		expect(jobs.site?.if).toBe("needs.routes.outputs.site_check == 'true'");
		const upload = jobs.site?.steps.find((step) => step.name === "Upload the publication build");
		expect(upload?.if).toContain("needs.routes.outputs.publish == 'true' && github.ref == 'refs/heads/main'");
		expect(upload?.with).toMatchObject({
			name: `catalog-site-\${{ github.run_attempt }}`,
			"include-hidden-files": true,
		});
		expect(jobs.deploy?.needs).toEqual(["routes", "validation"]);
		expect(jobs.deploy?.permissions).toEqual({ contents: "write" });
		expect(jobs.deploy?.steps.slice(1).map((step) => step.uses?.split("@")[0])).toEqual([
			"actions/download-artifact",
			"peaceiris/actions-gh-pages",
		]);
		expect(jobs.deploy?.steps[1]?.with?.name).toBe(upload?.with?.name);
		expect(jobs.deploy?.steps[2]?.with?.full_commit_message).toBe(`deploy: \${{ github.sha }}`);
		const scripts = await Bun.file(join(import.meta.dir, "package.json")).json();
		expect(scripts.scripts["test:repo"]).not.toContain("site-layout.test.ts");
		expect(scripts.scripts["test:site"]).toBe("bun test site-layout.test.ts");
	});

	test("validation job rejects failed, absent, or unexpectedly skipped required jobs", async () => {
		const { jobs } = await workflow();
		const run = jobs.validation?.steps[0]?.run;
		expect(jobs.validation?.needs).toEqual(["routes", "repository", "plugin-tests", "site"]);
		const success = {
			ROUTES: "success",
			REPOSITORY: "success",
			PLUGIN_RESULT: "success",
			SELECTED: "flint",
			SITE_RESULT: "success",
			SITE_REQUIRED: "true",
		};
		const check = (edits: Record<string, string>) =>
			Bun.spawnSync(["bash", "-c", run!], { env: { ...process.env, ...success, ...edits } }).exitCode;
		expect(check({})).toBe(0);
		expect(check({ SELECTED: "", PLUGIN_RESULT: "skipped", SITE_RESULT: "skipped", SITE_REQUIRED: "false" })).toBe(0);
		const failures: Record<string, string>[] = [
			{ ROUTES: "failure" },
			{ REPOSITORY: "skipped" },
			{ PLUGIN_RESULT: "skipped" },
			{ SITE_RESULT: "skipped" },
			{ SITE_REQUIRED: "" },
			{ SELECTED: "" },
		];
		for (const edits of failures) expect(check(edits)).not.toBe(0);
	});
	test("the live main check skips obsolete publication and fails closed on lookup errors", async () => {
		const { jobs } = await workflow();
		const run = jobs.deploy?.steps[0]?.run;
		expect(run).toBeDefined();
		const dir = await mkdtemp(join(tmpdir(), "plugin-route-tip-"));
		try {
			await writeFile(
				join(dir, "gh"),
				'#!/bin/sh\n[ "$1" = api ] && [ "$2" = "repos/$GITHUB_REPOSITORY/git/ref/heads/main" ] || exit 99\n[ "$LOOKUP_EXIT" = 0 ] || exit "$LOOKUP_EXIT"\nprintf "%s\\n" "$MAIN_TIP"\n',
				{ mode: 0o700 },
			);
			const output = join(dir, "github-output");
			for (const [tip, lookupExit, expectedExit, shouldPublish] of [
				[exampleSha, "0", 0, true],
				["b".repeat(40), "0", 0, false],
				["not-a-commit", "0", 1, false],
				["", "14", 14, false],
			] as const) {
				await writeFile(output, "");
				const result = Bun.spawnSync(["bash", "-c", run!], {
					env: {
						...process.env,
						PATH: `${dir}:${process.env.PATH}`,
						GITHUB_REPOSITORY: repository,
						GITHUB_SHA: exampleSha,
						GITHUB_OUTPUT: output,
						MAIN_TIP: tip,
						LOOKUP_EXIT: lookupExit,
					},
				});
				expect(result.exitCode).toBe(expectedExit);
				expect(await Bun.file(output).text()).toBe(shouldPublish ? "current=true\n" : "");
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

test("only reachable preview sources trigger site validation", async () => {
	await withHistory(async ({ dir, commit }) => {
		await writeFixture(dir, {
			"shared/example/preview/index.ts": 'import "../dep.ts";',
			"shared/example/dep.ts": 'import "./leaf.ts";',
			"shared/example/leaf.ts": 'export const title = "Initial";',
			"shared/example/unrelated.ts": 'export const title = "Initial";',
			"shared/example/preview/unused.ts": "export {};",
		});
		const prBase = commit("preview baseline");
		const read = async () => {
			throw new Error("PR routing must not call Actions");
		};
		const route = async (head: string) => {
			const diff = await changedFilesForEvent(
				dir,
				{ event: "pull_request", ref: "refs/pull/1/merge", repository, prBase, head },
				read,
			);
			return planChecks("pull_request", diff.files, diff.publishedFiles, [], diff.previewInputs);
		};
		await writeFixture(dir, {
			"shared/example/unrelated.ts": 'export const title = "Changed";',
			"shared/example/preview/unused.ts": "export const unused = true;",
		});
		expect(await route(commit("unrelated runtime and unused preview file"))).toMatchObject({
			siteCheck: false,
			sharedChecks: true,
			publish: false,
		});
		await writeFixture(dir, { "shared/example/leaf.ts": 'export const title = "Changed";' });
		expect(await route(commit("transitive preview input"))).toMatchObject({
			siteCheck: true,
			publish: false,
			plugins: "",
		});
	});
});

test("caches only downloads, and Hydra prepares SBOMs and artifacts only for an authorized release", async () => {
	const bun = Bun.YAML.parse(
		await Bun.file(join(import.meta.dir, ".github/actions/install-frozen-bun/action.yml")).text(),
	) as {
		runs: { steps: { uses?: string; with?: { path: string; key: string }; if?: string; run?: string }[] };
	};
	const [restore, install, save] = bun.runs.steps;
	expect(restore?.uses).toMatch(/^actions\/cache\/restore@[a-f0-9]{40}$/u);
	expect(save?.uses).toMatch(/^actions\/cache\/save@[a-f0-9]{40}$/u);
	expect(install?.run).toContain("bun install --frozen-lockfile --ignore-scripts");
	expect(restore?.with?.path).toBe(`\${{ runner.temp }}/bun-package-downloads`);
	for (const input of [
		"runner.os",
		"runner.arch",
		"BUN_VERSION",
		"NODE_VERSION",
		"bunfig.toml",
		"bun.lock",
		"package.json",
	])
		expect(restore?.with?.key).toContain(input);
	expect(save?.if).toContain(
		"github.event_name == 'push' && github.ref == 'refs/heads/main' && github.repository == 'rcarmo/pi-roam-plugins'",
	);
	const hydra = Bun.YAML.parse(await Bun.file(join(import.meta.dir, ".github/workflows/hydra.yml")).text()) as Awaited<
		ReturnType<typeof workflow>
	>;
	const { gate, installer, build, release } = hydra.jobs;
	expect(installer?.if).toBe("needs.routes.outputs.tooling == 'true'");
	expect(installer?.steps.some((step) => step.run === "bun test tools/hydra/release.test.mjs")).toBe(true);
	expect(installer?.steps.some((step) => step.run?.includes("rustup"))).toBe(false);
	expect(build?.if).toBe("needs.routes.outputs.native == 'true'");
	for (const step of build?.steps.filter(
		(step) => step.name?.includes("SBOM") || step.uses?.startsWith("actions/upload-artifact"),
	) ?? [])
		expect(step.if).toBe(gate?.if);
	const rust = build?.steps.find((step) => step.name === "Restore Cargo download cache");
	expect(rust?.with?.path?.trim().split("\n")).toEqual([
		"~/.cargo/registry/index",
		"~/.cargo/registry/cache",
		"~/.cargo/git/db",
	]);
	expect(rust?.with?.key).toContain(`\${{ matrix.arch }}-\${{ env.RUSTUP_TOOLCHAIN }}-release`);
	expect(release?.needs).toEqual(["gate", "build", "installer"]);
	for (const step of release?.steps.filter((step) => step.uses?.startsWith("actions/download-artifact")) ?? [])
		expect(step.with?.name).toContain(`\${{ github.run_attempt }}`);
});

test("routes exact catalogue lock closures, keeping test-only inputs and the Pages baseline separate", async () => {
	await withHistory(async ({ dir, git, commit }) => {
		const root = { name: "demo", devDependencies: { pagedjs: "0.4.3", jsdom: "31.0.1" } };
		const row = (id: string, dependencies = {}) => [id, "", { dependencies }, "fixture-integrity"];
		const original = {
			lockfileVersion: 2,
			configVersion: 1,
			workspaces: { "": root },
			packages: {
				pagedjs: row("pagedjs@0.4.3", { parser: "^1.0.0" }),
				parser: row("parser@1.0.0"),
				jsdom: row("jsdom@31.0.1"),
				"@biomejs/biome": row("@biomejs/biome@2.3.5"),
				unrelated: row("unrelated@1.0.0"),
			},
		};
		await writeFixture(dir, {
			"build.ts": 'import "pagedjs";',
			"site-layout.test.ts": 'import "jsdom";',
			"shared/test/preview/index.ts": 'import "unrelated";',
			"shared/test/README.md": "This directory is not a gallery component.",
			"package.json": JSON.stringify(root),
			"bun.lock": JSON.stringify(original),
		});
		const base = commit("published book runtime");
		git("update-ref", "refs/remotes/origin/gh-pages", commit(`deploy: ${base}`));
		const route = async (head: string, event = "push", checked = base) => {
			const diff = await changedFilesForEvent(
				dir,
				{ event, ref: "refs/heads/main", repository, prBase: base, head },
				checkedHead(checked),
			);
			return planChecks(event, diff.files, diff.publishedFiles, [], diff.previewInputs, diff.dependencies);
		};
		const writeLock = async (patch: Record<string, ReturnType<typeof row>>) => {
			git("reset", "--hard", base);
			await writeFixture(dir, {
				"bun.lock": JSON.stringify({ ...original, packages: { ...original.packages, ...patch } }),
			});
			return commit("lock change");
		};
		const unrelated = await writeLock({ unrelated: row("unrelated@2.0.0") });
		expect(await route(unrelated)).toMatchObject({ plugins: "", siteCheck: false, publish: false });
		const relocated = await writeLock({ parser: row("parser@2.0.0"), "pagedjs/parser": original.packages.parser });
		expect(await route(relocated)).toMatchObject({ siteCheck: false, publish: false });
		const siteTool = await writeLock({ jsdom: row("jsdom@31.0.1+new") });
		expect(await route(siteTool)).toMatchObject({ siteCheck: true, publish: false });
		const output = await writeLock({ parser: row("parser@1.1.0") });
		expect(await route(output)).toMatchObject({ siteCheck: true, publish: true });
		expect(await route(output, "pull_request")).toMatchObject({ siteCheck: true, publish: false });
		const direct = await writeLock({ pagedjs: row("pagedjs@0.4.3+new", { parser: "^1.0.0" }) });
		expect(await route(direct)).toMatchObject({ siteCheck: true, publish: true });
		await writeFixture(dir, { ".github/workflows/build.yml": "# no site input" });
		expect(await route(commit("checked output still waiting to publish"), "push", direct)).toMatchObject({
			siteCheck: true,
			publish: true,
		});
		await writeFixture(dir, { "bun.lock": "{ corrupt lock" });
		await expect(route(commit("malformed lock"))).rejects.toThrow(
			"Check the committed package.json and frozen bun.lock endpoints",
		);
	});
});
