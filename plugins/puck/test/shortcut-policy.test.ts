import assert from "node:assert/strict";
import { it } from "node:test";
import { JSDOM } from "jsdom";
import { acceptsPuckQuestion, blockedInputPath, shortcutReferenceGroups } from "../shortcut-policy.ts";

it("gives visible focused local content help only after Pi declines the key or pending chord", () => {
	const event = {
		key: "?",
		ctrlKey: false,
		metaKey: false,
		altKey: false,
		repeat: false,
		isComposing: false,
		keyCode: 191,
		defaultPrevented: false,
	};
	const context = { shown: true, focused: true, localSurface: true, hostTakes: false, path: [] };
	assert.equal(acceptsPuckQuestion(event, context), true);
	for (const excluded of [{ shown: false }, { focused: false }, { localSurface: false }, { hostTakes: true }])
		assert.equal(acceptsPuckQuestion(event, { ...context, ...excluded }), false);
	for (const excluded of [
		{ ctrlKey: true },
		{ metaKey: true },
		{ altKey: true },
		{ repeat: true },
		{ isComposing: true },
		{ keyCode: 229 },
		{ defaultPrevented: true },
	])
		assert.equal(acceptsPuckQuestion({ ...event, ...excluded }, context), false);
});

it("protects text and terminal focus, including paths retargeted across an embedded surface", () => {
	const dom = new JSDOM(
		'<main><input><div class="xterm"><span>Terminal cursor</span></div><div class="cm-editor"><span>Source line</span></div><iframe></iframe><section role="dialog"><span>Help</span></section><div id="host"></div></main>',
	);
	try {
		const doc = dom.window.document;
		const shadow = doc.querySelector("#host")!.attachShadow({ mode: "open" });
		const edit = doc.createElement("div");
		edit.setAttribute("contenteditable", "true");
		shadow.append(edit);
		for (const selector of ["input", ".xterm span", ".cm-editor span", "iframe", "section span"]) {
			const blocked = blockedInputPath([doc.querySelector(selector)!]);
			assert.equal(blocked, true, selector);
		}
		assert.equal(blockedInputPath([edit, shadow, shadow.host]), true);
		const blockedMain = blockedInputPath([doc.querySelector("main")!]);
		assert.equal(blockedMain, false);
	} finally {
		dom.window.close();
	}
});

it("only lists changing commands for writable designs; Preview omits editing and local canvas keys", () => {
	assert.deepEqual(shortcutReferenceGroups(false, false), { view: true, save: false, edit: false });
	assert.deepEqual(shortcutReferenceGroups(false, true), { view: false, save: false, edit: false });
	assert.deepEqual(shortcutReferenceGroups(true, true), { view: false, save: true, edit: false });
	assert.deepEqual(shortcutReferenceGroups(true, false), { view: true, save: true, edit: true });
});
