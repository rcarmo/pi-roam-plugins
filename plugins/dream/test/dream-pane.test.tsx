import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, uuidv7 } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import {
	DEFAULT_DREAM_PROMPT,
	DEFAULT_DREAM_SYNTHESIZER,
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
		<div style={{ width: "460px", height: "580px" }}>
			<DreamSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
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

let page: PageStandIns | undefined;

beforeEach(() => {
	page = undefined;
});

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

it("renders DreamSidePane as a pure search & recall viewer with compact Markdown/Plaintext toggle", async () => {
	const resultText = (query: string) =>
		`# Raft\n## Raft Quorum\n### الانتخابات\n#### Votes\n##### Terms\n###### Timeouts\n\nMatched **${query}** note.\nSecond line.\n\n- Leader\n- Follower`;
	const currentStatus: DreamStatus = {
		piWorkspace: pi,
		notesDir: "/data/dream/notes",
		autoDreamEnabled: true,
		autoDreamCron: "0 3 * * *",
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

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Dream demo" }],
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
									configure: async () => {
										throw new Error("viewer pane must never call configure");
									},
									rebuildIndex: async () => {
										throw new Error("viewer pane must never call rebuildIndex");
									},
									queryNotes: async ({ query }) => ({
										results: [
											{
												chunkId: "daily/2026-12-24.md#L1-L4@abc123",
												sourceRevision: "deadbeef12345678",
												path: "daily/2026-12-24.md",
												startLine: 1,
												endLine: 4,
												text: resultText(query),
											},
										],
									}),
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
	page.render(<StandaloneDreamPane />);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-dream-coverage]")?.textContent, "3 files · 14 chunks");
		assert.match(document.querySelector("[data-dream-runs]")?.textContent ?? "", /synthesized \(88 tok\)/);
	});

	// Viewer has zero checkboxes, zero rebuild/consolidate buttons, and only the search input.
	const paneRoot = document.querySelector<HTMLElement>('[data-dream-pane="ready"]')!;
	assert.equal(paneRoot.querySelectorAll('[role="checkbox"]').length, 0);
	assert.ok(paneRoot.querySelector("[data-dream-rebuild]") === null);
	assert.ok(paneRoot.querySelector("[data-dream-run]") === null);
	assert.ok(paneRoot.querySelector("[data-dream-open-settings] button") !== null);

	// Search notes and verify compact Markdown rendering in the hit body.
	fireEvent.change(document.querySelector<HTMLInputElement>("[data-dream-search-input]")!, {
		target: { value: "failover" },
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-dream-search-submit] button")!);
	await waitFor(() => {
		const results = document.querySelector("[data-dream-results]");
		assert.ok(results !== null);
		assert.match(results.textContent ?? "", /daily\/2026-12-24\.md:L1–L4/);
	});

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

	const pane = within(paneRoot);
	const plainButton = pane.getByRole("button", { name: "Plaintext" });
	await page.user.click(plainButton);
	await waitFor(() => {
		const plain = paneRoot.querySelector<HTMLElement>('[data-dream-body="plain"]');
		assert.equal(plain?.textContent, resultText("failover"));
		assert.ok(paneRoot.querySelector('[data-dream-body="markdown"]') === null);
		assert.equal(plainButton.getAttribute("aria-pressed"), "true");
	});
	assert.ok(document.activeElement === plainButton, "Expected focus on the active control");

	await page.user.click(pane.getByRole("button", { name: "Markdown" }));
	await waitFor(() => {
		const rendered = paneRoot.querySelector<HTMLElement>('[data-dream-body="markdown"]')!;
		within(rendered).getByRole("heading", { level: 4, name: "Raft Quorum" });
		assert.ok(paneRoot.querySelector('[data-dream-body="plain"]') === null);
	});

	assert.deepEqual(page.errors, []);
});

it("configures Dream synthesis (default off + prompt editor), schedule, rebuild, and manual consolidation in Preferences", async () => {
	let currentStatus: DreamStatus = {
		piWorkspace: pi,
		notesDir: "/data/dream/notes",
		autoDreamEnabled: true,
		autoDreamCron: "0 3 * * *",
		synthesizer: DEFAULT_DREAM_SYNTHESIZER,
		synthesizerUsage: EMPTY_DREAM_MODEL_USAGE,
		filesIndexed: 3,
		chunksIndexed: 14,
		pendingSignals: 2,
		lastIndexedAtMs: Date.now(),
		lastDreamAtMs: null,
		recentRuns: [],
	};

	page = await pageStandIns(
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
										currentStatus = {
											...currentStatus,
											...(opts.notesDir ? { notesDir: opts.notesDir } : {}),
											...(opts.autoDreamEnabled !== undefined
												? { autoDreamEnabled: opts.autoDreamEnabled }
												: {}),
											...(opts.autoDreamCron ? { autoDreamCron: opts.autoDreamCron } : {}),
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
	const promptInput = document.querySelector<HTMLTextAreaElement>('[data-dream-input="dream-prompt"]')!;
	assert.equal(promptInput.value, DEFAULT_DREAM_PROMPT);

	await page.user.click(synthCheckbox);
	await waitFor(() => {
		assert.equal(currentStatus.synthesizer.enabled, true);
	});

	fireEvent.change(promptInput, { target: { value: "Group bullets by subsystem." } });
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-dream-save-prompt] button")!);
	await waitFor(() => {
		assert.equal(currentStatus.synthesizer.prompt, "Group bullets by subsystem.");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-dream-reset-prompt] button")!);
	await waitFor(() => {
		assert.equal(currentStatus.synthesizer.prompt, DEFAULT_DREAM_PROMPT);
	});

	// Edit cron schedule, trigger Consolidate now, and verify feedback.
	fireEvent.change(document.querySelector<HTMLInputElement>('[data-dream-input="auto-cron"]')!, {
		target: { value: "30 2 * * *" },
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-dream-save-config] button")!);
	await waitFor(() => {
		assert.equal(currentStatus.autoDreamCron, "30 2 * * *");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-dream-run] button")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-dream-summary]")?.textContent, "4 files · 18 chunks · 0 pending");
		assert.match(document.querySelector("[data-dream-action-result]")?.textContent ?? "", /Consolidated 2 signals/);
	});

	assert.deepEqual(page.errors, []);
});

it("displays refusal cleanly when DreamService is denied and toggles DreamPanePreference", async () => {
	page = await pageStandIns(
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
	page.render(
		<>
			<StandaloneDreamPane />
			<PreferencesProbe />
		</>,
	);

	await waitFor(() => {
		assert.ok(document.querySelector('[data-dream-pane="unavailable"]') !== null);
		assert.ok(document.querySelector('[data-dream-settings-panel="unavailable"]') !== null);
		assert.equal(document.querySelector("[data-dream-opens]")?.getAttribute("data-dream-opens"), "menu");
	});

	const checkbox = document.querySelector<HTMLElement>(
		'[data-dream-pane-checkbox][role="checkbox"], [data-dream-pane-checkbox] [role="checkbox"]',
	)!;
	await page.user.click(checkbox);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-dream-opens]")?.getAttribute("data-dream-opens"), "open");
	});

	assert.deepEqual(page.errors, []);
});
