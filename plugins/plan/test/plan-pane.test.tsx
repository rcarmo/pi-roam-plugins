import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { EditorView } from "@codemirror/view";
import { allow, constant, BACKGROUND_CONTEXT as context, invalid } from "@earendil-works/pi-roam/v1";
import { DESKTOP, ids, PHONE, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { fireEvent, getByRole, waitFor, within } from "@testing-library/dom";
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

async function openPlanSource() {
	// jsdom does not implement CodeMirror's Safari shadow-selection fallback.
	document.execCommand ??= () => false;
	await page!.user.click(document.querySelector<HTMLButtonElement>("[data-plan-edit] button")!);
	return waitFor(() => {
		const shadow = document.querySelector<HTMLElement>("[data-plan-source]")?.shadowRoot;
		const content = shadow?.querySelector<HTMLElement>(".cm-content");
		const view = content ? EditorView.findFromDOM(content) : null;
		assert.ok(shadow && content && view, "mounts the CodeMirror source editor");
		assert.equal(content.getAttribute("aria-label"), "Plan Markdown");
		assert.ok(shadow.activeElement === content, "focuses source when Edit opens");
		assert.ok(document.querySelector("[data-plan-pane] [data-selectable]") === null, "selection stays in the editor");
		assert.ok(shadow.querySelector("[data-selectable]") === null, "source is not a host selectable region");
		return { shadow, content, view };
	});
}

function assertProgress(completed: number, total: number, percent: number) {
	const pane = within(getByRole(document.body, "region", { name: "Plan" }));
	const bar = pane.getByRole<HTMLProgressElement>("progressbar", { name: "Plan progress" });
	assert.equal(pane.getAllByRole("progressbar").length, 1);
	assert.equal(bar.getAttribute("aria-description"), `${completed} of ${total} completed`);
	assert.equal(bar.value, completed);
	assert.equal(bar.max, Math.max(total, 1));
	assert.ok(bar.position >= 0, "even an empty plan has determinate progress");
	assert.equal(bar.tabIndex, -1, "the indicator does not add a keyboard stop");
	const summary = pane.getByText(`${completed}/${total} · ${percent}%`);
	assert.notEqual(getComputedStyle(summary).display, "none");
	assert.notEqual(getComputedStyle(summary).visibility, "hidden");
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

async function openWritablePlan({
	viewport = DESKTOP,
	beforeReset,
}: {
	viewport?: typeof DESKTOP;
	beforeReset?: () => Promise<void>;
} = {}) {
	let currentPlan: StructuredSessionPlan = structuredPlanDetails({
		session: testSession,
		adopted: true,
		markdown: [
			"# Release rollout",
			"",
			"> Coordinate release rollout",
			"",
			"- [x] Audit `contracts`",
			"- [-] Build worker tools",
			"- [ ] Ship [Chromium tests](https://example.test/) with `release`",
			"",
			"~~Old scope~~",
			"",
			"<!-- a source comment -->",
		].join("\n"),
		updatedAt: "2026-12-23T12:00:00.000Z",
		revision: 1,
	});
	let pushPlanUpdate: ((next: StructuredSessionPlan) => void) | undefined;
	const submittedPrompts: string[] = [];
	const resetRevisions: (number | undefined)[] = [];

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
									reset: async ({ expectedRevision }) => {
										resetRevisions.push(expectedRevision);
										await beforeReset?.();
										return mutate(expectedRevision, () => DEFAULT_PLAN);
									},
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
			viewport,
			colorScheme: "light",
		},
		context,
	);
	page.render(<StandalonePlanPane />);

	const reset = await page.screen.findByRole<HTMLButtonElement>("button", { name: "Reset" });
	assert.ok(pushPlanUpdate);
	return { page, reset, resetRevisions, submittedPrompts, pushPlanUpdate, plan: () => currentPlan };
}

it("updates Plan progress and preserves Markdown highlighting, conflict, save, cancel, and send behaviour", async () => {
	const { page, plan, submittedPrompts, pushPlanUpdate } = await openWritablePlan();
	// Verify initial progress, blockquote explanation, and all three checklist states.
	await waitFor(() => {
		assertProgress(1, 3, 33);
		assert.match(document.querySelector("[data-plan-explanation]")?.textContent ?? "", /Coordinate release rollout/);
		assert.equal(document.querySelector('[data-plan-item="0"]')?.getAttribute("data-plan-status"), "completed");
		assert.equal(document.querySelector('[data-plan-item="1"]')?.getAttribute("data-plan-status"), "in_progress");
		assert.equal(document.querySelector('[data-plan-item="2"]')?.getAttribute("data-plan-status"), "pending");
		assert.ok(document.querySelector("[data-plan-pane] [data-selectable]") === null, "do not select item controls");
	});

	// Complete the in-progress step by keyboard and verify that the live plan updates.
	getByRole(document.body, "button", { name: "In progress: Build worker tools" }).focus();
	await page.user.keyboard("[Space]");
	await waitFor(() => {
		assertProgress(2, 3, 67);
		assert.equal(document.querySelector('[data-plan-item="1"]')?.getAttribute("data-plan-status"), "completed");
		assert.equal(document.querySelector<HTMLButtonElement>("[data-plan-edit] button")?.disabled, false);
	});

	// Editor is not loaded: Plan's source still gets the same semantic Markdown styling.
	const { shadow, content: cmContent, view: cmView } = await openPlanSource();
	assertProgress(2, 3, 67);
	assert.equal(cmView.state.doc.toString(), plan().markdown);
	assert.equal(cmContent.classList.contains("cm-lineWrapping"), true);
	const styleRules = cmView.state.facet(EditorView.styleModule).flatMap((module) => module.getRules().split("\n"));
	for (const [text, property, value] of [
		["Release rollout", "font-size", "1.5em"],
		[">", "color", "var(--semantic-color-text-code-punctuation)"],
		["contracts", "color", "var(--semantic-color-text-code-string)"],
		["release", "color", "var(--semantic-color-text-code-string)"],
		["Chromium tests", "color", "var(--semantic-color-text-link)"],
		["https://example.test/", "color", "var(--semantic-color-text-link)"],
		["Old scope", "text-decoration", "line-through"],
		["a source comment", "color", "var(--semantic-color-text-code-comment)"],
	] as const) {
		const spans = [...cmContent.querySelectorAll("span")].filter((span) => span.textContent?.includes(text));
		assert.ok(
			spans.some((span) => {
				const lastRule = styleRules.findLast((rule) => {
					const [selector, declarations] = rule.split(" {");
					return (
						selector?.startsWith(".") &&
						span.classList.contains(selector.slice(1)) &&
						declarations?.split("; ").some((declaration) => declaration.startsWith(`${property}:`))
					);
				});
				return lastRule?.includes(`${property}: ${value};`);
			}),
			`styles ${text} with ${property}: ${value}`,
		);
	}

	// jsdom cannot simulate contenteditable insertion; use a CodeMirror transaction and real keyboard events.
	const localDraft = "- [x] Local preserved draft\n- [-] Keep local edits\n- [ ] Finish";
	cmView.dispatch({
		changes: { from: 0, to: cmView.state.doc.length, insert: localDraft },
		selection: { anchor: localDraft.length },
	});
	assert.deepEqual(
		[...cmContent.querySelectorAll(".cm-line")].map((line) => line.textContent),
		localDraft.split("\n"),
	);
	fireEvent.keyDown(cmContent, { key: "Enter", composed: true });
	assert.equal(cmView.state.doc.toString(), `${localDraft}\n- [ ] `, "Enter continues a pending checklist item");
	fireEvent.keyDown(cmContent, { key: "z", ctrlKey: true, composed: true });
	assert.equal(cmView.state.doc.toString(), localDraft, "undo restores the source");
	cmView.dispatch({ selection: { anchor: 18 } });

	pushPlanUpdate(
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
		assertProgress(1, 3, 33);
		assert.equal(cmView.state.doc.toString(), localDraft, "retains the local draft on remote conflict");
		assert.equal(cmView.state.selection.main.head, 18, "conflict does not move the caret");
		assert.ok(shadow.activeElement === cmContent, "conflict does not move focus");
	});

	// Click `Overwrite remote` to intentionally commit the preserved local draft!
	await page.user.click(document.querySelector<HTMLButtonElement>("[data-plan-overwrite] button")!);
	await waitFor(() => {
		assert.ok(document.querySelector("[data-plan-source]") === null);
		assertProgress(1, 3, 33);
		assert.equal(document.querySelector<HTMLButtonElement>("[data-plan-submit] button")?.disabled, false);
	});

	// Both save shortcuts work from inside the shadow root and persist literal Markdown.
	let savedMarkdown = localDraft;
	for (const key of ["s", "Enter"]) {
		const { content, view } = await openPlanSource();
		const suffix = `\n\n<!-- Saved with Ctrl+${key} -->`;
		view.dispatch({ changes: { from: view.state.doc.length, insert: suffix } });
		savedMarkdown += suffix;
		assert.equal(fireEvent.keyDown(content, { key, ctrlKey: true, composed: true }), false);
		await waitFor(() => {
			assert.ok(document.querySelector("[data-plan-source]") === null, "save closes the source editor");
			assert.equal(plan().markdown, savedMarkdown);
		});
	}
	const { view: canceledView } = await openPlanSource();
	canceledView.dispatch({ changes: { from: 0, to: canceledView.state.doc.length } });
	await waitFor(() => assertProgress(0, 0, 0));
	await page.user.click(getByRole(document.body, "button", { name: "Cancel" }));
	await waitFor(() => {
		assertProgress(1, 3, 33);
		assert.ok(document.querySelector("[data-plan-source]") === null, "cancel closes the source editor");
		assert.equal(plan().markdown, savedMarkdown, "cancel leaves the persisted plan unchanged");
	});

	await page.user.click(document.querySelector<HTMLButtonElement>("[data-plan-submit] button")!);
	await waitFor(() => {
		assert.deepEqual(submittedPrompts, [buildPlanSubmissionPrompt(savedMarkdown)]);
	});

	assert.deepEqual(page.errors, []);
});

const resetDialog = { name: "Reset the session plan?" };

it("returns focus after Back and retries a refused reset only once on double click", async () => {
	const finish = Promise.withResolvers<void>();
	let refuse = true;
	const { page, reset, resetRevisions, plan } = await openWritablePlan({
		beforeReset: async () => {
			if (refuse) {
				refuse = false;
				throw invalid("args", "Reset refused.");
			}
			await finish.promise;
		},
	});
	const original = plan();
	const assertClosed = () => {
		assert.ok(page.screen.queryByRole("dialog", resetDialog) === null);
		assert.ok(document.activeElement === reset);
	};
	assert.equal(reset.getAttribute("aria-haspopup"), "dialog");
	reset.focus();
	await page.user.keyboard("{Enter}");
	const modal = await page.screen.findByRole("dialog", resetDialog);
	assert.match(modal.textContent ?? "", /default checklist for everyone in this session/);
	assert.match(modal.textContent ?? "", /steps, notes and progress will be lost/);
	page.back();
	await waitFor(assertClosed);
	assert.deepEqual(resetRevisions, []);
	assert.equal(plan(), original);

	await page.user.click(reset);
	const sheet = within(await page.screen.findByRole("dialog", resetDialog));
	const confirm = sheet.getByRole<HTMLButtonElement>("button", { name: "Reset plan" });
	await page.user.click(confirm);
	assert.match((await sheet.findByRole("alert")).textContent ?? "", /Reset refused/);
	assert.equal(confirm.disabled, false);
	assert.deepEqual(resetRevisions, [1]);
	page.behavior.setViewport(DESKTOP, "dark");
	try {
		await page.user.dblClick(confirm);
		await waitFor(() => {
			assert.deepEqual(resetRevisions, [1, 1]);
			assert.equal(confirm.disabled, true);
			assert.equal(reset.disabled, true);
			assert.ok(sheet.queryByRole("alert") === null);
		});
		assert.equal(plan(), original);
	} finally {
		finish.resolve();
	}
	await waitFor(assertClosed);
	assert.equal(plan().markdown, DEFAULT_PLAN);
	assert.equal(plan().revision, 2);
	assert.deepEqual(resetRevisions, [1, 1]);
	assertProgress(0, 5, 0);
	assert.deepEqual(page.errors, []);
});

it("protects newer revisions during reset and requires a fresh confirmation on a phone", async () => {
	const finish = Promise.withResolvers<void>();
	const { page, reset, resetRevisions, plan, pushPlanUpdate } = await openWritablePlan({
		viewport: PHONE,
		beforeReset: () => finish.promise,
	});
	const newer = structuredPlanDetails({ ...plan(), revision: 2, markdown: "- [x] New work" });
	await page.user.click(reset);
	const sheet = within(await page.screen.findByRole("dialog", resetDialog));
	const confirm = sheet.getByRole("button", { name: "Reset plan" });
	try {
		await page.user.click(confirm);
		await waitFor(() => assert.deepEqual(resetRevisions, [1]));
		pushPlanUpdate(newer);
	} finally {
		finish.resolve();
	}
	assert.match((await sheet.findByRole("alert")).textContent ?? "", /review the updated plan/);
	page.behavior.setViewport(PHONE, "dark");
	await page.user.click(confirm);
	assert.deepEqual(resetRevisions, [1], "a stale confirmation cannot reset the next revision");
	await page.user.click(sheet.getByRole("button", { name: "Cancel" }));
	await waitFor(() => assert.ok(document.activeElement === reset));
	assert.equal(plan(), newer);
	assertProgress(1, 1, 100);
	assert.ok(page.screen.queryByRole("alert") === null, "a reset conflict is not an edit conflict");
	await page.user.click(reset);
	const fresh = within(await page.screen.findByRole("dialog", resetDialog));
	await page.user.click(fresh.getByRole("button", { name: "Reset plan" }));
	await waitFor(() => assert.ok(document.activeElement === reset));
	assert.deepEqual(resetRevisions, [1, 2]);
	assert.equal(plan().markdown, DEFAULT_PLAN);
	assert.deepEqual(page.errors, []);
});

it("shows determinate progress for an empty read-only plan and updates when all work is complete", async () => {
	let readOnlyPlan = structuredPlanDetails({
		...defaultSessionPlanSnapshot(testSession),
		adopted: true,
		markdown: "",
		revision: 1,
	});
	let pushPlanUpdate: ((next: StructuredSessionPlan) => void) | undefined;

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
								pushPlanUpdate = (next) => {
									readOnlyPlan = next;
									cell.set(next);
								};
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
		assertProgress(0, 0, 0);
		assert.ok(document.querySelector("[data-plan-empty]") !== null, "shows the empty-plan message");
		assert.ok(document.querySelector("[data-plan-readonly]") !== null, "shows read-only notice without send tick");
		assert.ok(document.querySelector("[data-plan-toolbar]") === null, "hides edit/submit toolbar for viewer");
	});

	assert.ok(pushPlanUpdate);
	pushPlanUpdate(
		structuredPlanDetails({
			...readOnlyPlan,
			markdown: "- [x] Review contracts\n- [x] Verify progress",
			revision: 2,
		}),
	);
	await waitFor(() => {
		assertProgress(2, 2, 100);
		assert.ok(document.querySelector("[data-plan-pane] [data-selectable]") === null, "read-only still has controls");
		assert.equal(
			getByRole<HTMLButtonElement>(document.body, "button", { name: "Completed: Verify progress" }).disabled,
			true,
		);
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
