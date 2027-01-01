import assert from "node:assert/strict";
import { test } from "node:test";
import { latestDocumentPreference, resolveDocumentView } from "../preference.ts";
import { documentPropertyChange, documentPropertyIssue, propertyPrefixOf } from "../property-change.ts";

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

test("blocks an open property draft after a remote rename, deletion, or loss of Write", () => {
	const original = "---\ntitle: Workshop\n---\n\nAgenda";
	const prefix = propertyPrefixOf(original);
	const edit = { type: "set", key: "title", value: "Private draft" } as const;
	const rename = original.replace("title:", "heading:");
	const deleted = original.replace("title: Workshop\n", "");
	const withoutFrontmatter = original.slice(prefix.length);
	for (const current of [rename, deleted, withoutFrontmatter]) {
		assert.equal(documentPropertyIssue(current, prefix, true), "stale");
		assert.deepEqual(documentPropertyChange(current, prefix, edit), { kind: "stale" });
	}
	assert.equal(documentPropertyIssue(original, prefix, false), "read-only");
	assert.equal(documentPropertyIssue(rename, prefix, false), "read-only");
	assert.equal(documentPropertyIssue(original, prefix, true), undefined);
	assert.equal(documentPropertyIssue(original.replace("Agenda", "Remote agenda"), prefix, true), undefined);
});
