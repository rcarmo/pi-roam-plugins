import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, uuidv7 } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import { DreamPanePreference, DreamService, type DreamStatus } from "../contract.ts";
import { dreamPaneRoute } from "../contract.web.ts";
import dreamWeb, { DreamIcon, DreamSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("dream-demo");
const EMPTY_PIECE: readonly string[] = [];
const NOOP = () => {};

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

it("renders FTS5 coverage, searches revision-cited chunks, and triggers Dream consolidation", async () => {
	let currentStatus: DreamStatus = {
		notesDir: "/data/dream/notes",
		autoDreamEnabled: true,
		autoDreamCron: "0 3 * * *",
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
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Dream demo" }],
			},
			preferences: [[DreamPanePreference, true]],
			serve: [
				{
					serve: (host) => {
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
											...(opts.autoDreamEnabled !== undefined
												? { autoDreamEnabled: opts.autoDreamEnabled }
												: {}),
										};
										return currentStatus;
									},
									rebuildIndex: async () => currentStatus,
									queryNotes: async ({ query }) => ({
										results: [
											{
												chunkId: "daily/2026-12-24.md#L1-L4@abc123",
												sourceRevision: "deadbeef12345678",
												path: "daily/2026-12-24.md",
												startLine: 1,
												endLine: 4,
												text: `Matched note for ${query}`,
											},
										],
									}),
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
			facets: [{ name: "rcarmo.dream", facet: dreamWeb }],
			address: "/",
		},
		context,
	);
	page.render(<StandaloneDreamPane />);

	await waitFor(() => {
		assert.equal(document.querySelector("[data-dream-coverage]")?.textContent, "3 files · 14 chunks");
	});

	// Search notes and inspect citation line range + revision hash.
	fireEvent.change(document.querySelector<HTMLInputElement>("[data-dream-search-input]")!, {
		target: { value: "failover" },
	});
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-dream-search-submit] button")!);
	await waitFor(() => {
		const results = document.querySelector("[data-dream-results]");
		assert.ok(results !== null);
		assert.match(results.textContent ?? "", /daily\/2026-12-24\.md:L1–L4/);
		assert.match(results.textContent ?? "", /Matched note for failover/);
	});

	// Trigger manual Dream consolidation.
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-dream-run] button")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-dream-coverage]")?.textContent, "4 files · 18 chunks");
		assert.match(document.querySelector("[data-dream-runs]")?.textContent ?? "", /consolidated/);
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
