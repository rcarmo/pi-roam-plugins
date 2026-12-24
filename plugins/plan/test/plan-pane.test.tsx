import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { EditorView } from "@codemirror/view";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, waitFor } from "@testing-library/dom";
import {
	buildPlanSubmissionPrompt,
	DEFAULT_PLAN,
	defaultSessionPlanSnapshot,
	normalizeStoredPlanMarkdown,
	PlanPanePreference,
	SessionPlan,
	type StructuredSessionPlan,
	structuredPlanDetails,
	toggleChecklistItemStatus,
} from "../contract.ts";
import { planPaneRoute } from "../contract.web.ts";
import planWeb, { PlanIcon, PlanSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("plan-demo");

const EMPTY_PIECE: readonly string[] = [];
const NOOP_ON_PIECE = () => {};

function StandalonePlanPane() {
	const route = useHostedRoute(planPaneRoute, EMPTY_PIECE, NOOP_ON_PIECE);
	return (
		<div style={{ width: "440px", height: "560px" }}>
			<PlanSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />
		</div>
	);
}

function PreferencesRoot() {
	const Page = useRegistry(PageRoot);
	const parts = useRegistry(SessionParts);
	const planSide = parts?.find((p) => p.slot === "side" && p.part === "rcarmo.plan.pane");
	return (
		<>
			<span data-plan-opens={planSide?.slot === "side" ? planSide.opens : "none"} hidden />
			<span data-plan-icon-probe="">
				<PlanIcon size={16} />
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

it("renders progress meter, 3-state SVG glyphs, 1-click toggling, draft preservation on conflict, and Submit to model", async () => {
	let currentPlan: StructuredSessionPlan = structuredPlanDetails({
		session: testSession,
		adopted: true,
		markdown: [
			"> Coordinate release rollout",
			"",
			"- [x] Audit contracts",
			"- [-] Build worker tools",
			"- [ ] Ship Chromium tests",
		].join("\n"),
		updatedAt: "2026-12-23T12:00:00.000Z",
		revision: 1,
	});
	let pushPlanUpdate: ((next: StructuredSessionPlan) => void) | undefined;
	const submittedPrompts: string[] = [];

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Plan demo" }],
			},
			preferences: [[PlanPanePreference, true]],
			serve: [
				{
					session: testSession,
					serve: (host) => {
						host.serve(
							SessionPlan,
							(_params, _principal, _admitted, self) => {
								const cell = self.writable(currentPlan);
								pushPlanUpdate = (next) => {
									currentPlan = next;
									cell.set(next);
								};
								const mutate = (expectedRevision: number | undefined, fn: (md: string) => string) => {
									if (expectedRevision !== undefined && expectedRevision !== currentPlan.revision) {
										return {
											ok: false as const,
											conflict: true as const,
											current: currentPlan,
											error: "Conflict",
										};
									}
									const nextMd = fn(currentPlan.markdown);
									currentPlan = structuredPlanDetails({
										session: testSession,
										adopted: true,
										markdown: nextMd,
										updatedAt: new Date().toISOString(),
										revision: currentPlan.revision + 1,
									});
									cell.set(currentPlan);
									return { ok: true as const, plan: currentPlan };
								};
								return {
									plan: () => self.derive([cell], ([p]) => p),
									readPlan: async () => currentPlan,
									write: async ({ markdown, expectedRevision }) =>
										mutate(expectedRevision, () => normalizeStoredPlanMarkdown(markdown)),
									edit: async () => ({ ok: true as const, plan: currentPlan }),
									patch: async () => ({ ok: true as const, plan: currentPlan }),
									update: async () => ({ ok: true as const, plan: currentPlan }),
									toggle: async ({ index, status, expectedRevision }) =>
										mutate(expectedRevision, (md) => toggleChecklistItemStatus(md, index, status)),
									reset: async ({ expectedRevision }) => mutate(expectedRevision, () => DEFAULT_PLAN),
									submit: async ({ markdown, expectedRevision }) => {
										if (markdown !== undefined) {
											const m = mutate(expectedRevision, () => normalizeStoredPlanMarkdown(markdown));
											if (!m.ok) return m;
										}
										submittedPrompts.push(buildPlanSubmissionPrompt(currentPlan.markdown));
										return { ok: true as const, plan: currentPlan };
									},
								};
							},
							{ admit: () => constant(allow({ granted: ["read", "send"] as const })) },
						);
					},
				},
			],
			builtIns: ["things", "chrome", "commands", "preferences", "sessions", "transcript", "mentions", "layout"],
			facets: [{ name: "rcarmo.plan", facet: planWeb }],
			address: "/",
		},
		context,
	);
	page.render(<StandalonePlanPane />);

	// 1. Verify initial progress meter (`1/3 · 33%`), blockquote explanation, and all 3 SVG status glyphs.
	await waitFor(() => {
		assert.equal(document.querySelector("[data-plan-progress-text]")?.textContent, "1/3 · 33%");
		assert.equal(document.querySelector("[data-plan-progress]")?.getAttribute("data-plan-percent"), "33");
		assert.match(document.querySelector("[data-plan-explanation]")?.textContent ?? "", /Coordinate release rollout/);
		assert.equal(document.querySelector('[data-plan-item="0"]')?.getAttribute("data-plan-status"), "completed");
		assert.equal(document.querySelector('[data-plan-item="1"]')?.getAttribute("data-plan-status"), "in_progress");
		assert.equal(document.querySelector('[data-plan-item="2"]')?.getAttribute("data-plan-status"), "pending");
	});

	// 2. Click item 1 (`in_progress` -> `completed`) and verify progress jumps to `2/3 · 67%`.
	fireEvent.click(document.querySelector<HTMLButtonElement>('[data-plan-toggle="1"]')!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-plan-progress-text]")?.textContent, "2/3 · 67%");
		assert.equal(document.querySelector('[data-plan-item="1"]')?.getAttribute("data-plan-status"), "completed");
		assert.equal(document.querySelector<HTMLButtonElement>("[data-plan-edit] button")?.disabled, false);
	});

	// 3. Enter Edit mode, type a local draft in Pi Roam's CodeMirror 6 TextEditor, simulate a background model update (`revision` bump), and verify local draft is preserved!
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-plan-edit] button")!);
	const cmContent = await waitFor(() => {
		const host = document.querySelector<HTMLElement>("[data-text-editor]");
		assert.ok(host !== null && host.shadowRoot !== null, "mounts Pi Roam TextEditor shadow root");
		const content = host.shadowRoot.querySelector<HTMLElement>(".cm-content");
		assert.ok(content !== null, "mounts CodeMirror 6 .cm-content");
		return content;
	});

	// Dispatch an edit directly through CodeMirror's EditorView (jsdom lacks ShadowRoot.getSelection/execCommand).
	const cmView = EditorView.findFromDOM(cmContent);
	assert.ok(cmView !== null, "resolves CodeMirror 6 EditorView via EditorView.findFromDOM");
	cmView.dispatch({
		changes: {
			from: 0,
			to: cmView.state.doc.length,
			insert: "- [x] Local preserved draft\n- [-] Keep local edits",
		},
	});

	await waitFor(() => {
		assert.match(cmContent.textContent ?? "", /Local preserved draft/);
	});

	pushPlanUpdate?.(
		structuredPlanDetails({
			session: testSession,
			adopted: true,
			markdown: "- [x] Remote concurrent update",
			updatedAt: new Date().toISOString(),
			revision: 5,
		}),
	);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-plan-conflict]") !== null, "renders conflict alert banner");
		assert.equal(
			cmView.state.doc.toString(),
			"- [x] Local preserved draft\n- [-] Keep local edits",
			"retains local CodeMirror 6 draft without clobbering on remote conflict",
		);
	});

	// Click `Overwrite remote` to intentionally commit the preserved local draft!
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-plan-overwrite] button")!);
	await waitFor(() => {
		assert.equal(document.querySelector("[data-text-editor]"), null);
		assert.equal(document.querySelector("[data-plan-progress-text]")?.textContent, "1/2 · 50%");
		assert.equal(document.querySelector<HTMLButtonElement>("[data-plan-submit] button")?.disabled, false);
	});

	// 4. Click `Send` and verify `buildPlanSubmissionPrompt` is submitted cleanly.
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-plan-submit] button")!);
	await waitFor(() => {
		assert.equal(submittedPrompts.length, 1);
		assert.match(submittedPrompts[0]!, /Local preserved draft/);
	});

	assert.deepEqual(page.errors, []);
});

it("renders read-only view without send access", async () => {
	const readOnlyPlan = structuredPlanDetails(defaultSessionPlanSnapshot(testSession));

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Plan demo" }],
			},
			preferences: [[PlanPanePreference, true]],
			serve: [
				{
					session: testSession,
					serve: (host) => {
						host.serve(
							SessionPlan,
							(_params, _principal, _admitted, self) => {
								const cell = self.writable(readOnlyPlan);
								return {
									plan: () => self.derive([cell], ([p]) => p),
									readPlan: async () => readOnlyPlan,
									write: async () => ({ ok: true as const, plan: readOnlyPlan }),
									edit: async () => ({ ok: true as const, plan: readOnlyPlan }),
									patch: async () => ({ ok: true as const, plan: readOnlyPlan }),
									update: async () => ({ ok: true as const, plan: readOnlyPlan }),
									toggle: async () => ({ ok: true as const, plan: readOnlyPlan }),
									reset: async () => ({ ok: true as const, plan: readOnlyPlan }),
									submit: async () => ({ ok: true as const, plan: readOnlyPlan }),
								};
							},
							{ admit: () => constant(allow({ granted: ["read"] as const })) },
						);
					},
				},
			],
			builtIns: ["things", "chrome", "commands", "preferences", "sessions", "transcript", "mentions", "layout"],
			facets: [{ name: "rcarmo.plan", facet: planWeb }],
			address: "/",
		},
		context,
	);
	page.render(<StandalonePlanPane />);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-plan-readonly]") !== null, "shows read-only notice without send tick");
		assert.equal(document.querySelector("[data-plan-toolbar]"), null, "hides edit/submit toolbar for viewer");
	});

	assert.deepEqual(page.errors, []);
});

it("renders PlanIcon and toggles Plan menu presence via PlanPanePreference", async () => {
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
			},
			preferences: [[PlanPanePreference, true]],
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
			facets: [{ name: "rcarmo.plan", facet: planWeb }],
			address: "/?modal=pi.chrome.me/plan",
		},
		context,
	);
	page.render(<PreferencesRoot />);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-plan-settings]") !== null, "renders Plan preference section");
		assert.ok(document.querySelector("[data-plan-icon-probe] svg") !== null, "renders PlanIcon SVG");
		assert.equal(document.querySelector("[data-plan-opens]")?.getAttribute("data-plan-opens"), "menu");
	});

	const checkbox = document.querySelector<HTMLElement>(
		'[data-plan-pane-checkbox][role="checkbox"], [data-plan-pane-checkbox] [role="checkbox"]',
	)!;
	await page.user.click(checkbox);

	await waitFor(() => {
		assert.equal(
			document.querySelector("[data-plan-opens]")?.getAttribute("data-plan-opens"),
			"open",
			"unchecking Enable plan pane hides Plan from the session + menu",
		);
	});

	assert.deepEqual(page.errors, []);
});
