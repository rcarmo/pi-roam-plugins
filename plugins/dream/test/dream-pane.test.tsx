// roam-test: server shared/test/scheme.node.ts
// catalogue-test: preferences
import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, invalid, uuidv7 } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHeld, useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { type FixturePage, fixturePage } from "../../../shared/test/component.ts";
import { handledKey } from "../../../shared/test/handled-key.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import {
	DEFAULT_DREAM_PROMPT,
	DEFAULT_DREAM_SYNTHESIZER,
	type DreamChunkCitation,
	DreamLogFormatPreference,
	DreamPanePreference,
	DreamService,
	type DreamStatus,
	EMPTY_DREAM_MODEL_USAGE,
} from "../contract.ts";
import { dreamPaneRoute } from "../contract.web.ts";
import dreamWeb, { DreamIcon, DreamSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("dream-demo");
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

const BUILT_INS = [
	"things",
	"chrome",
	"commands",
	"preferences",
	"providers",
	"sessions",
	"transcript",
	"mentions",
	"layout",
	"coding",
] as const;

function StandaloneDreamPane() {
	const route = useHostedRoute(dreamPaneRoute, EMPTY_PIECE, NOOP);
	return (
		<div style={{ width: "min(460px, 100vw)", height: "580px", display: "flex", flexDirection: "column" }}>
			<DreamSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function SavedFormatProbe() {
	const hold = useHeld(MyPreferences, { key: DreamLogFormatPreference.name }, ["current"]);
	return <span data-saved-format={hold.kind === "ready" ? String(hold.held.data.current.value) : undefined} hidden />;
}

function PreferencesProbe() {
	const Page = useRegistry(PageRoot);
	const parts = useRegistry(SessionParts);
	const side = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.dream.pane");
	return (
		<>
			<span data-dream-opens={side?.slot === "side" ? side.opens : "none"} hidden />
			<span data-dream-icon-probe="">
				<DreamIcon size={16} />
			</span>
			{Page === undefined ? null : <Page />}
		</>
	);
}

const resultText = (query: string) =>
	`# Raft\n## Raft Quorum\n### الانتخابات\n#### Votes\n##### Terms\n###### Timeouts\n\nMatched **${query}** note.\nSecond line.\n\n- Leader\n- Follower`;

const matchedChunks = (query: string): DreamChunkCitation[] => [
	{
		chunkId: "daily/2026-12-24.md#L1-L4@abc123",
		sourceRevision: "deadbeef12345678",
		path: "daily/2026-12-24.md",
		startLine: 1,
		endLine: 4,
		text: resultText(query),
	},
];

async function openViewer({
	readStatus = (status) => status,
	search = async ({ query }) => matchedChunks(query),
	allowSend = false,
}: {
	readStatus?: (status: DreamStatus) => DreamStatus | Promise<DreamStatus>;
	search?: (args: { query: string; limit?: number }) => Promise<DreamChunkCitation[]>;
	allowSend?: boolean;
} = {}): Promise<FixturePage> {
	const currentStatus: DreamStatus = {
		piWorkspace: pi,
		notesDir: "/data/dream/notes",
		autoDreamEnabled: true,
		synthesizer: DEFAULT_DREAM_SYNTHESIZER,
		synthesizerUsage: { ...EMPTY_DREAM_MODEL_USAGE, calls: 1, totalTokens: 88 },
		filesIndexed: 3,
		chunksIndexed: 14,
		pendingSignals: 2,
		lastIndexedAtMs: Date.now(),
		lastDreamAtMs: Date.now(),
		recentRuns: [
			{
				runId: uuidv7(),
				trigger: "scheduled",
				daysWindow: 1,
				status: "consolidated",
				signalsProcessed: 2,
				filesIndexed: 3,
				chunksIndexed: 14,
				journalPath: "daily/2026-12-24.md",
				startedAtMs: Date.now(),
				finishedAtMs: Date.now(),
				error: null,
				synthesized: true,
				dreamTokens: 88,
			},
		],
	};

	return fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Dream demo" }],
			},
			preferences: [
				[DreamPanePreference, true],
				[DreamLogFormatPreference, "markdown"],
			],
			serve: [
				...(allowSend ? [sendStandIn(testSession)] : []),
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
						host.serve(
							DreamService,
							(_params, _principal, _admitted, self) => {
								const rev = self.writable(1);
								return {
									revision: self.derive([rev], ([r]) => r),
									status: async () => readStatus(currentStatus),
									configure: async () => {
										throw new Error("viewer pane must never call configure");
									},
									rebuildIndex: async () => {
										throw new Error("viewer pane must never call rebuildIndex");
									},
									queryNotes: async (args) => ({ results: await search(args) }),
									getNoteChunk: async () => {
										throw new Error("unused");
									},
									recordSignal: async () => ({ recorded: true as const }),
									runDream: async () => {
										throw new Error("viewer pane must never call runDream");
									},
								};
							},
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.dream", facet: dreamWeb }],
			address: "/",
		},
		context,
	);
}

it("previews only the chosen revision-cited excerpt and clears selection with the search", async (test) => {
	const selected = matchedChunks("quorum")[0]!;
	const page = await openViewer({
		allowSend: true,
		search: async () => [
			selected,
			{ ...selected, chunkId: "another", path: "other.md", text: "Unselected private excerpt" },
		],
	});
	test.after(() => page.close(context));
	page.render(<StandaloneDreamPane />);
	await page.screen.findByText("3 files · 14 chunks");
	assert.ok(page.screen.queryByRole("button", { name: "Send to Agent" }) === null);
	const search = page.screen.getByRole("searchbox", { name: "Search notes" });
	await page.user.type(search, "quorum");
	await page.user.keyboard("{Enter}");
	const picker = await page.screen.findByRole("combobox", { name: "Note excerpt to send" });
	assert.ok(page.screen.queryByRole("button", { name: "Send to Agent" }) === null);
	picker.focus();
	await page.user.keyboard("{Enter}");
	await page.user.click(await page.screen.findByRole("option", { name: "daily/2026-12-24.md:L1–L4" }));
	await page.user.click(await page.screen.findByRole("button", { name: "Send to Agent" }));
	const dialog = await page.screen.findByRole("dialog", { name: "Send to Agent" });
	assert.equal(
		dialog.querySelector("[data-pane-send-preview]")?.textContent,
		`daily/2026-12-24.md:L1–L4 · rev ${selected.sourceRevision}\n\n${selected.text}`,
	);
	await page.user.keyboard("{Escape}");
	await page.user.click(page.screen.getByRole("button", { name: "Clear notes search" }));
	await waitFor(() => {
		assert.ok(page.screen.queryByRole("button", { name: "Send to Agent" }) === null);
		assert.ok(page.screen.queryByRole("dialog", { name: "Send to Agent" }) === null);
	});
	assert.deepEqual(page.errors, []);
});

it("renders DreamSidePane as a pure search & recall viewer with compact Markdown/Plaintext toggle", async (test) => {
	let statusReads = 0;
	const page = await openViewer({
		readStatus: (status) => {
			statusReads++;
			return status;
		},
	});
	test.after(() => page.close(context));
	const renderViewer = (key = "initial") => {
		page.render(
			<>
				<StandaloneDreamPane key={key} />
				<SavedFormatProbe />
			</>,
		);
	};
	renderViewer();

	await waitFor(() => {
		assert.equal(document.querySelector("[data-dream-coverage]")?.textContent, "3 files · 14 chunks");
		assert.match(document.querySelector("[data-dream-runs]")?.textContent ?? "", /synthesized \(88 tok\)/);
	});

	// Viewer has zero checkboxes, zero rebuild/consolidate buttons, and only the search input.
	const paneRoot = document.querySelector<HTMLElement>('[data-dream-pane="ready"]')!;
	assert.equal(paneRoot.querySelectorAll("[data-selectable]").length, 1);
	assert.ok(paneRoot.querySelector("[data-dream-runs][data-selectable]"));
	assert.equal(paneRoot.querySelectorAll('[role="checkbox"]').length, 0);
	assert.ok(paneRoot.querySelector("[data-dream-rebuild]") === null);
	assert.ok(paneRoot.querySelector("[data-dream-run]") === null);
	assert.ok(paneRoot.querySelector("[data-dream-open-settings] button") !== null);

	// Search notes and verify compact Markdown rendering in the hit body.
	await page.user.type(within(paneRoot).getByRole("searchbox", { name: "Search notes" }), "failover");
	await page.user.click(within(paneRoot).getByRole("button", { name: "Search" }));
	await waitFor(() => {
		const results = paneRoot.querySelector("[data-dream-results][data-selectable]");
		assert.ok(results !== null);
		assert.match(results.textContent ?? "", /daily\/2026-12-24\.md:L1–L4/);
	});

	assert.equal(paneRoot.querySelectorAll("[data-selectable]").length, 1);
	const body = paneRoot.querySelector<HTMLElement>('[data-dream-body="markdown"]')!;
	const markdown = within(body);
	for (const [name, level] of [
		["Raft", 4],
		["Raft Quorum", 4],
		["الانتخابات", 5],
		["Votes", 5],
		["Terms", 6],
		["Timeouts", 6],
	] as const) {
		assert.equal(markdown.getByRole("heading", { level, name }).dir, "auto");
	}
	const paragraph = markdown.getByRole("paragraph");
	assert.match(paragraph.textContent ?? "", /\bfailover\b/);
	assert.ok(paragraph.querySelector("br"));
	assert.deepEqual(
		within(markdown.getByRole("list"))
			.getAllByRole("listitem")
			.map((item) => item.textContent),
		["Leader", "Follower"],
	);

	const selectors = within(within(paneRoot).getByRole("group", { name: "Result text format" }));
	const markdownButton = selectors.getByRole("button", { name: "Markdown", pressed: true });
	const plainButton = selectors.getByRole("button", { name: "Plaintext", pressed: false });
	const writes = () =>
		page.log.calls.filter(
			(call) => call.contract === MyPreferences.name && call.params.key === DreamLogFormatPreference.name,
		);
	const savedFormat = () => document.querySelector("[data-saved-format]")?.getAttribute("data-saved-format");
	const assertPlain = () => {
		selectors.getByRole("button", { name: "Plaintext", pressed: true });
		assert.equal(
			paneRoot.querySelector('[data-dream-results][data-selectable] [data-dream-body="plain"]')?.textContent,
			resultText("failover"),
		);
		assert.ok(paneRoot.querySelector('[data-dream-body="markdown"]') === null);
	};
	await waitFor(() => assert.equal(savedFormat(), "markdown"));

	await page.loaded();
	page.frames.gate('"value":"plain"');
	try {
		markdownButton.focus();
		await page.user.keyboard("{ArrowRight}");
		assert.ok(document.activeElement === plainButton, "Expected focus on the active control");
		assert.equal(markdownButton.getAttribute("aria-pressed"), "true");
		await page.user.keyboard("{Enter}");
		assertPlain();
		await page.user.keyboard("{Enter}"); // Activating the pressed item offers an empty selection; ignore it.
		assertPlain();
		await waitFor(() => assert.equal(page.frames.held().filter((frame) => frame.kind === "call").length, 1));
		assert.deepEqual(await page.readPreference(DreamLogFormatPreference), {
			version: DreamLogFormatPreference.version,
			value: "markdown",
		});

		await page.user.keyboard("{ArrowLeft} ");
		assert.ok(document.activeElement === markdownButton, "Expected focus on the active control");
		selectors.getByRole("button", { name: "Markdown", pressed: true });
		const rendered = paneRoot.querySelector<HTMLElement>('[data-dream-body="markdown"]')!;
		within(rendered).getByRole("heading", { level: 4, name: "Raft Quorum" });
		assert.ok(paneRoot.querySelector('[data-dream-body="plain"]') === null);

		await page.user.keyboard("{ArrowRight}{Enter}");
		assertPlain();
		await waitFor(() => assert.equal(page.frames.held().filter((frame) => frame.kind === "call").length, 3));
		page.frames.release(1);
		await waitFor(() => assert.equal(savedFormat(), "plain"));
		page.frames.release(1);
		await waitFor(() => assert.equal(savedFormat(), "markdown"));
		await page.user.tab();
		assert.ok(document.activeElement === within(paneRoot).getByRole("button", { name: "Refresh status" }));
		await page.user.tab();
		assert.ok(
			document.activeElement === within(paneRoot).getByRole("button", { name: "Open dream settings…" }),
			"Expected focus on the active control",
		);
		assertPlain(); // An older write's success must not override the newest pending selection.
	} finally {
		page.frames.release();
	}
	await waitFor(() => assert.equal(savedFormat(), "plain"));
	assert.deepEqual(
		writes().map((call) => call.args),
		[
			{ version: DreamLogFormatPreference.version, value: "plain" },
			{ version: DreamLogFormatPreference.version, value: "markdown" },
			{ version: DreamLogFormatPreference.version, value: "plain" },
		],
	);

	const readsBeforeRefresh = statusReads;
	await page.user.click(within(paneRoot).getByRole("button", { name: "Refresh status" }));
	await waitFor(() => assert.equal(statusReads, readsBeforeRefresh + 1));
	assertPlain();

	renderViewer("remounted");
	await waitFor(() => {
		const remounted = document.querySelector<HTMLElement>('[data-dream-pane="ready"]');
		assert.ok(remounted);
		assert.ok(remounted !== paneRoot);
		const selectors = within(within(remounted).getByRole("group", { name: "Result text format" }));
		selectors.getByRole("button", { name: "Plaintext", pressed: true });
	});

	const current = within(document.querySelector('[data-dream-pane="ready"]')!);
	const gear = current.getByRole("button", { name: "Open dream settings…" });
	await checkPaneChrome(page, gear.closest("header")!, [
		current.getByRole("button", { name: "Refresh status" }),
		gear,
	]);
	assert.deepEqual(page.errors, []);
});

it("distinguishes loading and refused status from a successfully loaded empty run history", async (test) => {
	const response = Promise.withResolvers<void>();
	let statusReads = 0;
	let refuse = true;
	const page = await openViewer({
		readStatus: async (status) => {
			statusReads++;
			if (refuse) {
				await response.promise;
				throw invalid("args", "Run history temporarily unavailable");
			}
			return { ...status, recentRuns: [] };
		},
	});
	test.after(() => page.close(context));
	page.render(<StandaloneDreamPane />);
	const root = await page.screen.findByRole("region", { name: "Dream" });
	const viewer = within(root);
	const refresh = viewer.getByRole<HTMLButtonElement>("button", { name: "Refresh status" });
	const emptyRuns = "No Dream runs recorded yet.";
	try {
		await viewer.findByText("Loading Dream index…");
		assert.equal(refresh.getAttribute("aria-disabled"), "true");
		assert.ok(viewer.queryByText(emptyRuns) === null);
	} finally {
		response.resolve();
	}
	assert.match((await viewer.findByRole("alert")).textContent ?? "", /Run history temporarily unavailable/);
	assert.ok(viewer.queryByText(emptyRuns) === null);
	assert.ok(viewer.queryByText("Loading Dream index…") === null);
	assert.ok(root.querySelector("[data-selectable]") === null);
	const readsBeforeRetry = statusReads;
	refuse = false;
	await page.user.click(refresh);
	await viewer.findByText(emptyRuns);
	assert.ok(viewer.queryByRole("alert") === null);
	assert.ok(root.querySelector("[data-selectable]") === null);
	assert.equal(statusReads, readsBeforeRetry + 1);
	assert.deepEqual(page.errors, []);
});

it("submits notes searches explicitly, retries a failure, and clears results without a request", async (test) => {
	let refuse = true;
	const queries: { query: string; limit?: number }[] = [];
	const refusedResponse = Promise.withResolvers<void>();
	const page = await openViewer({
		search: async (args) => {
			queries.push(args);
			const { query } = args;
			if (query === "missing") return [];
			if (refuse) {
				await refusedResponse.promise;
				throw invalid("args", "Note index temporarily unavailable");
			}
			return matchedChunks(query);
		},
	});
	test.after(() => page.close(context));
	page.render(<StandaloneDreamPane />);
	const root = await page.screen.findByRole("region", { name: "Dream" });
	const viewer = within(root);
	await viewer.findByText("3 files · 14 chunks");
	const query = viewer.getByRole<HTMLInputElement>("searchbox", { name: "Search notes" });
	const submit = viewer.getByRole("button", { name: "Search" });
	const noHits = "No matching note chunks.";
	const citation = "daily/2026-12-24.md:L1–L4";

	await page.user.click(submit);
	await page.user.type(query, "   ");
	await page.user.keyboard("{Enter}");
	assert.equal(queries.length, 0);
	assert.ok(viewer.queryByText(noHits) === null);

	await page.user.type(query, "missing  ");
	assert.equal(queries.length, 0);
	await page.user.keyboard("{Enter}");
	await viewer.findByText(noHits);
	assert.ok(root.querySelector("[data-dream-runs][data-selectable]"));
	assert.deepEqual(queries, [{ query: "missing", limit: 12 }]);
	assert.ok(document.activeElement === query);

	// Blanking the draft does not change results until submitted (or explicitly cleared).
	await page.user.clear(query);
	viewer.getByText(noHits);
	await page.user.keyboard("{Enter}");
	assert.ok(viewer.queryByText(noHits) === null);
	assert.equal(queries.length, 1);

	await page.user.type(query, "missing");
	await page.user.keyboard("{Enter}");
	await viewer.findByText(noHits);
	await page.user.clear(query);
	await page.user.type(query, "failover");
	assert.equal(queries.length, 2);
	try {
		await page.user.click(submit);
		await waitFor(() => assert.equal(submit.getAttribute("aria-busy"), "true"));
		assert.equal(submit.getAttribute("aria-disabled"), "true");
		assert.ok(viewer.queryByText(noHits) === null);
		// Elanor's pending button remains focusable but cannot start another search.
		await page.user.click(submit);
		assert.equal(queries.length, 3);
	} finally {
		refusedResponse.resolve();
	}
	assert.match((await viewer.findByRole("alert")).textContent ?? "", /Note index temporarily unavailable/);
	assert.equal(query.value, "failover");
	assert.ok(viewer.queryByText(citation) === null);
	assert.ok(viewer.queryByText(noHits) === null);

	refuse = false;
	await page.user.click(submit);
	await viewer.findByText(citation);
	viewer.getByText("rev deadbeef12345678");
	assert.ok(viewer.queryByRole("alert") === null);
	assert.deepEqual(queries.slice(2), [
		{ query: "failover", limit: 12 },
		{ query: "failover", limit: 12 },
	]);

	await page.user.click(viewer.getByRole("button", { name: "Clear notes search" }));
	assert.equal(query.value, "");
	assert.ok(document.activeElement === query);
	assert.ok(viewer.queryByText(citation) === null);
	assert.ok(viewer.queryByRole("button", { name: "Clear notes search" }) === null);
	await page.user.keyboard("unsent");
	handledKey(query);
	assert.equal(query.value, "unsent");
	await page.user.keyboard("{Escape}");
	assert.equal(query.value, "");
	assert.ok(document.activeElement === query);
	assert.equal(queries.length, 4);
	assert.ok(root.querySelector("[data-dream-runs][data-selectable]"));
	assert.deepEqual(page.errors, []);
});

it("keeps a refused format choice local to the Dream viewer", async (test) => {
	const page = await openViewer();
	test.after(() => page.close(context));
	page.calls.refuseHolds(MyPreferences, "Preferences unavailable");
	page.render(<StandaloneDreamPane />);

	const group = await page.screen.findByRole("group", { name: "Result text format" });
	const plain = within(group).getByRole("button", { name: "Plaintext", pressed: false });
	await page.user.click(plain);
	assert.equal(plain.getAttribute("aria-pressed"), "true");
	assert.ok(document.activeElement === plain, "Expected focus on the active control");
	assert.deepEqual(
		page.log.calls.filter((call) => call.contract === MyPreferences.name),
		[],
	);

	// A refused preference write did not persist; only the mounted viewer kept the user's choice.
	page.calls.refuseHolds(MyPreferences, null);
	page.render(
		<>
			<StandaloneDreamPane key="remounted" />
			<SavedFormatProbe />
		</>,
	);
	await page.screen.findByRole("button", { name: "Markdown", pressed: true });
	await waitFor(() =>
		assert.equal(document.querySelector("[data-saved-format]")?.getAttribute("data-saved-format"), "markdown"),
	);
	assert.equal(group.isConnected, false);
	assert.deepEqual(page.errors, []);
});

it("edits labelled Dream settings, retains refused drafts, and saves through Preferences", async (test) => {
	let refuseStorage = true;
	const writes: { notesDir?: string }[] = [];
	const refusedSave = Promise.withResolvers<void>();
	let currentStatus: DreamStatus = {
		piWorkspace: pi,
		notesDir: "/data/dream/notes",
		storageNeedsReview: true,
		autoDreamEnabled: true,
		synthesizer: DEFAULT_DREAM_SYNTHESIZER,
		synthesizerUsage: EMPTY_DREAM_MODEL_USAGE,
		filesIndexed: 3,
		chunksIndexed: 14,
		pendingSignals: 2,
		lastIndexedAtMs: Date.now(),
		lastDreamAtMs: null,
		recentRuns: [],
	};

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			preferences: [[DreamPanePreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
						host.serve(
							DreamService,
							(_params, _principal, _admitted, self) => {
								const rev = self.writable(1);
								return {
									revision: self.derive([rev], ([r]) => r),
									status: async () => currentStatus,
									configure: async (opts) => {
										writes.push(opts);
										if (opts.notesDir && refuseStorage) {
											await refusedSave.promise;
											throw invalid("args", "Notes directory is unavailable");
										}
										currentStatus = {
											...currentStatus,
											...(opts.notesDir ? { notesDir: opts.notesDir, storageNeedsReview: false } : {}),
											...(opts.autoDreamEnabled !== undefined
												? { autoDreamEnabled: opts.autoDreamEnabled }
												: {}),
											...(opts.synthesizer ? { synthesizer: opts.synthesizer } : {}),
										};
										return currentStatus;
									},
									rebuildIndex: async () => currentStatus,
									queryNotes: async () => ({ results: [] }),
									getNoteChunk: async () => {
										throw new Error("unused");
									},
									recordSignal: async () => ({ recorded: true as const }),
									runDream: async () => {
										const run = {
											runId: uuidv7(),
											trigger: "manual" as const,
											daysWindow: 7,
											status: "consolidated" as const,
											signalsProcessed: 2,
											filesIndexed: 4,
											chunksIndexed: 18,
											journalPath: "daily/2026-12-24.md",
											startedAtMs: Date.now(),
											finishedAtMs: Date.now(),
											error: null,
										};
										currentStatus = {
											...currentStatus,
											filesIndexed: 4,
											chunksIndexed: 18,
											pendingSignals: 0,
											recentRuns: [run],
										};
										return { run, status: currentStatus };
									},
								};
							},
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.dream", facet: dreamWeb }],
			address: "/?modal=pi.chrome.me/dream",
		},
		context,
	);
	test.after(() => page.close(context));
	page.render(<PreferencesProbe />);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-dream-summary]")?.textContent, "3 files · 14 chunks · 2 pending");
		assert.equal(document.querySelector("[data-dream-model-usage]")?.textContent, "0 tokens");
	});

	// Synthesizer defaults to OFF and exposes the editable default consolidation prompt + ModelPicker.
	const synthCheckbox = document.querySelector<HTMLElement>(
		'[data-dream-synthesizer-enabled][role="checkbox"], [data-dream-synthesizer-enabled] [role="checkbox"]',
	)!;
	assert.equal(synthCheckbox.getAttribute("aria-checked"), "false");
	const settings = within(document.querySelector<HTMLElement>('[data-dream-settings-panel="ready"]')!);
	const promptInput = settings.getByRole<HTMLTextAreaElement>("textbox", { name: "Consolidation prompt" });
	const notesDir = settings.getByRole<HTMLInputElement>("textbox", { name: "Notes directory" });
	const promptSave = () => settings.queryByRole<HTMLButtonElement>("button", { name: "Save prompt" });
	const storageSave = () => settings.queryByRole<HTMLButtonElement>("button", { name: "Save storage" });
	assert.equal(promptInput.value, DEFAULT_DREAM_PROMPT);
	assert.equal(promptInput.maxLength, 4000);
	assert.equal(notesDir.type, "text");
	assert.equal(notesDir.value, "/data/dream/notes");
	assert.ok(promptSave() === null);
	assert.equal(storageSave()?.disabled, false, "owner can confirm the managed default without editing it");
	assert.match(settings.getByRole("alert").textContent ?? "", /Files were not moved/);
	assert.equal(settings.getByRole<HTMLButtonElement>("button", { name: "Consolidate now" }).disabled, true);
	assert.ok(document.querySelector("[data-dream-synthesizer-rows] [data-providers-picker]") !== null);

	await page.user.click(settings.getByText("Consolidation prompt"));
	assert.ok(document.activeElement === promptInput);
	await page.user.click(synthCheckbox);
	await waitFor(() => {
		assert.equal(currentStatus.synthesizer.enabled, true);
	});

	const writesBeforePrompt = writes.length;
	fireEvent.change(promptInput, { target: { value: " " } });
	assert.equal(promptSave()?.disabled, true);
	assert.equal(writes.length, writesBeforePrompt);
	await waitFor(() => assert.equal(promptInput.disabled, false));
	fireEvent.change(promptInput, { target: { value: "  Group bullets by subsystem.  " } });
	assert.equal(writes.length, writesBeforePrompt);
	await page.user.click(promptSave()!);
	await waitFor(() => {
		assert.equal(promptInput.value, "Group bullets by subsystem.");
		assert.ok(promptSave() === null);
	});
	assert.equal(currentStatus.synthesizer.prompt, "Group bullets by subsystem.");

	await page.user.click(settings.getByRole("button", { name: "Reset default prompt" }));
	await waitFor(() => assert.equal(promptInput.value, DEFAULT_DREAM_PROMPT));
	assert.equal(currentStatus.synthesizer.prompt, DEFAULT_DREAM_PROMPT);

	// Both storage fields are local drafts; neither writes until the form is submitted.
	const writesBeforeStorage = writes.length;
	await page.user.click(settings.getByText("Notes directory"));
	assert.ok(document.activeElement === notesDir);
	fireEvent.change(notesDir, { target: { value: " " } });
	assert.equal(storageSave()?.disabled, true);
	await waitFor(() => assert.equal(notesDir.disabled, false));
	fireEvent.change(notesDir, { target: { value: "  /fixture/new-notes  " } });
	assert.equal(writes.length, writesBeforeStorage);
	assert.equal(storageSave()?.disabled, false);
	try {
		await page.user.click(storageSave()!);
		await waitFor(() => assert.equal(writes.length, writesBeforeStorage + 1));
		assert.equal(storageSave()?.disabled, true);
		assert.equal(notesDir.disabled, true);
		assert.equal(promptInput.disabled, true);
	} finally {
		refusedSave.resolve();
	}
	await waitFor(() => assert.match(settings.getByRole("alert").textContent ?? "", /Notes directory is unavailable/));
	assert.equal(currentStatus.notesDir, "/data/dream/notes");
	assert.equal(notesDir.value, "  /fixture/new-notes  ");
	assert.equal(storageSave()?.disabled, false);

	refuseStorage = false;
	await page.user.click(settings.getByText("Notes directory"));
	assert.ok(document.activeElement === notesDir);
	await page.user.keyboard("{Enter}");
	await waitFor(() => {
		assert.equal(notesDir.value, "/fixture/new-notes");
		assert.ok(storageSave() === null);
	});
	assert.deepEqual(writes.at(-1), { notesDir: "/fixture/new-notes" });
	assert.ok(settings.queryByRole("alert") === null);

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-dream-run] button")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-dream-summary]")?.textContent, "4 files · 18 chunks · 0 pending");
		assert.match(document.querySelector("[data-dream-action-result]")?.textContent ?? "", /Consolidated 2 signals/);
	});

	assert.deepEqual(page.errors, []);
});

it("displays refusal cleanly when DreamService is denied and toggles DreamPanePreference", async (test) => {
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			preferences: [[DreamPanePreference, true]],
			serve: [
				{
					serve: (host) => {
						host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
							admit: (_params, principal) =>
								constant(
									principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out"),
								),
						});
						host.serve(
							DreamService,
							() => {
								throw new Error("unreachable");
							},
							{ admit: () => constant(deny("Owner access required")) },
						);
					},
				},
			],
			builtIns: [...BUILT_INS],
			facets: [{ name: "rcarmo.dream", facet: dreamWeb }],
			address: "/?modal=pi.chrome.me/dream",
		},
		context,
	);
	test.after(() => page.close(context));
	page.render(
		<>
			<StandaloneDreamPane />
			<PreferencesProbe />
		</>,
	);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-dream-pane="unavailable"] [data-things-not-available]'));
		assert.ok(document.querySelector("[data-dream-pane] [data-selectable]") === null);
		assert.ok(document.querySelector('[data-dream-settings-panel="unavailable"]') !== null);
		assert.equal(document.querySelector("[data-dream-opens]")?.getAttribute("data-dream-opens"), "menu");
	});

	assert.ok(page.screen.queryByRole("searchbox", { name: "Search notes" }) === null);
	assert.ok(page.screen.queryByRole("textbox", { name: "Consolidation prompt" }) === null);
	assert.ok(page.screen.queryByRole("textbox", { name: "Notes directory" }) === null);
	assert.ok(page.screen.queryByRole("textbox", { name: "Schedule cron (UTC)" }) === null);
	const checkbox = document.querySelector<HTMLElement>(
		'[data-dream-pane-checkbox][role="checkbox"], [data-dream-pane-checkbox] [role="checkbox"]',
	)!;
	await page.user.click(checkbox);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-dream-opens]")?.getAttribute("data-dream-opens"), "open");
	});

	assert.deepEqual(page.errors, []);
});
