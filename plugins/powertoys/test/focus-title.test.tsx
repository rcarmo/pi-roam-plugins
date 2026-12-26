import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import {
	ComposerResizePreference,
	FocusTitlePreference,
	PaneControlsPreference,
	SystemMetersPreference,
	TerminalDropPastePreference,
} from "../contract.ts";
import { followDocumentTitle } from "../title.ts";
import powertoysWeb, { PowertoysHold } from "../web.tsx";
import { allowlistPageServices } from "./allowlist-page-services.ts";

it("does not feed a generated tab title back into the next page hold while session facts load", async () => {
	const saved = document.title;
	const page = await pageStandIns(
		{
			tree: { workspace: ids.workspace("pi"), kind: ids.kind("pi.things.pi"), name: "Root" },
			preferences: [
				[FocusTitlePreference, true],
				[PaneControlsPreference, false],
				[SystemMetersPreference, false],
				[ComposerResizePreference, false],
				[TerminalDropPastePreference, false],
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
				"files",
			],
			facets: [{ name: "rcarmo.powertoys", facet: powertoysWeb }],
			address: "/",
			serve: [allowlistPageServices([])],
		},
		context,
	);
	const screen = document.body.appendChild(document.createElement("main"));
	try {
		document.title = "Pi Roam";
		screen.innerHTML = `<div data-pane-tabs data-focused><span data-pane-tab="transcript" data-active><span data-pane-title>Chat</span></span></div>`;
		const draw = async (count: number) => {
			page.render(
				<>
					<span data-holds={count} />
					{["first", "second", "third"].slice(0, count).map((id) => (
						<PowertoysHold key={id} />
					))}
				</>,
			);
			await waitFor(() => assert.ok(document.querySelector(`[data-holds="${count}"]`)));
		};
		await draw(0);
		await waitFor(() => assert.equal(document.title, "Chat - Pi Roam"));
		await draw(3);
		assert.equal(document.title, "Chat - Pi Roam");
		screen.querySelector("[data-pane-title]")!.textContent = "Files";
		await waitFor(() => assert.equal(document.title, "Files - Pi Roam"));
		const session = screen.appendChild(document.createElement("span"));
		session.setAttribute("data-coding-title", "session");
		session.textContent = "Chat Chat";
		await waitFor(() => assert.equal(document.title, "Chat Chat - Files"));
		await draw(0);
		assert.equal(document.title, "Chat Chat - Files");
		session.remove();
		await waitFor(() => assert.equal(document.title, "Files - Pi Roam"));
		screen.remove();
		await waitFor(() => assert.equal(document.title, "Pi Roam"));
	} finally {
		screen.remove();
		await page.close(context);
		document.title = saved;
	}
});

it("hands the original title to a reloaded bundle and restores it when the last writer leaves", async () => {
	const replacement = (await import(
		new URL("../title.ts?replacement", import.meta.url).href
	)) as typeof import("../title.ts");
	const doc = document.implementation.createHTMLDocument("My workspace");
	const changes: string[] = [];
	const writer = (pane: string) => (original: string) => {
		changes.push(`start ${pane}`);
		doc.title = `${pane} - ${original}`;
		return () => {
			changes.push(`stop ${pane}`);
		};
	};
	const leave = followDocumentTitle(doc, writer("Chat"));
	const cancel = followDocumentTitle(doc, writer("Unused"));
	const finish = replacement.followDocumentTitle(doc, writer("Files"));
	cancel();
	assert.equal(doc.title, "Chat - My workspace");
	leave();
	assert.equal(doc.title, "Files - My workspace");
	finish();
	assert.equal(doc.title, "My workspace");
	assert.deepEqual(changes, ["start Chat", "stop Chat", "start Files", "stop Files"]);
	doc.title = "New host title";
	const again = followDocumentTitle(doc, writer("Chat"));
	assert.equal(doc.title, "Chat - New host title");
	again();
	assert.equal(doc.title, "New host title");
});
