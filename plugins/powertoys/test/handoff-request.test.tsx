// catalogue-test: preferences
// roam-test: server shared/test/scheme.node.ts
// roam-test: server plugins/powertoys/test/touch.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { Composer as ElanorComposer, IconButton } from "@earendil-works/elanor-react";
import {
	allow,
	bool,
	type Ctx,
	constant,
	BACKGROUND_CONTEXT as context,
	defineFacet,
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
import type { ComponentPageOptions } from "@earendil-works/pi-roam/v1/testing/component";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute, PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { PaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import {
	Composer,
	type ComposerHandle,
	ComposerParts,
	type ComposerProps,
	composerPart,
	SessionSideProvider,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { createRef } from "react";
import { fixturePage, standInValue } from "../../../shared/test/component.ts";
import { changeScheme } from "../../../shared/test/scheme.node.ts";
import { HandoffRequestPreference, VoiceDictationPreference } from "../contract.ts";
import { powertoysPlugin } from "../plugin.ts";
import powertoysWeb from "../web.tsx";
import { allowlistPageServices } from "./allowlist-page-services.ts";
import { speechFixture } from "./speech-fixture.ts";
import { tap } from "./touch.node.ts";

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

const siblings = (count: number) =>
	defineFacet((_host, self) => {
		for (const name of ["Sibling one", "Sibling two"].slice(0, count))
			composerPart(self, {
				part: name,
				slot: "controls",
				component: () => <IconButton aria-label={name}>{name.at(-1)}</IconButton>,
			});
	});

function tapControl(element: HTMLElement) {
	const { left, top, width, height } = element.getBoundingClientRect();
	return tap(left + width / 2, top + height / 2);
}

function assertInline(action: HTMLElement, primary: HTMLElement) {
	const box = action.getBoundingClientRect();
	const other = primary.getBoundingClientRect();
	assert.equal(box.width, other.width);
	assert.equal(box.height, other.height);
	assert.ok(box.right <= other.left && box.top === other.top, "same controls row as Send or Stop");
	assert.ok(box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= innerWidth);
	assert.ok(box.top >= 0 && box.bottom <= innerHeight, `control spans ${box.top}–${box.bottom} of ${innerHeight}px`);
}

function assertCaretAtEnd(prompt: HTMLElement) {
	assert.ok(document.activeElement === prompt, "focus returns to the composer");
	const selection = getSelection();
	assert.ok(selection?.isCollapsed && prompt.contains(selection.anchorNode));
	const tail = selection.getRangeAt(0).cloneRange();
	tail.setEnd(prompt, prompt.childNodes.length);
	assert.equal(tail.toString(), "");
}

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
	const Button = part?.slot === "controls" ? part.component : undefined;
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

async function setup(
	enabled: boolean,
	{
		viewport = DESKTOP,
		scheme = "light",
		preceding = 0,
		dictation = false,
		settings = false,
	}: {
		viewport?: ComponentPageOptions["viewport"];
		scheme?: "light" | "dark";
		preceding?: number;
		dictation?: boolean;
		settings?: boolean;
	} = {},
) {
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
			facets: [
				...(preceding ? [{ name: "acme.controls", facet: siblings(preceding) }] : []),
				{ name: "rcarmo.powertoys", facet: powertoysWeb },
			],
			preferences: [
				...(enabled ? [[HandoffRequestPreference, true] as const] : []),
				...(dictation ? [[VoiceDictationPreference, true] as const] : []),
			],
			viewport,
			colorScheme: scheme,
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
		wrongWorkspace = false,
		busy = false,
		probe,
	}: {
		conversation?: typeof ROOT_MAIN;
		shown?: boolean;
		detached?: boolean;
		newSession?: boolean;
		wrongWorkspace?: boolean;
		busy?: boolean;
		probe?: "disabled" | "readonly";
	} = {}) =>
		page.render(
			<>
				{settings ? <Settings /> : null}
				<SessionSideProvider value={detached ? undefined : side}>
					<PaneShown value={shown}>
						{probe ? (
							<StatusProbe disabled={probe === "disabled"} readOnly={probe === "readonly"} />
						) : (
							<Composer
								ref={ref}
								draft={`handoff/${newSession ? "new" : conversation}`}
								where={
									newSession
										? { workspace: session }
										: {
												workspace: wrongWorkspace ? ids.workspace("other-workspace") : session,
												session,
												conversation,
											}
								}
								slots={["controls", "below"]}
								send={async (parts, how) => {
									sent.push({ parts, how });
								}}
								stop={busy ? async () => assert.fail("Unexpected stop") : undefined}
							/>
						)}
					</PaneShown>
				</SessionSideProvider>
			</>,
		);
	const button = (name = label) => page.screen.findByRole<HTMLButtonElement>("button", { name }, { timeout: 4_000 });
	const absent = () => waitFor(() => assert.ok(!page.screen.queryByRole("button", { name: label })));
	return { page, render, button, absent, main, available, me, reader, ref, sent };
}

it("is default off and opt-in is personal, with pending/refused saves and identity gating", async () => {
	const { page, render, button, absent, me, reader, sent } = await setup(false, { settings: true });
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
		{ wrongWorkspace: true },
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
	Object.defineProperty(document, "hidden", { configurable: true, value: true });
	try {
		oldButton.click();
		assert.equal(page.screen.getByRole("textbox", { name: "Message" }).textContent, "");
	} finally {
		Reflect.deleteProperty(document, "hidden");
	}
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
	assertCaretAtEnd(prompt);
	await waitFor(() => assert.equal(action.disabled, true));
	action.click();
	assert.equal(prompt.textContent?.split(request).length, 2);
	assert.equal(sent.length, 0);
	for (const key of ["{Enter}", " "]) {
		await page.user.keyboard("{Control>}z{/Control}");
		await waitFor(() => assert.ok(!prompt.textContent?.includes(request) && !action.disabled));
		assert.match(prompt.textContent ?? "", /Keep this prefix/);
		assert.match(prompt.textContent ?? "", /Alex/);
		await page.user.tab();
		assert.ok(document.activeElement === action);
		await page.user.keyboard(key);
		await waitFor(() => assert.ok(prompt.textContent?.includes(request)));
		assertCaretAtEnd(prompt);
		assert.equal(sent.length, 0);
	}
	await page.user.keyboard("{Backspace}");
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

for (const viewport of [DESKTOP, PHONE])
	for (const scheme of ["light", "dark"] as const) {
		it(`uses a native inline icon at ${viewport.width}px from ${scheme} to the other scheme`, async () => {
			const { page, render, button, sent } = await setup(true, { viewport, scheme });
			render({ busy: true });
			const prompt = await page.screen.findByRole<HTMLElement>("textbox", { name: "Message" });
			const action = await button();
			assert.ok(action.querySelector("svg"));
			assert.equal(action.textContent, "");
			assert.equal(action.type, "button");
			assert.ok(!document.querySelector("[data-composer-below]"));
			assertInline(action, await button("Stop"));
			assert.ok(matchMedia(`(prefers-color-scheme: ${scheme})`).matches);
			const oldColor = getComputedStyle(action).color;
			if (viewport === DESKTOP) {
				await page.user.hover(action);
				assert.equal((await page.screen.findByRole("tooltip")).textContent, label);
				await page.user.hover(prompt);
				await waitFor(() => assert.ok(!page.screen.queryByRole("tooltip")));
			}
			await page.user.type(prompt, "before after");
			await page.user.keyboard("{Control>}{Shift>}{ArrowLeft}{/Shift}{/Control}");
			assert.equal(getSelection()?.toString(), "after");
			const other = scheme === "dark" ? "light" : "dark";
			await changeScheme(other);
			assert.ok(matchMedia(`(prefers-color-scheme: ${other})`).matches);
			await waitFor(() => assert.notEqual(getComputedStyle(action).color, oldColor));
			assert.ok(document.activeElement === prompt);
			assert.equal(prompt.textContent, "before after");
			assert.equal(getSelection()?.toString(), "after");
			assert.ok((await button()) === action);
			assertInline(action, await button("Send"));
			await page.user.tab();
			assert.ok(document.activeElement === action);
			assert.notEqual(getComputedStyle(action).outlineStyle, "none", "native keyboard focus halo");
			const tooltip = await page.screen.findByRole("tooltip");
			assert.equal(tooltip.textContent, label);
			const tip = tooltip.getBoundingClientRect();
			assert.ok(tip.width > 0 && tip.left >= 0 && tip.right <= innerWidth && tip.top >= 0);
			assert.deepEqual(sent, []);
			assert.deepEqual(page.errors, []);
		});
	}

it("uses native More only while the handoff control overflows on a phone", async () => {
	const { page, render, button, sent } = await setup(false, { viewport: PHONE, preceding: 2 });
	render();
	const one = await button("Sibling one");
	const two = await button("Sibling two");
	const send = await button("Send");
	const prompt = await page.screen.findByRole<HTMLElement>("textbox", { name: "Message" });
	const query = (name: string) => page.screen.queryByRole("button", { name });
	await page.loaded();
	assert.equal(query(label), null);
	assert.equal(query("More"), null);
	await page.behavior.setPreference(HandoffRequestPreference, true);
	const more = await button("More");
	const moreBox = more.getBoundingClientRect();
	const sendBox = send.getBoundingClientRect();
	assert.ok(moreBox.right <= sendBox.left && moreBox.top + moreBox.height / 2 === sendBox.top + sendBox.height / 2);
	assert.equal(query(label), null);
	await page.user.type(prompt, "keep this");
	await tapControl(more);
	await tapControl(await button());
	await waitFor(() => assert.equal(query(label), null));
	assert.equal(prompt.innerText, `keep this\n${request}`);
	assertCaretAtEnd(prompt);
	assert.equal(more.getAttribute("aria-expanded"), "false");
	await tapControl(more);
	assert.equal((await button()).disabled, true);
	await page.behavior.setPreference(HandoffRequestPreference, false);
	await waitFor(() => assert.ok(!more.isConnected));
	assert.equal(query(label), null);
	assert.equal(query("More"), null);
	assert.ok(query("Sibling one") === one && query("Sibling two") === two);
	assert.deepEqual(sent, []);
	assert.deepEqual(page.errors, []);
});

it("keeps inline phone dictation active when enabling handoff adds More", async () => {
	const engines = speechFixture("prefixed");
	const { page, render, button, sent } = await setup(false, { viewport: PHONE, preceding: 1, dictation: true });
	render();
	const mic = await button("Dictate");
	const send = await button("Send");
	assertInline(mic, send);
	assert.equal(page.screen.queryByRole("button", { name: "More" }), null);
	await tapControl(mic);
	const speech = engines.at(-1);
	assert.ok(speech);
	speech.onstart?.();
	await page.screen.findByText("Listening. Press to stop dictation.", { selector: "output" });
	await page.behavior.setPreference(HandoffRequestPreference, true);
	await button("More");
	assert.equal(page.screen.queryByRole("button", { name: label }), null);
	assert.ok((await button("Dictate")) === mic);
	await waitFor(() => assertInline(mic, send));
	assert.equal(speech.aborts, 0);
	speech.emit("still listening");
	const prompt = await page.screen.findByRole("textbox", { name: "Message" });
	await waitFor(() => assert.equal(prompt.textContent, "still listening"));
	await page.behavior.setPreference(VoiceDictationPreference, false);
	assertInline(await button(), send);
	await page.behavior.setPreference(VoiceDictationPreference, true);
	await button("More");
	assertInline(await button("Dictate"), send);
	assert.equal(page.screen.queryByRole("button", { name: label }), null);
	assert.deepEqual(sent, []);
	assert.deepEqual(page.errors, []);
});
