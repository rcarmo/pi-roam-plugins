import assert from "node:assert/strict";
import { test } from "node:test";
import { latestDocumentPreference, resolveDocumentView } from "../preference.ts";
import { documentPropertyChange, propertyPrefixOf } from "../property-change.ts";

test("resolves auto, explicit providers and disabled providers without mutating the choice", () => {
	assert.equal(resolveDocumentView("auto", new Set(["editor", "flint"])), "editor");
	assert.equal(resolveDocumentView("auto", new Set(["flint"])), "builtin");
	assert.equal(resolveDocumentView("flint", new Set(["editor", "flint"])), "flint");
	assert.equal(resolveDocumentView("editor", new Set(["flint"])), "builtin");
	assert.equal(resolveDocumentView("builtin", new Set(["editor"])), "builtin");
	const editor = { choice: "flint", generation: 1 } as const;
	const flint = { choice: "editor", generation: 1 } as const;
	assert.equal(latestDocumentPreference(editor, flint), editor);
	assert.equal(latestDocumentPreference(editor, { ...flint, generation: 2 }).choice, "editor");
});

test("property edits affect only the latest YAML prefix, reject stale forms and preserve surrogate pairs", () => {
	const before = "---\ntitle: '🚀'\n---\n\nInitial body\n";
	const prefix = propertyPrefixOf(before);
	const edit = { type: "set", key: "title", value: "🚁" } as const;
	const concurrent = before.replace("Initial", "Concurrent");
	const result = documentPropertyChange(concurrent, prefix, edit);
	assert.deepEqual(result, { kind: "change", changes: { from: 12, to: 14, insert: "🚁" } });
	assert.equal(documentPropertyChange(before.replace("🚀", "other"), prefix, edit).kind, "stale");
	const add = documentPropertyChange(concurrent.slice(prefix.length), "", {
		type: "add",
		key: "title",
		kind: "text",
		value: "Plan",
	});
	assert.equal(add.kind, "change");
	if (add.kind === "change") assert.deepEqual(add.changes, { from: 0, to: 0, insert: "---\ntitle: Plan\n---\n\n" });
});
