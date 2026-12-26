import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, deny, type Static } from "@earendil-works/pi-roam/v1";
import type { Send } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { DAY, type Repo, type Snapshot, Tracker } from "../contract.ts";
import { GithubPane } from "../contract.web.ts";
import web, { TrackerPane } from "../web.tsx";

const session = ids.session("github-send");
const conversation = ids.conversation("2");
const picker = "Choose a public issue or PR";
const send = "Send to Agent";
const link = "https://github.com/team/public/pull/1";

function SessionPane() {
	const parts = useRegistry(SessionParts);
	const entry = parts?.find((part) => part.part === GithubPane.part);
	return entry?.slot === "side" ? (
		<entry.component session={session} conversation={conversation} piece={[]} onPiece={() => {}} />
	) : null;
}

async function setup(test: TestContext, { canSend = true, refuse = false } = {}) {
	const now = Date.now();
	const row = (name: string, publicRepo?: boolean, at = now): Repo => ({
		name: `team/${name}`,
		at,
		active: now,
		partial: false,
		...(publicRepo === undefined ? {} : { public: publicRepo }),
		days: [{ day: now, observed: true, stars: 0, issues: 0, pulls: 0 }],
		items: [
			...Array.from({ length: 6 }, (_, index) => ({
				number: 1 + index,
				pr: index === 0,
				title: `Title ${index} from ${name}`,
				updated: now - index,
				created: now - index,
			})),
			{ number: 7, pr: false, title: "Expired work", updated: now - DAY - 1, created: now - DAY - 1 },
		],
	});
	const rows = [row("public", true), row("older", true, now - 3_600_001), row("private", false), row("unknown")];
	const snapshot: Snapshot = {
		settings: { repos: rows.map((r) => r.name), enabled: true, start: 0, end: 0 },
		zone: "UTC",
		last: now,
		busy: false,
		failed: [],
		rows,
	};
	const calls: { args: Static<typeof Send>; key: string }[] = [];
	let update: ((next: Snapshot) => void) | undefined;
	const page = await pageStandIns(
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
			facets: [{ name: "rcarmo.github", facet: web }],
			serve: [
				sendStandIn(
					session,
					(args, key) => {
						calls.push({ args, key });
					},
					canSend,
				),
				{
					serve: (host) =>
						host.serve(
							Tracker,
							(_params, _principal, _admitted, self) => {
								const state = self.writable(snapshot);
								update = (next) => state.set(next);
								return {
									snapshot: self.derive([state], ([value]) => value),
									discover: async () => [],
									configure: async () => true,
									refresh: async () => true,
								};
							},
							{ admit: () => constant(refuse ? deny("Owner only") : allow({})) },
						),
				},
			],
			viewport: DESKTOP,
			colorScheme: "light",
		},
		context,
	);
	test.after(() => page.close(context));
	return { page, calls, snapshot, replace: (next: Snapshot) => update?.(next) };
}

it("selects only visible, recently verified public references and sends just the confirmed URL to the bound conversation", async (test) => {
	const { page, calls } = await setup(test);
	page.render(<SessionPane />);
	const { screen, user } = page;
	const choice = await screen.findByRole("combobox", { name: picker });
	assert.equal(screen.getAllByRole("combobox", { name: picker }).length, 1);
	assert.equal((await screen.findByRole<HTMLButtonElement>("button", { name: send })).disabled, true);
	choice.focus();
	await user.keyboard("{Enter}");
	await screen.findByRole("option", { name: "team/public · PR #1" });
	assert.ok(!screen.queryByRole("option", { name: /private|unknown|older|#6|#7/ }));
	await user.keyboard("{Escape}");
	await waitFor(() => assert.ok(document.activeElement === choice, "Escape returns focus to the picker"));
	await user.click(screen.getAllByRole("button", { name: "Show 1 more" })[0]!);
	await user.click(choice);
	await user.click(await screen.findByRole("option", { name: "team/public · Issue #6" }));
	await waitFor(() => assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: send }).disabled, false));
	await user.click(screen.getByRole("button", { name: "Show fewer" }));
	assert.equal((await screen.findByRole<HTMLButtonElement>("button", { name: send })).disabled, true);
	await user.click(choice);
	await user.click(await screen.findByRole("option", { name: "team/public · PR #1" }));
	await waitFor(() => assert.equal(screen.getByRole<HTMLButtonElement>("button", { name: send }).disabled, false));
	await user.click(screen.getByRole("button", { name: send }));
	await screen.findByRole("dialog", { name: send });
	assert.equal(document.querySelector("[data-pane-send-preview]")?.textContent, link);
	assert.equal(calls.length, 0, "preview does not send anything");
	const note = screen.getByLabelText("Optional note");
	await user.type(note, "Review this");
	page.behavior.setViewport(PHONE, "dark");
	assert.ok(document.activeElement === note, "Theme change keeps focus in the note");
	assert.equal((note as HTMLTextAreaElement).value, "Review this");
	assert.equal(document.querySelector("[data-pane-send-preview]")?.textContent, link);
	assert.ok(!screen.queryByRole("button", { name: "Post to chat" }));
	await user.click(screen.getByRole("button", { name: "Send" }));
	await waitFor(() => assert.equal(calls.length, 1));
	assert.equal(calls[0]?.key, conversation);
	const text = String(calls[0]?.args.parts[0]);
	assert.deepEqual(JSON.parse(text.split("\n")[1]!), { source: "GitHub Tracker", context: link });
	assert.match(text, /Review this$/);
	assert.doesNotMatch(text, /Title|private|unknown|older/);
	assert.deepEqual(page.errors, []);
});

it("drops a selected reference and its preview after a failed refresh or removal", async (test) => {
	const { page, calls, snapshot, replace } = await setup(test);
	page.render(<SessionPane />);
	const { screen, user } = page;
	await user.click(await screen.findByRole("combobox", { name: picker }));
	await user.click(await screen.findByRole("option", { name: "team/public · PR #1" }));
	await user.click(await screen.findByRole("button", { name: send }));
	await screen.findByRole("dialog", { name: send });
	replace({ ...snapshot, failed: ["team/public"] });
	await screen.findByText(/Could not refresh team\/public/);
	assert.ok(!screen.queryByRole("dialog"));
	assert.ok(!screen.queryByRole("combobox", { name: picker }));
	assert.ok(screen.getByRole("link", { name: /Title 0 from public/ }), "stale owner data is still visible");
	replace(snapshot);
	await screen.findByRole("combobox", { name: picker });
	assert.equal((await screen.findByRole<HTMLButtonElement>("button", { name: send })).disabled, true);
	await user.click(screen.getByRole("combobox", { name: picker }));
	await user.click(await screen.findByRole("option", { name: "team/public · PR #1" }));
	await user.click(await screen.findByRole("button", { name: send }));
	await screen.findByRole("dialog", { name: send });
	replace({ ...snapshot, rows: snapshot.rows.filter((row) => row.name !== "team/public") });
	await waitFor(() => assert.ok(!screen.queryByRole("dialog")));
	assert.ok(!screen.queryByRole("combobox", { name: picker }));
	assert.deepEqual(calls, []);
});

it("offers no reference sharing when detached, in preferences, or without session Send", async (test) => {
	const { page, calls } = await setup(test, { canSend: false });
	const { screen } = page;
	page.render(<TrackerPane />);
	await screen.findByRole("link", { name: /Title 0 from public/ });
	assert.ok(!screen.queryByRole("combobox", { name: picker }));
	page.render(<TrackerPane preferences target={{ session, conversation }} />);
	await screen.findByRole("checkbox", { name: "Refresh hourly" });
	assert.ok(!screen.queryByRole("combobox", { name: picker }));
	page.render(<SessionPane />);
	await screen.findByRole("link", { name: /Title 0 from public/ });
	assert.ok(!screen.queryByRole("combobox", { name: picker }));
	assert.ok(!screen.queryByRole("button", { name: send }));
	assert.deepEqual(calls, []);
});

it("does not expose reference sharing to a refused tracker viewer", async (test) => {
	const { page } = await setup(test, { refuse: true });
	page.render(<SessionPane />);
	await page.screen.findByText(/Only Pi owners/);
	assert.ok(!page.screen.queryByRole("combobox", { name: picker }));
	assert.ok(!page.screen.queryByRole("button", { name: send }));
});
