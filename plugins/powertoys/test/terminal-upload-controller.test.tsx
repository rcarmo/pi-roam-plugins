import assert from "node:assert/strict";
import { it } from "node:test";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { fireEvent, waitFor } from "@testing-library/dom";
import { mountTerminalDropPasteController } from "../terminal-upload.ts";

const session = ids.session("terminal-session");
const machine = ids.thing("terminal-machine", Machine);
const file = new File(["fixture"], "fixture.txt", { type: "text/plain" });

function fixture(t: { after: (fn: () => void) => void }, state = "connected", attached = true) {
	const root = document.createElement("div");
	root.innerHTML = `<section data-terminals-pane><div data-terminal="terminal-a" data-terminal-state="${state}"><textarea data-terminal-input></textarea></div></section>`;
	if (attached) root.setAttribute("data-coding-session", session);
	document.body.append(root);
	t.after(() => root.remove());
	const term = root.querySelector<HTMLElement>("[data-terminal]")!;
	const field = root.querySelector<HTMLTextAreaElement>("textarea")!;
	return { root, term, field };
}

const labels = {
	machineFor: () => machine,
	unknownTarget: "Upload through Files on the intended machine.",
	inactiveTarget: "Open a running terminal.",
	targetChanged: "Terminal target changed. No paths were inserted.",
	errorText: String,
};

it("cancels file drops on an ended or unattached terminal without selecting another session", (t) => {
	const ended = fixture(t, "ended");
	const unattached = fixture(t, "connected", false);
	for (const [view, message] of [
		[ended, labels.inactiveTarget],
		[unattached, labels.unknownTarget],
	] as const) {
		t.after(
			mountTerminalDropPasteController(
				view.root,
				{
					upload: async () => assert.fail("must not upload"),
				},
				labels,
			),
		);
		assert.equal(fireEvent.drop(view.field, { dataTransfer: { files: [file], types: ["Files"] } }), false);
		assert.equal(view.term.querySelector('[role="alert"]')?.textContent, message);
		assert.equal(view.field.value, "");
	}
});

it("does not start an upload if the bound machine becomes ambiguous while preparing a paste", async (t) => {
	const { root, field } = fixture(t);
	let available = true;
	t.after(
		mountTerminalDropPasteController(
			root,
			{
				upload: async () => assert.fail("must not upload"),
			},
			{ ...labels, machineFor: () => (available ? machine : undefined) },
		),
	);
	const pasted = new File(["fixture"], "paste.txt");
	const read = Promise.withResolvers<ArrayBuffer>();
	Object.defineProperty(pasted, "arrayBuffer", { value: () => read.promise });
	assert.equal(fireEvent.paste(field, { clipboardData: { files: [pasted], getData: () => "" } }), false);
	available = false;
	read.resolve(new ArrayBuffer(1));
	await waitFor(() => assert.equal(root.querySelector('[role="alert"]')?.textContent, labels.targetChanged));
	assert.equal(field.value, "");
});

it("does not insert or move focus if the terminal ends or is replaced before the upload resolves", async (t) => {
	for (const change of ["end", "replace"]) {
		const { root, term, field } = fixture(t);
		const otherInput = document.createElement("textarea");
		root.append(otherInput);
		const started = Promise.withResolvers<void>();
		const ready = Promise.withResolvers<{ machine: typeof machine; quotedText: string; paths: string[] }>();
		t.after(
			mountTerminalDropPasteController(
				root,
				{
					upload: (args) => {
						assert.equal(args.session, session);
						assert.equal(args.machine, machine);
						started.resolve();
						return ready.promise;
					},
				},
				labels,
			),
		);
		assert.equal(fireEvent.drop(term, { dataTransfer: { files: [file] } }), false);
		await started.promise;
		const replacement = field.cloneNode() as HTMLTextAreaElement;
		if (change === "end") term.setAttribute("data-terminal-state", "ended");
		else field.replaceWith(replacement);
		otherInput.focus();
		ready.resolve({ machine, paths: ["fixture"], quotedText: "fixture" });
		await waitFor(() => assert.equal(root.querySelector('[role="alert"]')?.textContent, labels.targetChanged));
		assert.equal(field.value, "");
		assert.equal(replacement.value, "");
		assert.ok(document.activeElement === otherInput, "upload does not steal focus");
	}
});
