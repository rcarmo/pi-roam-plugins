// catalogue-test: preferences
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { waitFor } from "@testing-library/dom";
import { fixturePage } from "../../../shared/test/component.ts";
import {
	ComposerResizePreference,
	FocusTitlePreference,
	PaneControlsPreference,
	SystemMetersPreference,
	TerminalDropPastePreference,
} from "../contract.ts";
import { followDocumentTitle, workingTitleFrame } from "../title.ts";
import powertoysWeb, { PowertoysHold } from "../web.tsx";
import { allowlistPageServices } from "./allowlist-page-services.ts";

it("does not feed a generated tab title back into the next page hold while session facts load", async () => {
	const saved = document.title;
	const page = await fixturePage(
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
		const mark = screen.appendChild(document.createElement("span"));
		mark.dataset.codingTitleMark = "working";
		await waitFor(() => assert.equal(document.title, `${workingTitleFrame(0)} Chat Chat - Files`));
		await waitFor(() => assert.equal(document.title, `${workingTitleFrame(1)} Chat Chat - Files`), { timeout: 1500 });
		mark.dataset.codingTitleMark = "idle";
		await waitFor(() => assert.equal(document.title, "Chat Chat - Files"));
		mark.remove();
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
	// The suffix makes the browser bundler include a second instance of the production module.
	// @ts-expect-error TypeScript does not resolve the bundler suffix.
	const replacement: typeof import("../title.ts") = await import("../title.ts?replacement");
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

it("uses six distinct four-dot frames for the working title", () => {
	const frames = Array.from({ length: 6 }, (_, index) => workingTitleFrame(index));
	assert.deepEqual(frames, ["⠧", "⠏", "⠛", "⠹", "⠼", "⠶"]);
	for (const frame of frames) {
		const bits = frame.codePointAt(0)! - 0x2800;
		assert.equal(bits.toString(2).replaceAll("0", "").length, 4);
		assert.ok(bits < 64);
	}
	assert.equal(workingTitleFrame(6), frames[0]);
});
