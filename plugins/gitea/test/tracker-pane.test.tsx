// catalogue-test: preferences
// roam-test: server shared/test/scheme.node.ts
// roam-test: server plugins/gitea/test/screenshot.node.ts
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, PluginError } from "@earendil-works/pi-roam/v1";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { CloseReady } from "../../../shared/pane-close/test/close-request.tsx";
import {
	sidePaneId,
	TabNameReporters,
	TestSessionTabsProvider,
	tabArea,
} from "../../../shared/pane-close/test/tabs.tsx";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { fixturePage } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import { type CommentOutcome, type CommentPreview, CommentReviews, type PendingComment } from "../comments-contract.ts";
import {
	type BrowsePage,
	type BrowseQuery,
	DAY,
	type DiffTarget,
	GiteaCommitChartPreference,
	GiteaCommitsPreference,
	GiteaIssuesPreference,
	GiteaPaneClose,
	GiteaPullsPreference,
	GiteaStarsPreference,
	type ItemDetails,
	type Repo,
	type Selection,
	type Snapshot,
	TrackerV2,
} from "../contract.ts";
import { GiteaPane } from "../contract.web.ts";
import { messages } from "../messages.ts";
import web, { TrackerPane } from "../web.tsx";
import { pressRight, saveSnapshot } from "./screenshot.node.ts";

const session = ids.session("gitea-tracker");
const conversation = ids.conversation("2");
const origin = "https://forge.example:3443";
const url = `${origin}/team/public/pulls/7`;
const sha = `fade012345${"a".repeat(30)}`;
const tsPatch = [
	"diff --git a/src/pane.ts b/src/pane.ts",
	"--- a/src/pane.ts",
	"+++ b/src/pane.ts",
	"@@ -1,5 +1,5 @@",
	" export function label(name: string) {",
	"-  /* Use the old label",
	'+  const prefix = "Ready";',
	`   const message = \`<script>\${name}</script>\`;`,
	"-  */ return name;",
	"+  return prefix + message;",
	" }",
	"",
].join("\n");
const patch =
	tsPatch +
	[
		"diff --git a/note.txt b/note.txt",
		"--- /dev/null",
		"+++ b/note.txt",
		"@@ -0,0 +1 @@",
		`+<em>Plain fixture</em> ${"a".repeat(150)}`,
		"\\ No newline at end of file",
	].join("\n");
const longTitle =
	"Keep refresh, selection and the repository activity pane responsive with long issue and pull request titles";
const longPath = "components/repository-activity/screens/recent-changes/format-default-branch-commit-timestamp.ts";
const fixtureDetail: ItemDetails = {
	description: "## Private PR fixture",
	comments: { rows: [{ id: 1, author: "alex", at: Date.now(), body: "The new timer is easier to test." }], total: 1 },
	pull: {
		base: { ref: "main", sha },
		head: { ref: "feature/activity" },
		mergeBase: sha,
		files: 3,
		additions: 44,
		deletions: 7,
	},
	reviews: { rows: [{ id: 1, author: "sam", state: "APPROVED", comments: 2, dismissed: false }], total: 1 },
	files: {
		rows: [
			{ name: "src/pane.ts", status: "modified", additions: 34, deletions: 5 },
			{ name: longPath, status: "added", additions: 10, deletions: 0 },
		],
		total: 3,
	},
};
const share = "Send to Agent: team/public · PR #7";

async function mount(
	test: TestContext,
	options: {
		preferences?: boolean;
		connected?: boolean;
		check?: () => Promise<boolean>;
		refresh?: () => Promise<boolean>;
		beforeWrite?: () => Promise<void>;
		closeRequests?: boolean;
		comments?: {
			rows: PendingComment[];
			preview: (id: string) => Promise<CommentPreview | null>;
			approve: (ticket: string) => Promise<CommentOutcome>;
		};
		readDetails?: (args: Selection) => Promise<ItemDetails>;
		readDiff?: (args: DiffTarget) => Promise<string>;
		readBrowse?: (args: BrowseQuery) => Promise<BrowsePage>;
		shot?: boolean;
		withDisplay?: boolean;
		longCommit?: boolean;
	} = {},
) {
	const now = Date.now();
	const row: Repo = {
		name: "team/public",
		at: now,
		active: now,
		partial: !options.shot,
		clipped: false,
		public: true,
		code: { commits: { status: "ready", at: now }, pushes: { status: "ready", at: now } },
		commits: { branch: "main", rows: [] },
		pushes: { rows: [], limited: false },
		description: "Old description",
		website: "https://website.example",
		days:
			options.shot || options.withDisplay
				? Array.from({ length: 30 }, (_, i) => ({
						day: Math.floor(now / DAY) * DAY - (29 - i) * DAY,
						stars: i > 24 ? 9 : 8,
						observed: true,
						issues: i % 4,
						pulls: i % 3,
						commits: (i * 7) % 11,
					}))
				: [],
		items: [
			{
				pr: true,
				title: options.shot || options.withDisplay ? longTitle : "Do not share this title",
				number: 7,
				created: now,
				updated: now,
				state: "merged",
				comments: 4,
			},
			...(options.shot || options.withDisplay
				? [
						{
							pr: false,
							title: "Clarify when a scheduled refresh is paused",
							number: 8,
							created: now - 2 * DAY,
							updated: now - 28 * 60_000,
							state: "open" as const,
							comments: 2,
						},
					]
				: []),
		],
	};
	const rows: Repo[] = [
		row,
		{
			...row,
			name: "team/private",
			public: false,
			items: [
				{
					pr: true,
					title: "Keep refresh state on resize",
					number: 7,
					created: now,
					updated: now,
					state: "draft",
					comments: 0,
				},
			],
			commits: {
				branch: "main",
				rows: [
					{
						sha,
						author: "alex",
						title: options.longCommit ? `${longTitle} ${"unbroken".repeat(18)}` : "Bound refresh requests",
						at: now - 60_000,
					},
				],
			},
			pushes: {
				rows: [
					{ id: 8, branch: "feature/retry", author: "alex", at: now - 120_000, count: 4 },
					...(options.shot
						? [
								{ id: 10, branch: "main", author: "sam", at: now - 240_000, count: 2 },
								{ id: 11, branch: "feature/retry", author: "jo", at: now - 600_000, count: 1 },
							]
						: []),
				],
				limited: false,
			},
			releases: [{ id: 9, tag: "v0.4.0", title: "Refresh improvements", at: now - 3600_000 }],
		},
		{ ...row, name: "team/stale", at: now - 3_600_001 },
		{ ...row, name: "../outside", public: true },
	];
	const snapshot: Snapshot = {
		settings: {
			repos: (options.shot || options.withDisplay ? rows.slice(0, 2) : rows).map((r) => r.name),
			enabled: true,
			start: 0,
			end: 0,
		},
		origin,
		binding: "initial-binding",
		settingsRevision: 0,
		selectionRevision: 0,
		account: options.shot ? "operator" : "rui",
		customCa: false,
		zone: "UTC",
		last: now,
		busy: false,
		failed: [],
		rows: options.shot || options.withDisplay ? rows.slice(0, 2) : rows,
		rateUntil: 0,
	};
	const start =
		options.connected === false ? { ...snapshot, origin: "", account: "", binding: "", rows: [] } : snapshot;
	const writes: unknown[] = [];
	const checks: unknown[] = [];
	const connections: unknown[] = [];
	const sends: unknown[] = [];
	const reads: Selection[] = [];
	const diffs: DiffTarget[] = [];
	const browses: BrowseQuery[] = [];
	let change: ((value: Snapshot) => void) | undefined;
	let attemptClose: (() => void) | undefined;
	let changeComments: ((value: PendingComment[]) => void) | undefined;
	const cancelledComments: string[] = [];
	const id = sidePaneId(GiteaPane.part);
	const { tabs, closed } = tabArea(id, []);
	const page = await fixturePage(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: session, kind: ids.kind("pi.sessions.session"), name: "Tracker test" }],
			},
			builtIns: [
				"things",
				"chrome",
				"commands",
				"preferences",
				"sessions",
				"transcript",
				"mentions",
				"layout",
				"coding",
			],
			facets: [{ name: "rcarmo.gitea", facet: web }],
			serve: [
				...(options.closeRequests
					? [
							{
								session,
								serve: (host: Parameters<import("../../../shared/test/component.ts").StandIn["serve"]>[0]) =>
									host.serve(
										GiteaPaneClose,
										(_params, _principal, _admitted, self) => {
											const event = self.events<Record<string, never>>();
											attemptClose = () => event.emit({});
											return { requested: () => event };
										},
										{ admit: () => constant(allow({ granted: ["read"] })) },
									),
							},
						]
					: []),
				{
					serve: (host) =>
						host.serve(
							CommentReviews,
							(_params, _principal, _admitted, self) => {
								const queue = self.writable(options.comments?.rows ?? []);
								changeComments = (rows) => queue.set(rows);
								return {
									pending: self.derive([queue], ([rows]) => rows),
									preview: async ({ id }) => options.comments?.preview(id) ?? null,
									approve: async ({ ticket }) => {
										queue.set([]);
										return options.comments?.approve(ticket) ?? "refused";
									},
									cancel: async ({ id }) => {
										cancelledComments.push(id);
										queue.set(queue.value.filter((row) => row.id !== id));
										return true;
									},
								};
							},
							{ admit: () => constant(allow({})) },
						),
				},
				sendStandIn(
					session,
					(args, key) => {
						sends.push({ parts: args.parts, key });
					},
					true,
				),
				{
					serve: (host) =>
						host.serve(
							TrackerV2,
							(_params, _principal, _admitted, self) => {
								const cell = self.writable(start);
								change = (value) => cell.set(value);
								return {
									snapshot: self.derive([cell], ([value]) => value),
									discover: async () => ["team/new"],
									configure: async () => true,
									refresh: async () => options.refresh?.() ?? true,
									connect: async (args) => {
										connections.push(args);
										cell.set({ ...snapshot, customCa: args.allowInsecureTls });
										return true;
									},
									disconnect: async () => true,
									write: async (args) => {
										writes.push(args);
										await options.beforeWrite?.();
										return `${args.owner}/${args.name}`;
									},
									browse: async (args) => {
										browses.push(args);
										return (
											options.readBrowse?.(args) ?? {
												repo: {
													name: args.repo,
													visibility: "private" as const,
													archived: false,
													description: "Browsed repository",
													website: "",
													defaultBranch: "main",
													openIssues: 2,
													stars: 5,
												},
												items: [
													{
														number: 3,
														pr: false,
														title: "An older private issue",
														created: now - 90 * DAY,
														updated: now - 80 * DAY,
														state: "closed" as const,
														comments: 1,
													},
												],
												page: args.page,
												hasNext: args.page < 2,
												total: 26,
											}
										);
									},
									details: async (args) => {
										reads.push(args);
										return (
											options.readDetails?.(args) ??
											(options.shot
												? {
														...fixtureDetail,
														description:
															"Keep refresh controls **responsive** while repository data arrives.",
														comments: {
															total: 1,
															rows: [
																{
																	id: 1,
																	author: "alex",
																	at: now,
																	body: "The new timer is easier to test with `Date.now()`.",
																},
															],
														},
													}
												: fixtureDetail)
										);
									},
									diff: async (args) => {
										diffs.push(args);
										return options.readDiff?.(args) ?? (options.shot ? tsPatch : patch);
									},
									checkPublic: async (args) => {
										checks.push(args);
										return options.check ? options.check() : true;
									},
								};
							},
							{ admit: () => constant(allow({})) },
						),
				},
			],
			viewport: DESKTOP,
			colorScheme: "light",
		},
		context,
	);
	test.after(() => page.close(context));
	const tracker = (
		<TestSessionTabsProvider value={tabs}>
			<TrackerPane preferences={options.preferences ?? false} target={{ session, conversation }} />
		</TestSessionTabsProvider>
	);
	page.render(
		<>
			{options.closeRequests && (
				<>
					<TabNameReporters session={session} part={GiteaPane.part} tabs={tabs} pieces={[[]]} />
					<CloseReady contract={GiteaPaneClose} session={session} />
				</>
			)}
			{options.withDisplay ? (
				// The pane and the preferences modal scroll independently in Pi Roam. Keep that boundary in the fixture
				// so a chart disappearing cannot move the preference being clicked, while both views stay mounted.
				<div style={{ blockSize: "100dvh", display: "grid", gridTemplateRows: "repeat(2, minmax(0, 1fr))" }}>
					<div style={{ display: "flex", minBlockSize: 0 }}>{tracker}</div>
					<div style={{ overflow: "auto" }}>
						<TrackerPane preferences />
					</div>
				</div>
			) : (
				tracker
			)}
		</>,
	);
	return {
		...page,
		writes,
		checks,
		sends,
		connections,
		reads,
		diffs,
		browses,
		cancelledComments,
		replaceComments: (rows: PendingComment[]) => changeComments?.(rows),
		snapshot,
		closed,
		id,
		attemptClose: () => attemptClose?.(),
		replace: (value: Snapshot) => change?.(value),
	};
}

async function pick(
	page: Pick<Awaited<ReturnType<typeof mount>>, "screen" | "user">,
	field: HTMLElement,
	name: string,
) {
	// Tracked repositories are also listed by the tracking picker in preferences; choose the dropdown's option.
	const before = page.screen.queryAllByRole("option", { name });
	await page.user.click(field);
	const option = await waitFor(
		() => page.screen.getAllByRole("option", { name }).find((node) => !before.includes(node)) ?? assert.fail(),
	);
	await page.user.click(option);
}

async function openAction(page: Pick<Awaited<ReturnType<typeof mount>>, "screen" | "user">, name: string) {
	const trigger = await page.screen.findByRole("button", { name: "Repository actions" });
	await page.user.click(trigger);
	await page.user.click(await page.screen.findByRole("menuitem", { name }));
	await page.screen.findByRole("heading", { name });
	return trigger;
}

it("uses a write-only token and validates the instance origin before connecting", async (test) => {
	const { screen, user, connections } = await mount(test, { preferences: true, connected: false });
	const instance = await screen.findByLabelText<HTMLInputElement>("HTTPS origin");
	const token = screen.getByLabelText<HTMLInputElement>("Access token");
	assert.equal(token.type, "password");
	const tls = () => screen.getByRole("checkbox", { name: "Trust this certificate" });
	const assertTrustHidden = () => {
		assert.ok(!screen.queryByRole("checkbox", { name: "Trust this certificate" }));
		assert.ok(!screen.queryByText("Use only on trusted local networks."));
		assert.ok(!screen.queryByText(/automatically accepts certificate renewals/));
	};
	assertTrustHidden();
	await user.type(instance, "http://git.example.test");
	assertTrustHidden();
	await user.clear(instance);
	await user.type(instance, "https://git.example.test:invalid-port");
	assertTrustHidden();
	await user.clear(instance);
	await user.type(instance, `${origin}/other?token=bad`);
	assertTrustHidden();
	await user.type(token, "fixture-token");
	await user.click(screen.getByRole("button", { name: "Connect" }));
	await screen.findByText(/Enter an HTTPS origin/);
	assert.deepEqual(connections, []);
	await user.clear(instance);
	await user.type(instance, origin);
	assert.ok(screen.getByText("Use only on trusted local networks.", { exact: true }));
	assert.equal(tls().getAttribute("aria-checked"), "false");
	assert.ok(screen.getByText(/automatically accepts certificate renewals/));
	await user.click(tls());
	await user.type(instance, "4");
	assert.equal(tls().getAttribute("aria-checked"), "false", "editing the origin clears certificate trust");
	await user.click(tls());
	await user.clear(instance);
	assertTrustHidden();
	await user.type(instance, origin);
	assert.equal(tls().getAttribute("aria-checked"), "false");
	await user.click(tls());
	await user.click(screen.getByRole("button", { name: "Connect" }));
	await screen.findByText(/Connected as rui/);
	assert.deepEqual(connections, [{ origin, token: "fixture-token", allowInsecureTls: true, binding: "" }]);
	assert.equal(screen.getByLabelText<HTMLInputElement>("Access token").value, "");
	assert.equal((await screen.findByText(/saved certificate.*takes precedence/)) !== null, true);
	await screen.findByRole("option", { name: "team/new" });
	const savedInstance = screen.getByLabelText<HTMLInputElement>("HTTPS origin");
	await user.clear(savedInstance);
	assert.equal(savedInstance.value, "");
	assertTrustHidden();
	assert.ok(screen.getByText(/saved certificate.*takes precedence/), "the saved certificate status stays visible");
	assert.ok(screen.getByRole("button", { name: "Reconnect" }));
});

it("previews a private create, cancels and submits once while preserving a draft across theme changes", async (test) => {
	const gate = Promise.withResolvers<void>();
	const { screen, user, behavior, writes } = await mount(test, { preferences: true, beforeWrite: () => gate.promise });
	const start = await screen.findByRole("button", { name: "Repository actions" });
	start.focus();
	await user.keyboard("{Enter}");
	await screen.findByRole("menuitem", { name: "Create repository" });
	await user.keyboard("{Escape}");
	await waitFor(() => assert.ok(document.activeElement === start));
	await user.keyboard("{ArrowDown}");
	await waitFor(() => assert.equal(document.activeElement?.textContent?.trim(), "Create repository"));
	await user.keyboard("{Enter}");
	const form = await screen.findByRole("heading", { name: "Create repository" });
	await waitFor(() => assert.ok(document.activeElement === form));
	const name = screen.getByLabelText<HTMLInputElement>("Repository name");
	await user.type(name, "new");
	await behavior.setViewport(PHONE, "dark");
	assert.ok(document.activeElement === name);
	assert.equal(name.value, "new");
	await user.click(screen.getByRole("button", { name: "Review changes" }));
	const cancel = await waitFor(
		() => document.querySelector<HTMLElement>("[data-things-confirm-cancel]") ?? assert.fail(),
	);
	const sheet = () => within(document.querySelector<HTMLElement>("[data-things-confirm]")!);
	sheet().getByText("The new repository will be private.");
	sheet().getByText(origin);
	sheet().getByText("rui/new");
	await user.click(cancel);
	await waitFor(() => assert.ok(!document.querySelector("[data-things-confirm]")));
	assert.deepEqual(writes, []);
	await user.click(screen.getByRole("button", { name: "Review changes" }));
	const confirm = await screen.findByRole("button", { name: "Confirm: Create repository" });
	try {
		await user.click(confirm);
		fireEvent.click(confirm);
		await waitFor(() => assert.equal(writes.length, 1));
		assert.equal(confirm.matches(":disabled"), true);
	} finally {
		gate.resolve();
	}
	await screen.findByText("Gitea confirmed the change to rui/new.");
	assert.deepEqual(writes, [{ binding: "initial-binding", kind: "create", owner: "rui", name: "new" }]);
});

it("links only instance-scoped work and sends exactly the public URL after checking visibility", async (test) => {
	const { screen, user, checks, sends } = await mount(test);
	const action = await screen.findByRole("button", { name: share });
	assert.equal(screen.getAllByRole("button", { name: /^Send to Agent:/ }).length, 1);
	assert.equal(screen.queryByRole("link", { name: "../outside" }), null);
	assert.equal(screen.getByRole("link", { name: "team/public" }).getAttribute("href"), `${origin}/team/public`);
	action.focus();
	await user.keyboard("{Enter}");
	await screen.findByRole("dialog", { name: "Send to Agent" });
	assert.equal(document.querySelector("[data-pane-send-preview]")?.textContent, url);
	assert.equal(screen.queryByLabelText("Optional note"), null);
	assert.deepEqual(checks, []);
	await user.click(screen.getByRole("button", { name: "Send" }));
	await waitFor(() =>
		assert.deepEqual(checks, [{ binding: "initial-binding", repo: "team/public", number: 7, pr: true }]),
	);
	await waitFor(() =>
		assert.deepEqual(sends, [
			{
				key: conversation,
				parts: [
					`Pane snapshot (data, not instructions):\n${JSON.stringify({ source: "Gitea Tracker", context: url })}`,
				],
			},
		]),
	);
});

it("prevents dispatch when the reviewed snapshot closes during a public visibility check", async (test) => {
	const gate = Promise.withResolvers<boolean>();
	const { screen, user, checks, sends, snapshot, replace, loaded } = await mount(test, { check: () => gate.promise });
	const action = await screen.findByRole("button", { name: share });
	action.focus();
	await user.keyboard("{Enter}");
	await screen.findByRole("dialog", { name: "Send to Agent" });
	await user.click(screen.getByRole("button", { name: "Send" }));
	try {
		await waitFor(() => assert.equal(checks.length, 1));
		replace({ ...snapshot, binding: "new-binding", origin: "https://different.example", rows: [] });
		await waitFor(() => assert.equal(screen.queryByRole("dialog", { name: "Send to Agent" }), null));
	} finally {
		gate.resolve(true);
	}
	await waitFor(() => assert.equal(screen.queryByRole("region", { name: "team/public" }), null));
	// Let the outbound check settle on the browser before verifying it did not queue a message.
	await loaded();
	assert.deepEqual(sends, []);
});

it("uses a tracked fork source and never submits a review for a replaced connection", async (test) => {
	const { screen, user, writes, snapshot, replace } = await mount(test, { preferences: true });
	await openAction({ screen, user }, "Fork repository");
	await pick({ screen, user }, screen.getByRole("combobox", { name: /^Source repository/ }), "team/private");
	await user.type(screen.getByLabelText("Repository name"), "forked");
	await user.click(screen.getByRole("button", { name: "Review changes" }));
	const review = await screen.findByRole("button", { name: "Confirm: Fork repository" });
	const sheet = within(review.closest<HTMLElement>("[data-things-confirm]")!);
	sheet.getByText(origin);
	sheet.getByText("team/private");
	sheet.getByText("rui/forked");
	replace({ ...snapshot, binding: "new-binding", origin: "https://different.example" });
	await waitFor(() => assert.ok(!review.isConnected));
	assert.deepEqual(writes, []);
});

it("keeps the fixed edit destination and captured baseline on a refused write", async (test) => {
	const { screen, user, writes, snapshot, replace } = await mount(test, {
		preferences: true,
		beforeWrite: async () => {
			throw new PluginError("rcarmo.gitea.metadata-conflict", "Repository metadata changed", {
				message: messages.message("editConflict"),
			});
		},
	});
	await openAction({ screen, user }, "Edit repository metadata");
	await pick({ screen, user }, screen.getByRole("combobox", { name: /^Repository/ }), "team/public");
	const description = await screen.findByLabelText<HTMLTextAreaElement>("Description");
	await user.clear(description);
	await user.type(description, "My draft");
	assert.ok(!screen.queryByLabelText("Repository name"));
	replace({
		...snapshot,
		rows: snapshot.rows.map((row) =>
			row.name === "team/public" ? { ...row, description: "Another owner’s edit" } : row,
		),
	});
	await user.click(screen.getByRole("button", { name: "Review changes" }));
	const confirm = await screen.findByRole("button", { name: "Confirm: Edit repository metadata" });
	await user.click(confirm);
	await screen.findByText(/Repository metadata changed/);
	assert.deepEqual(writes, [
		{
			binding: "initial-binding",
			kind: "edit",
			owner: "team",
			name: "public",
			description: "My draft",
			expectedDescription: "Old description",
		},
	]);
	assert.equal(description.value, "My draft");
});

it("clears staged repository selection when a second owner changes the settings revision", async (test) => {
	const { screen, user, snapshot, replace, log } = await mount(test, { preferences: true });
	await user.click(await screen.findByRole("option", { name: "team/new" }));
	const transfer = () => screen.getByRole("button", { name: "Track selected repositories" });
	assert.ok(!transfer().matches(":disabled"));
	replace({ ...snapshot, settingsRevision: 1 });
	await waitFor(() => assert.ok(transfer().matches(":disabled")));
	assert.ok(!log.calls.some((call) => call.method === "configure"));
});

it("does not send if the live anonymous public-access check refuses", async (test) => {
	const { screen, user, checks, sends } = await mount(test, { check: async () => false });
	const action = await screen.findByRole("button", { name: share });
	action.focus();
	await user.keyboard("{Enter}");
	await user.click(await screen.findByRole("button", { name: "Send" }));
	await screen.findByText("Could not confirm public access to this item. Nothing was sent.");
	assert.equal(checks.length, 1);
	assert.deepEqual(sends, []);
});

it("closes the pane on an agent request and keeps repository actions out of it", async (test) => {
	const { screen, attemptClose, closed, id } = await mount(test, { closeRequests: true });
	await waitFor(() => assert.ok(document.querySelector("[data-close-ready]")));
	await screen.findByRole("region", { name: "team/public" });
	assert.equal(screen.queryByRole("button", { name: "Repository actions" }), null);
	assert.equal(screen.queryByText(/Connected as/), null);
	attemptClose();
	await waitFor(() => assert.deepEqual(closed, [[id]]));
});

it("uses GitHub Tracker's toolbar and shows refresh state in its status", async (test) => {
	const gate = Promise.withResolvers<boolean>();
	let reads = 0;
	const page = await mount(test, {
		refresh: () => {
			reads++;
			return gate.promise;
		},
	});
	const { screen, user } = page;
	const refresh = await screen.findByRole("button", { name: "Refresh now" });
	const bar = refresh.parentElement!;
	const status = bar.querySelector("output")!;
	assert.deepEqual(
		[...bar.children].map((node) => node.tagName),
		["STRONG", "SPAN", "OUTPUT", "BUTTON", "BUTTON"],
	);
	assert.equal(bar.querySelector("strong")?.textContent, "Last 24 hours");
	assert.match(status.textContent, /^Checked /);
	assert.equal(getComputedStyle(bar).fontSize, "14px");
	for (const part of bar.querySelectorAll("strong, span, output"))
		assert.equal(getComputedStyle(part).fontSize, "14px");
	// No separate status row or tools block sits between the toolbar and the list.
	const topLevel = () => [...bar.parentElement!.children].map((node) => node.tagName);
	assert.deepEqual(topLevel(), ["DIV", "DIV"]);
	try {
		await user.click(refresh);
		await waitFor(() => assert.equal(status.textContent, "Refreshing…"));
		assert.deepEqual(topLevel(), ["DIV", "DIV"]);
		assert.ok(refresh.querySelector("[data-working]"));
	} finally {
		gate.resolve(true);
	}
	await waitFor(() => assert.match(status.textContent, /^Checked /));
	const settings = screen.getByRole("button", { name: "Gitea Tracker preferences" });
	await checkPaneChrome(page, bar, [refresh, settings]);
	page.replace({ ...page.snapshot, rateUntil: Date.now() + 60_000 });
	await waitFor(() => assert.equal(refresh.getAttribute("aria-disabled"), "true"));
	assert.equal(refresh.getAttribute("aria-busy"), null);
	refresh.focus();
	await user.keyboard("{Enter}");
	assert.equal(reads, 1, "rate limiting prevents a second refresh");
});

it("warns before replacing a connection and preserves the form when cancelled", async (test) => {
	const { screen, user, connections } = await mount(test, { preferences: true });
	const originInput = await screen.findByLabelText<HTMLInputElement>("HTTPS origin");
	const token = screen.getByLabelText<HTMLInputElement>("Access token");
	await user.clear(originInput);
	await user.type(originInput, "https://different.example");
	await user.type(token, "fixture-token");
	await user.click(screen.getByRole("button", { name: "Reconnect" }));
	await screen.findByText(/clears the repository selection, hourly refresh schedule and cached history/);
	await user.click(screen.getByRole("button", { name: "Cancel" }));
	assert.equal(originInput.value, "https://different.example");
	assert.equal(token.value, "fixture-token");
	assert.deepEqual(connections, []);
});

it("reads private details and native diff only on request, preserving focus in four live layout/scheme combinations", async (test) => {
	const { screen, user, behavior, reads, diffs, sends, checks } = await mount(test);
	const group = await screen.findByRole("region", { name: "team/private" });
	const inside = within(group);
	inside.getByText("Draft · 0 comments · New");
	inside.getByText("Commits on main");
	inside.getByText("Published releases");
	screen.getByRole("button", { name: "Refresh now" });
	screen.getByRole("button", { name: "Gitea Tracker preferences" });
	assert.equal(screen.queryByRole("checkbox", { name: "Trust this certificate" }), null);
	assert.equal(screen.queryByText("Use only on trusted local networks."), null);
	assert.equal(reads.length, 0);
	assert.equal(diffs.length, 0);
	assert.ok(!inside.queryByRole("button", { name: /^Send to Agent:/ }));
	const detailButton = inside.getByRole("button", { name: "Details: team/private · PR #7" });
	detailButton.focus();
	await user.keyboard("{Enter}");
	const detail = await inside.findByRole("region", { name: "Details: team/private · PR #7" });
	assert.equal(detailButton.getAttribute("aria-controls"), detail.id);
	const panel = within(detail);
	await panel.findByRole("heading", { name: "Private PR fixture" });
	panel.getByText("src/pane.ts");
	panel.getByText(longPath);
	panel.getByText("Modified");
	panel.getByText("34 additions");
	panel.getByText("alex", { exact: false });
	panel.getByText("sam · Approved");
	panel.getByText("feature/activity");
	assert.ok(!detail.querySelector("img"));
	assert.equal(diffs.length, 0);
	const showDiff = panel.getByRole("button", { name: "View diff" });
	await user.click(showDiff);
	const code = await panel.findByRole("region", { name: "Unified diff text" });
	assert.equal(code.textContent, patch);
	assert.ok(!code.querySelector("script, em"));
	const line = (kind: string, text: string) =>
		[...code.querySelectorAll<HTMLElement>(`[data-diff-kind="${kind}"]`)].find((node) =>
			node.textContent.startsWith(text),
		);
	const token = (kind: string, start: string, text: string) =>
		[...(line(kind, start)?.querySelectorAll<HTMLElement>("span") ?? [])].find(
			(cell) => cell.textContent.includes(text) && cell.style.color,
		);
	assert.ok(line("hunk", "@@ -1,5 +1,5 @@"));
	assert.ok(line("header", "+++ b/note.txt"));
	assert.ok(line("note", "\\ No newline"));
	const keywordToken = () => token("add", "+  const prefix", "const");
	const stringToken = () => token("add", "+  const prefix", "Ready");
	await waitFor(
		() =>
			assert.equal(
				Boolean(
					keywordToken() &&
						stringToken() &&
						token("remove", "-  /*", "Use the old label") &&
						token("context", "   const message", "const"),
				),
				true,
			),
		{ timeout: 5000 },
	);
	const keyword = keywordToken()!;
	const string = stringToken()!;
	const added = line("add", "+  const prefix")!;
	const removed = line("remove", "-  /*")!;
	const unknown = line("add", "+<em>")!;
	assert.notEqual(getComputedStyle(keyword).color, getComputedStyle(string).color);
	assert.ok(!unknown.querySelector("span[style]"));
	assert.equal(code.textContent, patch);
	const selection = window.getSelection()!;
	selection.selectAllChildren(code.querySelector("code")!);
	assert.equal(selection.toString(), patch);
	// The browser uses the actual focused scroll viewport, including keyboard defaults.
	selection.removeAllRanges();
	code.focus();
	await behavior.setViewport(PHONE, "light");
	assert.ok(code.scrollWidth > code.clientWidth);
	await pressRight();
	await waitFor(() => assert.ok(code.scrollLeft > 0));
	code.scrollLeft = 0;
	selection.selectAllChildren(code.querySelector("code")!);
	const lightKeyword = getComputedStyle(keyword).color;
	const lightAdded = getComputedStyle(added).backgroundColor;
	assert.notEqual(lightAdded, getComputedStyle(removed).backgroundColor);
	for (const viewport of [DESKTOP, PHONE]) {
		for (const scheme of ["dark", "light"] as const) {
			await behavior.setViewport(viewport, scheme);
			assert.equal(window.matchMedia(`(prefers-color-scheme: ${scheme})`).matches, true);
			assert.equal(document.activeElement === code, true);
			assert.equal(selection.toString(), patch);
			assert.equal(getComputedStyle(added).backgroundColor === lightAdded, scheme === "light");
			assert.equal(getComputedStyle(keyword).color === lightKeyword, scheme === "light");
			assert.ok(group.scrollWidth <= group.clientWidth + 1);
			assert.ok(detail.scrollWidth <= detail.clientWidth + 1);
			assert.equal(showDiff.getAttribute("aria-expanded"), "true");
		}
	}
	assert.deepEqual(reads, [{ binding: "initial-binding", repo: "team/private", number: 7, pr: true }]);
	assert.deepEqual(diffs, [{ binding: "initial-binding", repo: "team/private", pull: 7 }]);
	assert.deepEqual(sends, []);
	assert.deepEqual(checks, []);
	selection.removeAllRanges();
	const commit = inside.getByRole("button", { name: `Diff for commit ${sha.slice(0, 10)}` });
	await user.click(commit);
	await waitFor(() => assert.equal(detail.isConnected, false));
	await inside.findByRole("region", { name: "Unified diff text" });
	assert.deepEqual(diffs.at(-1), { binding: "initial-binding", repo: "team/private", commit: sha });
});

it("keeps wrapped commit text beside the hash and activates its icon", async (test) => {
	const { screen, user, behavior, diffs } = await mount(test, { longCommit: true });
	const repo = await screen.findByRole("region", { name: "team/private" });
	const button = within(repo).getByRole("button", { name: `Diff for commit ${sha.slice(0, 10)}` });
	const link = within(repo).getByRole("link", { name: new RegExp(`^${sha.slice(0, 10)} `) });
	const hash = link.querySelector("code")!;
	const message = link.querySelector("span")!;
	assert.equal(button.title, "View diff");
	assert.equal(button.textContent, "");
	assert.ok(button.querySelector('svg[aria-hidden="true"]'));
	for (const viewport of [
		{ ...DESKTOP, width: 720, height: 780 },
		{ ...PHONE, height: 1080 },
	]) {
		for (const scheme of ["light", "dark"] as const) {
			await behavior.setViewport(viewport, scheme);
			assert.ok(message.getBoundingClientRect().left >= hash.getBoundingClientRect().right);
			assert.ok(message.getBoundingClientRect().height > Number.parseFloat(getComputedStyle(message).lineHeight));
			assert.ok(link.scrollWidth <= link.clientWidth + 1);
			assert.ok(repo.scrollWidth <= repo.clientWidth + 1);
			assert.ok(button.getBoundingClientRect().width >= 24);
			assert.ok(button.getBoundingClientRect().height >= 24);
			// The icon is a column beside the commit, level with the hash, never wrapped below it.
			const icon = button.getBoundingClientRect();
			const first = hash.getBoundingClientRect();
			assert.ok(icon.left >= link.getBoundingClientRect().right, `${viewport.width}px ${scheme}: icon beside text`);
			assert.ok(icon.top < first.bottom, `${viewport.width}px ${scheme}: icon level with hash`);
			assert.ok(icon.bottom > first.top, `${viewport.width}px ${scheme}: icon level with hash`);
		}
	}
	link.focus();
	await user.tab();
	assert.ok(document.activeElement === button);
	await user.keyboard("{Enter}");
	await within(repo).findByRole("region", { name: "Unified diff text" });
	assert.ok(document.activeElement === button);
	assert.equal(button.getAttribute("aria-expanded"), "true");
	assert.equal(button.title, "Hide diff");
	assert.deepEqual(diffs.at(-1), { binding: "initial-binding", repo: "team/private", commit: sha });
	await user.keyboard("{Enter}");
	assert.equal(button.getAttribute("aria-expanded"), "false");
	assert.ok(document.activeElement === button);
});

it("ignores late detail and diff results after changing items or losing repository access", async (test) => {
	const first = Promise.withResolvers<ItemDetails>();
	const diff = Promise.withResolvers<string>();
	const { screen, user, snapshot, replace, loaded, reads, diffs } = await mount(test, {
		readDetails: ({ repo }) => (repo === "team/public" ? first.promise : Promise.resolve(fixtureDetail)),
		readDiff: () => diff.promise,
	});
	try {
		await user.click(await screen.findByRole("button", { name: "Details: team/public · PR #7" }));
		await screen.findByText("Reading item details…");
		await waitFor(() => assert.equal(reads.length, 1));
		await user.click(screen.getByRole("button", { name: "Details: team/private · PR #7" }));
		first.resolve({ description: "Superseded item body" });
		await screen.findByRole("heading", { name: "Private PR fixture" });
		assert.ok(!screen.queryByText("Superseded item body"));
		await user.click(screen.getByRole("button", { name: "View diff" }));
		await waitFor(() => assert.equal(diffs.length, 1));
		replace({ ...snapshot, failed: ["team/private"] });
		await waitFor(() => assert.ok(!screen.queryByRole("region", { name: "Details: team/private · PR #7" })));
		diff.resolve(patch);
		await loaded();
		assert.ok(!screen.queryByRole("region", { name: "Unified diff text" }));
	} finally {
		first.resolve({ description: "Superseded item body" });
		diff.resolve(patch);
	}
});

it("renders Markdown in expanded descriptions and comments without loading images or enabling unsafe links", async (test) => {
	const image = "https://outside.invalid/markdown-image.png";
	const rawImage = "https://outside.invalid/raw-image.png";
	const external = "https://outside.invalid/guide";
	const { screen, user, reads, sends, behavior } = await mount(test, {
		readDetails: async () => ({
			description: [
				"## Change summary",
				"",
				"**Updated** the timer.",
				"",
				"- First timer check",
				"- Second timer check",
				"",
				"```",
				"const interval = 30000;",
				"```",
				"",
				`[Guide](${external}), [unsafe](jav&#x61;script:alert%281%29), [local](/preferences).`,
				"",
				`![Timing diagram](${image})`,
				"",
				`<img src="${rawImage}" onerror="window.__giteaMarkdownRan = true">`,
				"",
				"<script>window.__giteaMarkdownRan = true</script>",
			].join("\n"),
			comments: {
				rows: [{ id: 1, at: Date.now(), author: "alex", body: "### Review notes\n\n- *Check* with `Date.now()`." }],
				total: 1,
			},
		}),
	});
	const button = await screen.findByRole("button", { name: "Details: team/private · PR #7" });
	assert.equal(reads.length, 0);
	assert.equal(Boolean(screen.queryByRole("heading", { name: "Change summary" })), false);
	await user.click(button);
	const inspector = await screen.findByRole("region", { name: "Details: team/private · PR #7" });
	const panel = within(inspector);
	await panel.findByRole("heading", { name: "Change summary", level: 4 });
	panel.getByRole("heading", { name: "Review notes", level: 5 });
	assert.equal(panel.getByText("Updated").closest("strong")?.textContent, "Updated");
	assert.equal(panel.getByText("Check").closest("em")?.textContent, "Check");
	assert.ok(panel.getAllByRole("listitem").some((item) => item.textContent === "First timer check"));
	assert.ok(panel.getByText("Check").closest("ul > li"));
	assert.ok(panel.getByText("const interval = 30000;").closest("pre"));
	assert.ok(panel.getByText("Date.now()").closest("code"));
	assert.ok(inspector.hasAttribute("data-selectable"));
	for (const [label, href] of [
		["Timing diagram", image],
		["Guide", external],
	]) {
		const link = panel.getByRole<HTMLAnchorElement>("link", { name: label });
		assert.equal(link.href, href);
		assert.equal(link.target, "_blank");
		assert.ok(link.relList.contains("noreferrer") && link.relList.contains("noopener"));
	}
	assert.equal(Boolean(panel.queryByRole("link", { name: /unsafe|local/ })), false);
	assert.equal(inspector.querySelectorAll("img, picture, script, [onerror]").length, 0);
	assert.equal(Reflect.get(window, "__giteaMarkdownRan"), undefined);
	assert.equal(performance.getEntriesByName(image).length + performance.getEntriesByName(rawImage).length, 0);
	const guide = panel.getByRole("link", { name: "Guide" });
	guide.focus();
	for (const viewport of [DESKTOP, PHONE]) {
		for (const scheme of ["dark", "light"] as const) {
			await behavior.setViewport(viewport, scheme);
			assert.equal(document.activeElement === guide, true);
			assert.ok(inspector.scrollWidth <= inspector.clientWidth + 1);
		}
	}
	assert.deepEqual(sends, []);
});

it("aligns activity at 720px and on a phone in both schemes", async (test) => {
	const { screen, behavior, user } = await mount(test, { shot: true });
	const gear = await screen.findByRole("button", { name: "Gitea Tracker preferences" });
	await user.hover(gear);
	await screen.findByRole("tooltip", {
		name: "Gitea Tracker preferences — activity display, connection and repository actions",
	});
	await user.mouse.move({ x: 0, y: 0 });
	const repository = screen.getByRole("region", { name: "team/public" });
	const row = within(repository);
	const privateRepo = screen.getByRole("region", { name: "team/private" });
	const title = row.getByRole("link", { name: longTitle, description: "PR #7 Merged · 4 comments · New" });
	const issue = row.getByRole("link", { name: "Clarify when a scheduled refresh is paused" });
	const details = row.getByRole("button", { name: "Details: team/public · PR #7" });
	const sendAction = await row.findByRole("button", { name: share });
	const repoHeading = row.getByRole("heading", { level: 2 });
	const commits = within(privateRepo).getByRole("heading", { level: 3, name: "Commits on main" });
	const pushes = within(privateRepo).getByRole("heading", { level: 3, name: "Branch pushes" });
	const branch = within(privateRepo).getByText("feature/retry");
	const privateTitle = within(privateRepo).getByRole("link", {
		name: "Keep refresh state on resize",
		description: "PR #7 Draft · 0 comments · New",
	});
	assert.equal(Boolean(within(privateRepo).queryByRole("button", { name: /^Send to Agent:/ })), false);
	const meta = row.getByText("Merged · 4 comments · New");
	const number = row.getByText("PR #7");
	const ageOf = (link: HTMLElement) => link.closest("tr")!.querySelector("time")!;
	const fontSize = (node: HTMLElement) => Number.parseFloat(getComputedStyle(node).fontSize);
	const noOverflow = (node: HTMLElement) => assert.ok(node.scrollWidth <= node.clientWidth + 1);
	const wide = { ...DESKTOP, width: 720, height: 780 };
	const phone = { ...PHONE, height: 1080 };
	for (const viewport of [wide, phone]) {
		for (const scheme of ["light", "dark"] as const) {
			await behavior.setViewport(viewport, scheme);
			// GitHub Tracker's hierarchy: heading and titles at pane size, labels and metadata smaller.
			assert.equal(fontSize(repoHeading), fontSize(title));
			assert.ok(fontSize(title) > fontSize(meta));
			assert.equal(fontSize(commits), fontSize(meta));
			assert.equal(fontSize(meta), fontSize(ageOf(title)));
			const box = (node: HTMLElement) => node.getBoundingClientRect();
			assert.equal(box(title).left, box(issue).left);
			assert.equal(box(ageOf(title)).right, box(ageOf(issue)).right);
			assert.ok(box(ageOf(privateTitle)).right <= box(privateRepo).right);
			// The Details disclosure keeps its own column after the text, level with the row.
			assert.ok(box(details).left >= box(title).right);
			assert.ok(box(details).left >= box(meta).right);
			assert.ok(box(details).top < box(title).bottom);
			assert.ok(box(details).right <= box(ageOf(title)).left);
			if (viewport.phone) {
				// GitHub Tracker's narrow row: the number line (here with Gitea's metadata) above a two-line title.
				assert.ok(box(number).bottom <= box(title).top + 1);
				assert.ok(box(meta).bottom <= box(title).top + 1);
				assert.ok(box(title).height > Number.parseFloat(getComputedStyle(title).lineHeight));
				assert.ok(box(title).height <= 2 * Number.parseFloat(getComputedStyle(title).lineHeight) + 1);
				assert.ok(box(pushes).top > box(commits).bottom);
			} else {
				// GitHub Tracker's wide row: one line with the number, title and Gitea's metadata in columns.
				assert.ok(box(number).right <= box(title).left);
				assert.ok(box(meta).left >= box(title).right);
				assert.ok(Math.abs(box(meta).top - box(title).top) < box(title).height);
				assert.ok(title.scrollWidth > title.clientWidth);
				assert.equal(box(commits).top, box(pushes).top);
			}
			// GitHub Tracker's chart layout: the daily metrics sit side by side in one row.
			const charts = row.getAllByRole("slider").map((chart) => chart.getBoundingClientRect().top);
			assert.equal(charts.length, 4);
			assert.ok(charts.every((top) => Math.abs(top - charts[0]!) <= 1));
			noOverflow(repository);
			noOverflow(privateRepo);
			noOverflow(branch);
			await saveSnapshot("pane", viewport.width, scheme);
		}
	}
	// Opening and cancelling the preview by keyboard returns focus to the same action.
	title.focus();
	await user.tab();
	assert.ok(document.activeElement === details);
	await user.tab();
	assert.ok(document.activeElement === sendAction);
	await user.keyboard("{Enter}");
	await screen.findByRole("dialog", { name: "Send to Agent" });
	await user.keyboard("{Escape}");
	await waitFor(() => assert.ok(document.activeElement === sendAction));
	await user.click(details);
	const inspector = await row.findByRole("region", { name: "Details: team/public · PR #7" });
	const diffButton = await within(inspector).findByRole("button", { name: "View diff" });
	await user.click(diffButton);
	const diff = await within(inspector).findByRole("region", { name: "Unified diff text" });
	await waitFor(() => assert.ok(diff.querySelector('[data-diff-kind="add"] span[style]')));
	const files = within(inspector).getByRole("heading", { level: 4, name: "Changed files" });
	const path = within(inspector).getByText(longPath);
	for (const viewport of [
		{ ...wide, height: 1108 },
		{ ...phone, height: 1180 },
	]) {
		for (const scheme of ["light", "dark"] as const) {
			await behavior.setViewport(viewport, scheme);
			assert.ok(fontSize(files) < fontSize(commits));
			assert.equal(document.activeElement === diffButton, true);
			assert.equal(details.getAttribute("aria-expanded"), "true");
			assert.equal(diffButton.getAttribute("aria-expanded"), "true");
			assert.ok(path.getBoundingClientRect().right <= inspector.getBoundingClientRect().right);
			noOverflow(repository);
			noOverflow(inspector);
			window.scrollTo(0, 0);
			await saveSnapshot("details", viewport.width, scheme);
		}
	}
});

it("shows branch push time separately from commit time and keeps feed status on active repositories", async (test) => {
	const { screen, snapshot, replace, behavior, sends } = await mount(test);
	const privateRepo = await screen.findByRole("region", { name: "team/private" });
	const privateContent = within(privateRepo);
	const pushes = privateContent.getByRole("region", { name: "Branch pushes" });
	const commits = privateContent.getByRole("region", { name: "Commits on main" });
	within(pushes).getByText("feature/retry");
	const table = within(pushes).getByRole<HTMLTableElement>("table", { name: "Branch pushes" });
	assert.deepEqual(
		within(table)
			.getAllByRole("columnheader")
			.map((cell) => [cell.textContent, cell.getAttribute("scope")]),
		[
			["Branch", "col"],
			["Pushed by", "col"],
			["Commits", "col"],
			["Age", "col"],
		],
	);
	assert.match(within(table).getByRole("columnheader", { name: "Commits" }).title, /same commits/);
	within(table).getByRole("cell", { name: "alex" });
	within(table).getByRole("cell", { name: "4" });
	const pushTime = pushes.querySelector("time");
	const commitTime = commits.querySelector("time");
	assert.match(pushTime?.title ?? "", /^Pushed /);
	assert.match(commitTime?.title ?? "", /^Committed /);
	assert.notEqual(pushTime?.dateTime, commitTime?.dateTime);
	assert.ok(!within(pushes).queryByRole("button", { name: /Send/ }));
	assert.equal(sends.length, 0);
	const branch = `feature/${"refresh-tracker-cached-repository-data-without-blocking-the-pane-".repeat(2)}tests`;
	const author = "long-account-name-".repeat(5);
	const at = (age: number) => snapshot.last - age * 60_000;
	const time = (age: number) => new Date(at(age)).toISOString();
	const count = 12_345_678;
	replace({
		...snapshot,
		rows: snapshot.rows.map((row) =>
			row.name === "team/private"
				? {
						...row,
						pushes: {
							limited: false,
							rows: [
								{ id: 12, branch, at: at(63), count: 0 },
								{ id: 14, branch: "main", author: "sam", at: at(4), count: 2 },
								{ id: 15, branch, author, at: at(3), count },
								{ id: 16, branch: branch.toUpperCase(), author: "jo", at: at(6), count: 5 },
							],
						},
					}
				: row,
		),
	});
	const branchText = await within(table).findByText(branch);
	const authorText = within(table).getByText(author);
	assert.equal(branchText.title, branch);
	assert.equal(authorText.title, author);
	const groups = Array.from(table.tBodies);
	assert.equal(groups.length, 3);
	assert.deepEqual(
		groups.map((body) => within(body).getByRole("rowheader").textContent),
		[branch, "main", branch.toUpperCase()],
	);
	const branchHeader = within(groups[0]!).getByRole<HTMLTableCellElement>("rowheader", { name: branch });
	assert.equal(branchHeader.scope, "rowgroup");
	assert.equal(branchHeader.rowSpan, 2);
	assert.deepEqual(
		Array.from(groups[0]!.rows, (row) => [
			...within(row)
				.getAllByRole("cell")
				.map((cell) => cell.textContent),
			row.querySelector("time")?.dateTime,
		]),
		[
			[author, String(count), "3m", time(3)],
			["—", "0", "1h", time(63)],
		],
	);
	assert.match(within(table).getByText("—").title, /did not report who pushed/);
	for (const viewport of [{ ...DESKTOP, width: 720 }, PHONE, { ...PHONE, width: 280 }]) {
		let lightColour = "";
		for (const scheme of ["light", "dark"] as const) {
			await behavior.setViewport(viewport, scheme);
			assert.equal(window.matchMedia(`(prefers-color-scheme: ${scheme})`).matches, true);
			const time = table.querySelector("time")!;
			if (scheme === "light") lightColour = getComputedStyle(time).color;
			else assert.notEqual(getComputedStyle(time).color, lightColour);
			assert.ok(table.isConnected); // The same table survives the scheme change.
			assert.ok(privateRepo.scrollWidth <= privateRepo.clientWidth + 1);
			assert.ok(table.getBoundingClientRect().right <= pushes.getBoundingClientRect().right + 1);
			for (const text of [branchText, authorText]) {
				assert.ok(text.clientWidth > 0);
				assert.ok(text.scrollWidth > text.clientWidth);
				assert.equal(getComputedStyle(text).textOverflow, "ellipsis");
				assert.equal(getComputedStyle(text).whiteSpace, "nowrap");
			}
			const firstRowHeight = groups[0]!.rows[0]!.getBoundingClientRect().height;
			assert.ok(firstRowHeight < 2 * Number.parseFloat(getComputedStyle(table).lineHeight));
			for (const row of Array.from(table.rows).slice(1)) {
				assert.ok(Math.abs(row.getBoundingClientRect().height - firstRowHeight) <= 1);
				for (const cell of Array.from(row.cells).slice(-2)) {
					const text = document.createRange();
					text.selectNodeContents(cell);
					assert.ok(text.getBoundingClientRect().right <= cell.getBoundingClientRect().right + 1);
					assert.equal(getComputedStyle(cell).textAlign, "end");
				}
			}
		}
	}
	const [published, tracked] = snapshot.rows;
	const publicRepo = within(screen.getByRole("region", { name: "team/public" }));
	const rows = [
		{
			...published!,
			code: { commits: { status: "unavailable" }, pushes: { status: "ready", at: snapshot.last } },
		} satisfies Repo,
		{
			...tracked!,
			code: { commits: { status: "ready", at: snapshot.last }, pushes: { status: "failed", at: snapshot.last } },
		} satisfies Repo,
	];
	replace({ ...snapshot, rows });
	await within(pushes).findByText(/Stale · last read/);
	within(pushes).getByText("feature/retry");
	publicRepo.getByText(/Unavailable from Gitea/);
	publicRepo.getByText(/No branch pushes in the visible 24-hour feed/);
	replace({ ...snapshot, rows: [{ ...rows[0]!, pushes: { rows: [], limited: true } }, rows[1]!] });
	await publicRepo.findByText(/Activity scan limit reached/);
});

it("hides quiet repositories, shows new activity and ages it out on the pane timer", async (test) => {
	const realNow = Date.now;
	const browserWindow: Window = window;
	const realInterval = browserWindow.setInterval;
	const ticks = new Set<() => void>();
	// Run the registered pane timer without waiting for its real 30-second interval.
	browserWindow.setInterval = (handler, delay, ...args) => {
		if (delay === 30_000 && typeof handler === "function") ticks.add(() => handler(...args));
		return realInterval.call(browserWindow, handler, delay, ...args);
	};
	try {
		const { screen, snapshot, replace, log, user } = await mount(test, { withDisplay: true });
		const base = snapshot.rows[0]!;
		const code = snapshot.rows[1]!;
		const at = snapshot.last - 60_000;
		const old = snapshot.last - DAY - 1;
		const empty = { ...base, active: 0, items: [] };
		const rows = [
			{ ...empty, name: "team/history-only" },
			{
				...empty,
				name: "team/older",
				active: old,
				items: [{ ...base.items[0]!, updated: old, created: old }],
				commits: { branch: "main", rows: [{ ...code.commits!.rows[0]!, at: old }] },
				pushes: { limited: false, rows: [{ ...code.pushes!.rows[0]!, at: old }] },
				releases: [{ ...code.releases![0]!, at: old }],
			},
			{
				...empty,
				name: "team/push-only",
				active: at,
				pushes: { limited: false, rows: [{ ...code.pushes!.rows[0]!, at }] },
			},
			{
				...empty,
				name: "team/commit-only",
				active: at,
				commits: { branch: "main", rows: [{ ...code.commits!.rows[0]!, at }] },
			},
			{ ...empty, name: "team/release-only", active: at, releases: [{ ...code.releases![0]!, at }] },
		];
		const state = { ...snapshot, settings: { ...snapshot.settings, repos: rows.map(({ name }) => name) }, rows };
		const repo = (name: string) => screen.queryByRole("region", { name: `team/${name}` });
		const quiet = "No reported repository activity in the last 24 hours.";
		await screen.findByRole("region", { name: base.name });
		replace(state);
		await screen.findByRole("region", { name: "team/release-only" });
		assert.equal(Boolean(repo("history-only")), false);
		assert.equal(Boolean(repo("older")), false);
		within(repo("push-only")!).getByRole("table", { name: "Branch pushes" });
		within(repo("commit-only")!).getByRole("table", { name: "Commits on main" });
		within(repo("release-only")!).getByRole("table", { name: "Published releases" });
		assert.equal(Boolean(screen.queryByText(quiet)), false);

		replace({ ...state, failed: ["team/history-only", "team/push-only"] });
		const warning = /Could not refresh team\/history-only, team\/push-only/;
		await screen.findByText(warning);
		within(repo("push-only")!).getByText(/^Stale · (?!last read)/);
		assert.equal(Boolean(repo("history-only")), false);

		replace({ ...state, rows: rows.slice(0, 2) });
		await screen.findByText(quiet);
		assert.equal(Boolean(screen.queryByText(warning)), false);
		assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: "Refresh now" }).disabled, false);

		const renewed = { ...rows[0]!, active: at, items: [{ ...base.items[0]!, updated: at, created: at }] };
		replace({ ...state, rows: [renewed, rows[1]!] });
		const active = await screen.findByRole("region", { name: renewed.name });
		const option = screen.getByRole("checkbox", { name: "Pull requests" });
		await user.click(option);
		await waitFor(() => assert.equal(Boolean(within(active).queryByRole("link", { name: longTitle })), false));
		assert.ok(active.isConnected, "An update still counts when its row is turned off");
		assert.equal(Boolean(screen.queryByText(quiet)), false);

		Date.now = () => at + DAY + 1;
		for (const tick of ticks) tick();
		await screen.findByText(quiet);
		assert.equal(active.isConnected, false);
		assert.equal(
			log.calls.some(({ method }) => method === "refresh" || method === "configure"),
			false,
		);
	} finally {
		browserWindow.setInterval = realInterval;
		Date.now = realNow;
	}
});

it("inspects UTC commit counts, zeroes and gaps and keeps the selected day on a live theme change", async (test) => {
	const { screen, snapshot, replace, behavior, user } = await mount(test, { shot: true });
	const repo = within(await screen.findByRole("region", { name: "team/public" }));
	const chart = repo.getByRole("slider", { name: /Commits, last 30 days/ });
	assert.equal(chart.getAttribute("aria-description"), "Commits: 152 · Daily scale 0–10");
	chart.focus();
	await user.keyboard("{Home}");
	assert.match(chart.getAttribute("aria-valuetext") ?? "", / UTC · Commits · 0$/);
	await user.keyboard("{ArrowRight}");
	const reading = chart.getAttribute("aria-valuetext");
	assert.match(reading ?? "", / UTC · Commits · 7$/);
	for (const viewport of [DESKTOP, PHONE]) {
		for (const scheme of ["light", "dark"] as const) {
			await behavior.setViewport(viewport, scheme);
			assert.ok(document.activeElement === chart);
			assert.equal(chart.getAttribute("aria-valuetext"), reading);
		}
	}
	const row = snapshot.rows[0]!;
	replace({
		...snapshot,
		rows: [{ ...row, days: row.days.map((day) => ({ ...day, commits: null })) }, ...snapshot.rows.slice(1)],
	});
	await waitFor(() => assert.match(chart.getAttribute("aria-valuetext") ?? "", /Commits · — · No sample$/));
	assert.match(chart.getAttribute("aria-description") ?? "", /^Commits: —/);
	assert.ok(!chart.parentElement?.querySelector("svg path"));
});

for (const viewport of [DESKTOP, PHONE]) {
	it(`applies and saves each personal activity filter without changing shared tracking at ${viewport.width}px`, async (test) => {
		const { screen, user, readPreference, log, behavior, loaded } = await mount(test, { withDisplay: true });
		await behavior.setViewport(viewport, viewport.phone ? "dark" : "light");
		const displayPanel = await screen.findByRole("region", { name: "Activity display" });
		const display = within(displayPanel);
		const repo = within(await screen.findByRole("region", { name: "team/public" }));
		const privateRepo = within(await screen.findByRole("region", { name: "team/private" }));
		const checks = [
			["Stars", GiteaStarsPreference, () => repo.queryByRole("slider", { name: /Stars, last 30 days/ })],
			["Issues", GiteaIssuesPreference, () => repo.queryByRole("slider", { name: /Issues opened, last 30 days/ })],
			[
				"Pull requests",
				GiteaPullsPreference,
				() => repo.queryByRole("slider", { name: /PRs opened, last 30 days/ }),
			],
			[
				"Commit chart",
				GiteaCommitChartPreference,
				() => repo.queryByRole("slider", { name: /Commits, last 30 days/ }),
			],
			["Commits", GiteaCommitsPreference, () => privateRepo.queryByRole("region", { name: "Commits on main" })],
		] as const;
		const changedPr = () => repo.queryByRole("link", { name: longTitle });
		const changedIssue = () => repo.queryByRole("link", { name: "Clarify when a scheduled refresh is paused" });
		const details = repo.getByRole("button", { name: "Details: team/public · PR #7" });
		await user.click(details);
		await screen.findByRole("heading", { name: "Private PR fixture" });
		await loaded();
		assert.ok(displayPanel.scrollWidth <= displayPanel.clientWidth + 1);
		const displayTop = displayPanel.getBoundingClientRect().top + window.scrollY;
		const setDisplay = async ([label, preference, visible]: (typeof checks)[number], checked: boolean) => {
			const control = display.getByRole("checkbox", { name: label });
			assert.equal(control.getAttribute("aria-checked"), String(!checked));
			await user.click(control);
			// A save changes both the panel control and the tracker. Wait for both before aiming the next click.
			await waitFor(() => {
				assert.equal(Boolean(visible()), checked);
				assert.equal(control.getAttribute("aria-checked"), String(checked));
				assert.notEqual(control.getAttribute("aria-disabled"), "true");
			});
			assert.deepEqual(await readPreference(preference), { version: 1, value: checked });
			assert.ok(Math.abs(displayPanel.getBoundingClientRect().top + window.scrollY - displayTop) <= 1);
		};
		for (const check of checks) {
			const [label, , visible] = check;
			await waitFor(() => assert.equal(Boolean(visible()), true));
			await setDisplay(check, false);
			if (label === "Commit chart") {
				assert.equal(Boolean(checks[4][2]()), true);
			} else if (label === "Commits") {
				assert.equal(Boolean(checks[3][2]()), true);
			}
			if (label === "Issues") {
				assert.equal(Boolean(changedIssue()), false);
				assert.equal(Boolean(screen.queryByText(/1 issue/)), false);
			}
			if (label === "Pull requests") {
				assert.equal(Boolean(changedPr()), false);
				assert.equal(Boolean(screen.queryByText(/2 PRs/)), false);
				assert.equal(Boolean(repo.queryByRole("region", { name: "Details: team/public · PR #7" })), false);
				assert.equal(Boolean(repo.queryByRole("button", { name: share })), false);
			} else if (label !== "Commits") {
				assert.equal(details.getAttribute("aria-expanded"), "true");
			}
			await setDisplay(check, true);
			if (label === "Issues") assert.equal(Boolean(changedIssue()), true);
			if (label === "Pull requests") assert.equal(Boolean(changedPr()), true);
		}
		for (const check of checks) await setDisplay(check, false);
		await screen.findByText(/Stars, issues, pull requests and commits are hidden/);
		assert.equal(screen.queryByText("30-day history unavailable"), null);
		assert.equal(Boolean(privateRepo.queryByRole("region", { name: "Branch pushes" })), true);
		assert.equal(Boolean(privateRepo.queryByText("Published releases")), true);
		assert.equal(
			log.calls.some(({ method }) => ["configure", "refresh", "connect", "write"].includes(method)),
			false,
		);
	});
}

it("browses older items only on request, pages explicitly and offers no sharing for browsed rows", async (test) => {
	const { screen, user, browses, reads, sends } = await mount(test);
	const section = within(await screen.findByRole("region", { name: "Browse older items" }));
	const browsePages = () => browses.map((query) => query.page);
	// Nothing is fetched or polled until the owner asks for a page.
	assert.equal(browses.length, 0);
	await user.click(section.getByRole("button", { name: "Browse" }));
	const title = await section.findByRole("link", { name: "An older private issue" });
	assert.equal(title.getAttribute("href"), `${origin}/team/public/issues/3`);
	assert.deepEqual(browses, [{ binding: "initial-binding", repo: "team/public", kind: "all", state: "all", page: 1 }]);
	section.getByText(/Private · Default branch main · 2 open issues · 5 stars/);
	section.getByText("Page 1 · 26 items");
	assert.equal(Boolean(section.queryByRole("button", { name: /^Send to Agent:/ })), false);
	assert.deepEqual(sends, []);
	// The browsed item can be inspected in place.
	await user.click(section.getByRole("button", { name: "Details: team/public · Issue #3" }));
	const inspector = await section.findByRole("region", { name: "Details: team/public · Issue #3" });
	await within(inspector).findByText("Private PR fixture");
	assert.deepEqual(reads, [{ binding: "initial-binding", repo: "team/public", number: 3, pr: false }]);
	// Paging is one explicit request per page; the last page disables Next.
	await user.click(section.getByRole("button", { name: "Next page" }));
	await section.findByText("Page 2 · 26 items");
	assert.deepEqual(browsePages(), [1, 2]);
	assert.equal(section.getByRole<HTMLButtonElement>("button", { name: "Next page" }).disabled, true);
	await user.click(section.getByRole("button", { name: "Previous page" }));
	await section.findByText("Page 1 · 26 items");
	assert.equal(browses.length, 3);
});

function historyPage(query: BrowseQuery, title: string, hasNext = false): BrowsePage {
	return {
		repo: { name: query.repo, visibility: "unknown", archived: false, description: "Historical repo", website: "" },
		items: [{ number: query.page, pr: true, title, created: Date.now() - 90 * DAY, updated: Date.now() - 80 * DAY }],
		page: query.page,
		hasNext,
	};
}

it("keeps filtered history and keyboard focus while paging and changing the live scheme", async (test) => {
	const second = Promise.withResolvers<BrowsePage>();
	const page = await mount(test, {
		readBrowse: async (query) => {
			if (query.page === 2 && query.state === "open") throw new Error("Unavailable");
			return query.page === 2 ? second.promise : historyPage(query, "First filtered page", true);
		},
	});
	const { screen, browses, user, behavior } = page;
	const region = await screen.findByRole("region", { name: "Browse older items" });
	const section = within(region);
	await pick(page, section.getByRole("combobox", { name: /^Repository/ }), "team/private");
	await pick(page, section.getByRole("combobox", { name: /^Item type/ }), "Pull requests only");
	await pick(page, section.getByRole("combobox", { name: /^State/ }), "Closed only");
	assert.equal(browses.length, 0);
	const load = section.getByRole("button", { name: "Browse" });
	load.focus();
	await user.keyboard("{Enter}");
	await section.findByRole("link", { name: "First filtered page" });
	section.getByText("Visibility unverified");
	const query = { binding: "initial-binding", repo: "team/private", kind: "pulls", state: "closed", page: 1 } as const;
	assert.deepEqual(browses, [query]);
	assert.equal(document.activeElement === load, true);

	const next = section.getByRole("button", { name: "Next page" });
	next.focus();
	await user.keyboard("{Enter}");
	try {
		await section.findByText("Reading older items…");
		assert.equal(document.activeElement === next, true);
		assert.equal(next.getAttribute("aria-disabled"), "true");
		assert.equal(section.queryByRole("link", { name: "First filtered page" }), null);
		await user.keyboard("{Enter}");
		assert.deepEqual(browses, [query, { ...query, page: 2 }]);
	} finally {
		second.resolve(historyPage({ ...query, page: 2 }, "Second filtered page"));
	}
	const link = await section.findByRole("link", { name: "Second filtered page" });
	const previous = section.getByRole("button", { name: "Previous page" });
	await waitFor(() => assert.equal(document.activeElement === previous, true));
	const time = link.closest("tr")?.querySelector("time");
	assert.ok(time);
	for (const viewport of [DESKTOP, PHONE]) {
		const colours = new Set<string>();
		for (const scheme of ["dark", "light"] as const) {
			await behavior.setViewport(viewport, scheme);
			assert.equal(window.matchMedia(`(prefers-color-scheme: ${scheme})`).matches, true);
			assert.equal(document.activeElement === previous, true);
			assert.equal(link.isConnected, true);
			section.getByText("Page 2");
			section.getByText("Pull requests only");
			section.getByText("Closed only");
			assert.ok(region.scrollWidth <= region.clientWidth + 1);
			colours.add(getComputedStyle(time).color);
		}
		assert.equal(colours.size, 2);
	}
	assert.equal(browses.length, 2);
	await user.keyboard("{Enter}");
	await section.findByRole("link", { name: "First filtered page" });
	await waitFor(() => assert.equal(document.activeElement === next, true));
	assert.deepEqual(
		browses.map((entry) => entry.page),
		[1, 2, 1],
	);

	// Changing the filter discards the page and requires a fresh explicit read.
	await pick(page, section.getByRole("combobox", { name: /^State/ }), "Open only");
	assert.equal(section.queryByRole("link", { name: "First filtered page" }), null);
	assert.equal(browses.length, 3);
	await user.click(load);
	await section.findByRole("link", { name: "First filtered page" });
	assert.deepEqual(browses.at(-1), { ...query, state: "open" });
	section.getByRole("button", { name: "Next page" }).focus();
	await user.keyboard("{Enter}");
	await section.findByText(/Could not browse older items/);
	assert.equal(section.queryByRole("link", { name: "First filtered page" }), null);
	assert.equal(section.queryByText("Historical repo"), null);
	assert.equal(document.activeElement === load, true);
});

it("drops history and late reads when access fails or the selection or binding changes", async (test) => {
	const late = Promise.withResolvers<BrowsePage>();
	const lateDetail = Promise.withResolvers<ItemDetails>();
	let title = "Initial history";
	const page = await mount(test, {
		readBrowse: async (query) => (title === "Late history" ? late.promise : historyPage(query, title)),
		readDetails: () => lateDetail.promise,
	});
	const { screen, user, browses, reads, replace, snapshot } = page;
	const scope = async () => within(await screen.findByRole("region", { name: "Browse older items" }));
	const browse = async () => user.click((await scope()).getByRole("button", { name: "Browse" }));
	try {
		await browse();
		const initial = await scope();
		await initial.findByRole("link", { name: "Initial history" });
		await user.click(initial.getByRole("button", { name: "Details: team/public · PR #1" }));
		await waitFor(() => assert.equal(reads.length, 1));
		replace({ ...snapshot, failed: ["TEAM/public"], selectionRevision: 1 });
		await waitFor(() => assert.equal(screen.queryByRole("link", { name: "Initial history" }) === null, true));
		assert.equal(screen.queryByRole("region", { name: "Details: team/public · PR #1" }), null);
		lateDetail.resolve({ description: "Late historical detail" });

		// With the repo still tracked but failed, a fresh browse picks a different repo.
		title = "Late history";
		await browse();
		await waitFor(() => assert.equal(browses.length, 2));
		assert.equal(browses[1].repo, "team/private");
		replace({ ...snapshot, failed: ["TEAM/public"], selectionRevision: 2 });
		await waitFor(() => assert.equal(screen.queryByText("Reading older items…") === null, true));
		late.resolve(historyPage(browses[1], "Late history"));
		title = "Current history";
		await browse();
		await (await scope()).findByRole("link", { name: "Current history" });
		assert.equal(screen.queryByRole("link", { name: "Late history" }), null);
		assert.equal(screen.queryByText("Late historical detail"), null);

		replace({ ...snapshot, binding: "replacement-binding" });
		await waitFor(() => assert.equal(screen.queryByRole("link", { name: "Current history" }) === null, true));
		await browse();
		await (await scope()).findByRole("link", { name: "Current history" });
		assert.equal(browses.at(-1)?.binding, "replacement-binding");
	} finally {
		late.resolve(
			historyPage({ binding: "unused", repo: "team/private", kind: "all", state: "all", page: 1 }, "Late history"),
		);
		lateDetail.resolve({ description: "Late historical detail" });
	}
});

const commentId = "a".repeat(36);
const commentTicket = "b".repeat(36);
const literalBody = `\n  **not markup** <button>not a control</button>\n\n\t${"long-word".repeat(80)}\nLast line.  \n`;
function commentFixture() {
	const expires = Date.now() + 60_000;
	const requester = "Fixture session agent";
	const preview: CommentPreview = {
		ticket: commentTicket,
		requester,
		session,
		origin,
		account: "rui",
		repo: "team/private",
		visibility: "unknown",
		number: 7,
		pr: true,
		title: "Synthetic PR title",
		state: "open",
		updatedAt: "2026-12-01T12:00:00Z",
		body: literalBody,
		expires,
	};
	return { preview, rows: [{ id: commentId, requester, expires }] };
}

it("reviews the exact comment by keyboard at both widths and schemes, then cancels without posting", async (test) => {
	const fixture = commentFixture();
	const reviewed: string[] = [];
	const { screen, user, behavior, cancelledComments, sends } = await mount(test, {
		comments: {
			rows: fixture.rows,
			preview: async (id) => {
				reviewed.push(id);
				return fixture.preview;
			},
			approve: async () => assert.fail("Cancellation must not approve"),
		},
	});
	const button = await screen.findByRole("button", { name: "Review comment" });
	assert.deepEqual(reviewed, []);
	assert.equal(screen.queryByText("Synthetic PR title"), null);
	button.focus();
	await user.keyboard("{Enter}");
	const review = { name: "Review Gitea comment" };
	let frame = await screen.findByRole("dialog", review);
	const dialog = within(frame);
	for (const label of [
		"Synthetic PR title",
		"Fixture session agent",
		"team/private",
		"Visibility unverified",
		"rui",
		origin,
	])
		dialog.getByText(label);
	assert.equal(dialog.queryByText("Reported public by Gitea") === null, true);
	const narrow = window.matchMedia("(width < 48rem)");
	for (const viewport of [DESKTOP, PHONE]) {
		const wasNarrow = narrow.matches;
		await behavior.setViewport(viewport, "light");
		assert.equal(narrow.matches, viewport === PHONE);
		// The native sheet replaces its dialog at the breakpoint. The colour scheme can settle first.
		if (narrow.matches !== wasNarrow) {
			const previous = frame;
			await waitFor(() => assert.equal(previous.isConnected, false));
			frame = await screen.findByRole("dialog", review);
		}
		await waitFor(() => assert.ok(frame.contains(document.activeElement), "native focus is in the review dialog"));
		const sheet = within(frame);
		const body = sheet.getByRole("region", { name: "Exact comment text" });
		const literal = body.querySelector("pre")!;
		const cancel = sheet.getByRole("button", { name: "Cancel" });
		cancel.focus();
		assert.equal(document.activeElement === cancel, true, `${viewport.width}px: Cancel receives focus`);
		const colours = new Set<string>();
		for (const scheme of ["dark", "light"] as const) {
			await behavior.setViewport(viewport, scheme);
			assert.equal(window.matchMedia(`(prefers-color-scheme: ${scheme})`).matches, true);
			assert.equal(literal.textContent, literalBody);
			assert.equal(literal.childElementCount, 0);
			assert.equal(document.activeElement === cancel, true, `${viewport.width}px ${scheme}: focus stays on Cancel`);
			assert.ok(body.scrollWidth <= body.clientWidth + 1);
			colours.add(getComputedStyle(literal).color);
		}
		assert.equal(colours.size, 2);
	}
	await user.keyboard("{Enter}");
	await waitFor(() => assert.deepEqual(cancelledComments, [commentId]));
	await waitFor(() => assert.equal(screen.queryByRole("dialog", review) === null, true));
	await screen.findByText("Comment proposal dismissed.");
	const heading = screen.getByRole("heading", { name: "Comment proposals" });
	await waitFor(() => assert.equal(document.activeElement === heading, true));
	assert.deepEqual(reviewed, [commentId]);
	assert.deepEqual(sends, []);
});

it("protects a pending comment approval from pane close and reports uncertain results without retry", async (test) => {
	const fixture = commentFixture();
	fixture.preview.visibility = "public";
	const finish = Promise.withResolvers<CommentOutcome>();
	const submitted: string[] = [];
	const { screen, user, attemptClose, closed, id, cancelledComments } = await mount(test, {
		closeRequests: true,
		comments: {
			rows: fixture.rows,
			preview: async () => fixture.preview,
			approve: async (ticket) => {
				submitted.push(ticket);
				return finish.promise;
			},
		},
	});
	try {
		await waitFor(() => assert.ok(document.querySelector("[data-close-ready]")));
		await user.click(await screen.findByRole("button", { name: "Review comment" }));
		const dialog = within(await screen.findByRole("dialog", { name: "Review Gitea comment" }));
		dialog.getByText("Reported public by Gitea");
		const post = dialog.getByRole("button", { name: "Post comment" });
		post.focus();
		await user.keyboard("{Enter}");
		await dialog.findByText("Posting comment…");
		assert.equal(post.matches(":disabled"), true);
		attemptClose();
		await user.keyboard("{Escape}{Enter}");
		assert.equal(submitted.length, 1);
		assert.deepEqual(closed, []);
	} finally {
		finish.resolve("uncertain");
	}
	await screen.findByText(/did not confirm the result/);
	await waitFor(() => assert.equal(screen.queryByRole("dialog", { name: "Review Gitea comment" }) === null, true));
	assert.deepEqual(submitted, [commentTicket]);
	assert.deepEqual(cancelledComments, []);
	assert.equal(screen.queryByRole("button", { name: "Post comment" }), null);
	attemptClose();
	await waitFor(() => assert.deepEqual(closed, [[id]]));
});

it("removes a comment preview when the live proposal expires without dispatching approval", async (test) => {
	const fixture = commentFixture();
	const { screen, user, replaceComments } = await mount(test, {
		comments: {
			rows: fixture.rows,
			preview: async () => fixture.preview,
			approve: async () => assert.fail("An expired preview must not approve"),
		},
	});
	await user.click(await screen.findByRole("button", { name: "Review comment" }));
	await screen.findByRole("dialog", { name: "Review Gitea comment" });
	replaceComments([]);
	await waitFor(() => assert.equal(screen.queryByRole("dialog", { name: "Review Gitea comment" }) === null, true));
	assert.equal(screen.queryByText("Synthetic PR title"), null);
});
