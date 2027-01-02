// catalogue-test: preferences
// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { Composer as ElanorComposer } from "@earendil-works/elanor-react";
import {
	allow,
	bool,
	type Ctx,
	constant,
	BACKGROUND_CONTEXT as context,
	deny,
	type EpochMs,
	type Implementation,
	Me,
	type MeValue,
	type PiRoamPrincipal,
	plugin,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { PartyMention } from "@earendil-works/pi-roam/v1/mentions";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute, PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { PaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import {
	Composer,
	type ComposerHandle,
	ComposerParts,
	type ComposerProps,
	SessionSideProvider,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { createRef } from "react";
import { fixturePage, standInValue } from "../../../shared/test/component.ts";
import { HandoffRequestPreference } from "../contract.ts";
import { powertoysPlugin } from "../plugin.ts";
import powertoysWeb from "../web.tsx";
import { allowlistPageServices } from "./allowlist-page-services.ts";

const Access = plugin("test.handoff").local("access", { version: 1, params: {}, members: { allowed: bool() } });
const session = ids.session("handoff-chat");
const branch = ids.conversation("2");
const subagent = ids.conversation("3");
const person = { kind: "person", person: ids.person("alex"), name: "Alex", owner: false } as const;
const side = { area: "handoff-area", open() {} };
const label = "Draft handoff request";
const setting = "Show a handoff request in the compose box";
const request =
	"Please hand off this conversation to a fresh context now. Preserve the objective, current state, decisions, open items and relevant file paths. Omit credentials and private details. Continue the existing task after the handoff.";

function Settings() {
	const Page = useRegistry(PageRoot);
	return (
		<>
			<button type="button" onClick={() => openModalRoute(MeModalRoute, ["powertoys"])}>
				Open PowerToys preferences
			</button>
			{Page ? <Page /> : null}
		</>
	);
}

function StatusProbe({ disabled, readOnly }: { disabled: boolean; readOnly: boolean }) {
	const part = useRegistry(ComposerParts)?.get(powertoysPlugin.id("handoff-request"))?.value;
	const Button = part?.slot === "below" ? part.component : undefined;
	return (
		<ElanorComposer.Root disabled={disabled} readOnly={readOnly} toText={() => ""}>
			{Button && (
				<Button
					where={{ workspace: session, session, conversation: ROOT_MAIN }}
					insert={() => assert.fail("Unexpected insert")}
					focus={() => assert.fail("Unexpected focus")}
				/>
			)}
		</ElanorComposer.Root>
	);
}

async function setup(enabled: boolean) {
	const me = standInValue<MeValue>(person);
	const available = standInValue<boolean>(true);
	const main = standInValue(ROOT_MAIN);
	const page = await fixturePage(
		{
			builtIns: [
				"layout",
				"transcript",
				"mentions",
				"preferences",
				"things",
				"chrome",
				"commands",
				"providers",
				"sessions",
			],
			facets: [{ name: "rcarmo.powertoys", facet: powertoysWeb }],
			preferences: enabled ? [[HandoffRequestPreference, true]] : [],
			viewport: DESKTOP,
			serve: [
				allowlistPageServices([]),
				{
					serve(host) {
						host.serve(Access, (_params, self) => ({ allowed: available.watch(self) }));
						host.serve(Me, (_params, _principal, self) => ({
							me: self.derive([me.watch(self)], ([value]) => value),
						}));
						host.serve(
							Workspace,
							({ workspace }, _principal, _grant, self) =>
								({
									info: constant({
										workspace,
										name: "Handoff fixture",
										kind: ids.kind("pi.sessions.session"),
										parent: null,
										opensWith: null,
										present: true,
										private: false,
										showsThings: true,
									}),
									makes: () => constant([]),
									children: constant({ rows: [], moreAfter: false }),
									activity: () =>
										self.derive([main.watch(self)], ([conversation]) => ({
											touchedAt: 0 as EpochMs,
											attention: "none",
											summary: { main: conversation, run: "idle", busy: 0, answeredAt: 0 },
										})),
								}) as unknown as Implementation<typeof Workspace, Ctx<PiRoamPrincipal>>,
							{
								admit: ({ workspace }, _principal, self) =>
									self.derive([self.get(Access, {}).allowed], ([yes]) =>
										workspace !== session || yes
											? allow({ workspace, granted: ["present"] })
											: deny("Session not available"),
									),
							},
						);
					},
				},
			],
		},
		context,
	);
	const reader = { ...person, person: page.person, name: page.name };
	me.set(reader);
	const sent: { parts: Parameters<ComposerProps["send"]>[0]; how: Parameters<ComposerProps["send"]>[1] }[] = [];
	const ref = createRef<ComposerHandle>();
	const render = ({
		conversation = ROOT_MAIN,
		shown = true,
		detached = false,
		newSession = false,
		probe,
	}: {
		conversation?: typeof ROOT_MAIN;
		shown?: boolean;
		detached?: boolean;
		newSession?: boolean;
		probe?: "disabled" | "readonly";
	} = {}) =>
		page.render(
			<>
				<Settings />
				<SessionSideProvider value={detached ? undefined : side}>
					<PaneShown value={shown}>
						{probe ? (
							<StatusProbe disabled={probe === "disabled"} readOnly={probe === "readonly"} />
						) : (
							<Composer
								ref={ref}
								draft={`handoff/${newSession ? "new" : conversation}`}
								where={newSession ? { workspace: session } : { workspace: session, session, conversation }}
								slots={["below"]}
								send={async (parts, how) => {
									sent.push({ parts, how });
								}}
							/>
						)}
					</PaneShown>
				</SessionSideProvider>
			</>,
		);
	const button = () => page.screen.findByRole<HTMLButtonElement>("button", { name: label }, { timeout: 4_000 });
	const absent = () => waitFor(() => assert.ok(!page.screen.queryByRole("button", { name: label })));
	return { page, render, button, absent, main, available, me, reader, ref, sent };
}

it("is default off and opt-in is personal, with pending/refused saves and identity gating", async () => {
	const { page, render, button, absent, me, reader, sent } = await setup(false);
	render();
	await page.screen.findByRole("textbox", { name: "Message" });
	await absent();
	await page.user.click(await page.screen.findByRole("button", { name: "Open PowerToys preferences" }));
	const check = await page.screen.findByRole("checkbox", { name: setting });
	assert.equal(check.getAttribute("aria-checked"), "false");
	const write = page.calls.hold(MyPreferences, "set");
	await page.user.click(check);
	assert.deepEqual(await write.made, {
		contract: MyPreferences.name,
		method: "set",
		params: { key: HandoffRequestPreference.name },
		args: [{ version: 1, value: true }],
	});
	await absent();
	write.refuse(new Error("Could not save the handoff shortcut"));
	await page.screen.findByText("Could not save the handoff shortcut");
	assert.equal(check.getAttribute("aria-checked"), "false");
	await waitFor(() => assert.equal(check.hasAttribute("data-disabled"), false));
	await page.user.click(check);
	await waitFor(() => assert.equal(check.getAttribute("aria-checked"), "true"));
	assert.deepEqual(await page.readPreference(HandoffRequestPreference), { version: 1, value: true });
	await page.user.keyboard("{Escape}");
	await button();
	me.set({ kind: "agent", session });
	await absent();
	me.set(reader);
	await button();
	await page.behavior.setPreference(HandoffRequestPreference, false);
	await absent();
	assert.equal(sent.length, 0);
	assert.deepEqual(page.errors, []);
});

it("offers the shortcut only in the live writable Coding main composer", async () => {
	const { page, render, button, absent, available, main, sent } = await setup(true);
	available.set(false);
	render();
	await page.screen.findByRole("textbox", { name: "Message" });
	await absent();
	available.set(true);
	await button();
	for (const scope of [
		{ newSession: true },
		{ detached: true },
		{ shown: false },
		{ conversation: subagent },
		{ probe: "disabled" },
		{ probe: "readonly" },
	] as const) {
		render(scope);
		await absent();
		render();
		await button();
	}
	const oldButton = await button();
	main.set(branch);
	await absent();
	oldButton.click();
	assert.equal(page.screen.getByRole("textbox", { name: "Message" }).textContent, "");
	render({ conversation: branch });
	await button();
	assert.equal(sent.length, 0);
	assert.deepEqual(page.errors, []);
});

it("appends ordinary editable text once, preserves selected draft text and mentions, and leaves Send to the person", async () => {
	const { page, render, button, ref, sent } = await setup(true);
	render();
	const prompt = await page.screen.findByRole<HTMLElement>("textbox", { name: "Message" });
	const action = await button();
	assert.equal(sent.length, 0);
	await page.user.type(prompt, "Keep this prefix");
	assert.ok(ref.current);
	ref.current.insert([
		{
			kind: "mention",
			id: "fixture-chip",
			label: "Alex",
			type: PartyMention.name,
			subject: { kind: "person", person: person.person },
		},
	]);
	await page.user.keyboard("{Control>}a{/Control}");
	assert.equal(getSelection()?.isCollapsed, false);
	await page.user.click(action);
	await waitFor(() => assert.ok(prompt.textContent?.includes(request)));
	assert.match(prompt.textContent ?? "", /Keep this prefix/);
	assert.match(prompt.textContent ?? "", /Alex/);
	assert.equal(document.activeElement === prompt, true);
	action.click();
	assert.equal(prompt.textContent?.split(request).length, 2);
	assert.equal(sent.length, 0);
	for (const [viewport, scheme] of [
		[DESKTOP, "dark"],
		[PHONE, "light"],
		[PHONE, "dark"],
		[DESKTOP, "light"],
	] as const) {
		await page.behavior.setViewport(viewport, scheme);
		assert.equal(document.activeElement === prompt, true);
		assert.equal(prompt.textContent?.split(request).length, 2);
		const box = action.getBoundingClientRect();
		assert.ok(box.width > 0 && box.left >= 0 && box.right <= innerWidth);
	}
	await page.user.keyboard("{Control>}z{/Control}");
	await waitFor(() => assert.ok(!prompt.textContent?.includes(request)));
	assert.match(prompt.textContent ?? "", /Keep this prefix/);
	assert.match(prompt.textContent ?? "", /Alex/);
	const keyboardAction = await button();
	keyboardAction.focus();
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.ok(prompt.textContent?.includes(request)));
	assert.equal(document.activeElement === prompt, true);
	await page.user.keyboard("{End}{Backspace}");
	await page.user.keyboard("!");
	assert.equal(sent.length, 0);
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.equal(sent.length, 1));
	assert.equal(sent[0]?.how.to, "agent");
	assert.deepEqual(sent[0]?.parts, [
		"Keep this prefix ",
		{ kind: "mention", type: PartyMention.name, subject: { kind: "person", person: person.person }, label: "Alex" },
		` \n${request.slice(0, -1)}!`,
	]);
	assert.deepEqual(page.errors, []);
});
