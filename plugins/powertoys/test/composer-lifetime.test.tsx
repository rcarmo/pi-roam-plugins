import assert from "node:assert/strict";
import { it } from "node:test";
import { fireEvent } from "@testing-library/dom";
import { COMPOSER_HEIGHT_STORAGE_KEY, mountComposerResizeController } from "../resize.ts";

const handleSelector = "[data-powertoys-composer-handle]";
const labels = { label: "Resize", hint: "Drag" };

it("releases removed composers without waiting for another resize, but preserves handles on moves", async (t) => {
	const root = document.body.appendChild(document.createElement("div"));
	const other = root.appendChild(document.createElement("div"));
	const stop = mountComposerResizeController(root, labels);
	t.after(() => {
		stop();
		root.remove();
		localStorage.removeItem(COMPOSER_HEIGHT_STORAGE_KEY);
	});
	const pane = document.createElement("section");
	const field = pane.appendChild(document.createElement("div"));
	field.dataset.composerField = "";
	for (let i = 0; i < 10; i++) {
		root.append(pane);
		await Promise.resolve();
		const handle = field.querySelector<HTMLElement>(handleSelector);
		assert.ok(handle);
		other.append(pane);
		await Promise.resolve();
		assert.ok(field.querySelector(handleSelector) === handle);
		assert.equal(field.querySelectorAll(handleSelector).length, 1);
		if (i === 0) fireEvent.keyDown(handle, { key: "ArrowUp" });
		const stored = localStorage.getItem(COMPOSER_HEIGHT_STORAGE_KEY);
		assert.ok(stored);
		assert.equal(field.style.getPropertyValue("--powertoys-composer-height"), `${stored}px`);
		pane.remove();
		await Promise.resolve();
		assert.ok(!field.querySelector(handleSelector), "the detached pane no longer owns a resize handle");
		assert.equal(field.style.getPropertyValue("--powertoys-composer-height"), "");
		fireEvent.keyDown(handle, { key: "Home" });
		assert.equal(localStorage.getItem(COMPOSER_HEIGHT_STORAGE_KEY), stored, "old listeners are gone");
	}
});

it("ends a drag when its composer disappears without losing the next composer's controls", async (t) => {
	const root = document.body.appendChild(document.createElement("div"));
	root.innerHTML = "<div data-composer-field></div><div data-composer-field></div>";
	const stop = mountComposerResizeController(root, labels);
	t.after(() => {
		stop();
		root.remove();
		localStorage.removeItem(COMPOSER_HEIGHT_STORAGE_KEY);
	});
	const first = root.firstElementChild!;
	const second = root.lastElementChild!;
	fireEvent.mouseDown(first.querySelector(handleSelector)!, { button: 0, clientY: 300 });
	fireEvent.mouseMove(document, { clientY: 270 });
	assert.equal(document.body.style.cursor, "row-resize");
	first.remove();
	await Promise.resolve();
	assert.equal(document.body.style.cursor, "");
	assert.equal(document.body.style.userSelect, "");
	const height = second.getAttribute("style");
	fireEvent.mouseMove(document, { clientY: 90 });
	assert.equal(second.getAttribute("style"), height);
	fireEvent.keyDown(second.querySelector(handleSelector)!, { key: "ArrowUp" });
	assert.notEqual(second.getAttribute("style"), height);
});
