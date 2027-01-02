import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { assertPuckCoverage, elyxFrames } from "../../../scripts/lib/puck-inventory.ts";
import { Operations } from "../contract.ts";
import { renderHtml, snapshotEntries } from "../export.ts";
import { apply, decode, emptyDesign, encode, findNode, MAX_OPS } from "../model.ts";
import { RECIPE_IDS, type RecipeId, recipeOperations, recipeTitle } from "../recipes.ts";
import { recordTimeline, stepTimeline } from "../timeline.ts";

it("keeps every shared runtime source and Elyx control classified in the catalogue", async () => {
	await assertPuckCoverage(fileURLToPath(new URL("../../../", import.meta.url)), RECIPE_IDS);
});

for (const recipe of RECIPE_IDS) {
	it(`${recipe} expands to a bounded editable design, keeps independent children, and has offline HTML`, () => {
		const board = "board-1",
			id = "recipe";
		const operations = recipeOperations(recipe, { board, id, x: 24, y: 24 });
		assert.deepEqual(operations, recipeOperations(recipe, { board, id, x: 24, y: 24 }));
		assert.ok(operations.length >= 2 && operations.length <= MAX_OPS);
		assert.equal(checkValue(Operations, operations), undefined);
		const blank = emptyDesign("Recipe test");
		const initial = apply(blank, operations);
		const from = { design: blank, selection: { items: [{ board }] } };
		const inserted = { design: initial, selection: { items: [{ board, node: id }] } };
		const timeline = recordTimeline({ all: [from], at: 0 }, from, inserted);
		const undoInsert = stepTimeline(timeline, -1)!;
		assert.deepEqual(undoInsert.frame, from);
		assert.deepEqual(stepTimeline(undoInsert.timeline, 1)?.frame, inserted);
		const child = operations[1]!.id;
		const edited = apply(initial, [
			{ op: "set", board, node: child, patch: { name: "Independent edit", hidden: true } },
			{ op: "duplicate", board, node: id, id: "copy" },
		]);
		const copied = { design: edited, selection: { items: [{ board, node: "copy" }] } };
		const history = recordTimeline(timeline, inserted, copied);
		const undoCopy = stepTimeline(history, -1)!;
		assert.deepEqual(undoCopy.frame, inserted);
		assert.deepEqual(stepTimeline(undoCopy.timeline, 1)?.frame, copied);
		const reopened = decode(encode(edited));
		assert.equal(findNode(reopened.artboards[0]!, child).node.props.name, "Independent edit");
		assert.equal(findNode(initial.artboards[0]!, child).node.props.hidden, undefined);
		assert.equal(snapshotEntries(reopened, board, id).length, operations.length);
		assert.equal(snapshotEntries(reopened, board, "copy").length, operations.length);
		const html = renderHtml(reopened);
		assert.match(html, /default-src 'none'/);
		assert.doesNotMatch(html, /<script|<form|<iframe|<link|<img[^>]+src="https?:/);
		assert.doesNotMatch(html, new RegExp(`data-puck-node="${child}"`), "hidden content stays out of export");
	});
}

it("does not generate a child ID equal to the longest valid root ID", () => {
	const id = `${"a".repeat(62)}-1`;
	const operations = recipeOperations("metricGrid", { board: "board-1", id });
	assert.equal(new Set(operations.map((entry) => entry.id)).size, operations.length);
	assert.doesNotThrow(() => apply(emptyDesign("Long root ID"), operations));
});

it("keeps independently editable actions, values, and repeated rows in shared-control recipes", () => {
	const examples = {
		modelOrder: { Rank: 3, "Move model up": 3, "Move model down": 3, "Provider and hints": 3, "Order chip": 3 },
		transferPicker: {
			Available: 1,
			Allowed: 1,
			"Result count": 2,
			"Search text": 2,
			"Select visible": 2,
			"Add selected": 1,
			"Remove selected": 1,
		},
		thingEditorPicker: { "Selected value": 1, "Make Thing": 1 },
		refreshMinutes: {
			"Minutes value": 1,
			"Increase minutes": 1,
			"Decrease minutes": 1,
			Help: 1,
			"Validation message": 1,
		},
		freshness: { "Time since update": 1, "Exact time tooltip": 1, "Stale dot": 1 },
		resourceCard: { "Resource name": 1, "Link status": 1, "Refresh resource": 2, "Trend data": 1, Reading: 1 },
		sparklineInspector: {
			"Trend data": 1,
			Crosshair: 1,
			"Inspected point": 1,
			"Sample time": 1,
			"Sample reading": 1,
		},
		codeMirrorSource: { "Line number": 3, "Source text": 3 },
		documentViewPreference: {
			"Selected value": 1,
			"Automatic option": 1,
			"Built-in option": 1,
			"Editor option": 1,
			"Flint option": 1,
		},
		systemMapWidget: {
			"Example system": 1,
			"Focus loop": 1,
			"Open map spec": 1,
			"Copy SVG": 1,
			"Format JSON": 1,
			"Spec source": 1,
			"Send map selection": 1,
		},
		shortcutReference: { "Close shortcuts": 1, "Action label": 2, "Shortcut key": 2, "Shortcut note": 1 },
		sendRecipient: { "Search sessions": 1, "Session picker": 1, "Conversation picker": 1 },
	} satisfies Partial<Record<RecipeId, Record<string, number>>>;
	for (const [recipe, required] of Object.entries(examples)) {
		const operations = recipeOperations(recipe as RecipeId, { board: "board-1", id: "fixture" });
		for (const [part, count] of Object.entries(required)) {
			const selected = operations.filter(({ patch }) => patch?.name === part);
			assert.equal(selected.length, count, `${recipe} · ${part}`);
			assert.equal(new Set(selected.map(({ id }) => id)).size, count);
		}
	}
});

it("does not silently skip unfamiliar top-level Elyx declarations", () => {
	assert.deepEqual(
		elyxFrames(
			'import "a.elyx" as a\n// export ignored = frame {\nexport kept = frame { text: "https://example.test/{" }',
			true,
		),
		["kept"],
	);
	assert.throws(() => elyxFrames("export first = frame {} export second = shape {}", true), /Unclassified/);
	assert.throws(() => elyxFrames("export first = frame {}\nexport broken = frame {", true), /unbalanced/i);
});

it("keeps every recipe child inside its selected-root export bounds, including borders", () => {
	for (const recipe of RECIPE_IDS) {
		const board = "board-1";
		const design = apply(emptyDesign("Flow budget"), recipeOperations(recipe, { board, id: "fixture" }));
		function check({ props }: (typeof design.artboards)[number]["data"]["content"][number]) {
			const children = props.children ?? [];
			const border = props.border ? (props.borderWidth ?? 1) : 0;
			const inset = ((props.padding ?? 0) + border) * 2;
			if (children.length && (props.layout === "row" || props.layout === "column")) {
				const row = props.layout === "row";
				const main = row ? "width" : "height";
				const cross = row ? "height" : "width";
				const padding = inset;
				const required =
					children.reduce((size, child) => size + child.props[main], padding) +
					(props.gap ?? 0) * (children.length - 1);
				assert.ok(
					required <= props[main],
					`${recipe}/${props.name} needs ${required}px ${main}; has ${props[main]}px`,
				);
				for (const child of children)
					assert.ok(
						child.props[cross] + padding <= props[cross],
						`${recipe}/${props.name} overflows ${cross}: ${child.props.name}`,
					);
			}
			if ((props.layout ?? "free") === "free")
				for (const { props: child } of children) {
					assert.ok(
						child.x >= 0 && child.x + child.width <= props.width - 2 * border,
						`${recipe}/${props.name} crops ${child.name} horizontally`,
					);
					assert.ok(
						child.y >= 0 && child.y + child.height <= props.height - 2 * border,
						`${recipe}/${props.name} crops ${child.name} vertically`,
					);
				}
			if (children.length && props.layout === "grid") {
				const columns = props.columns ?? 2;
				const gap = props.gap ?? 0;
				const width = (props.width - inset - gap * (columns - 1)) / columns;
				assert.ok(
					children.every(({ props: child }) => child.width <= width),
					`${recipe}/${props.name} overflows a grid track`,
				);
				let height = inset;
				for (let start = 0; start < children.length; start += columns)
					height +=
						(start ? gap : 0) +
						Math.max(...children.slice(start, start + columns).map(({ props: child }) => child.height));
				assert.ok(height <= props.height, `${recipe}/${props.name} overflows the grid vertically`);
			}
			children.forEach(check);
		}
		design.artboards[0]!.data.content.forEach(check);
	}
});

it("gives field kinds separate artwork and the palette unambiguous titles", () => {
	const operations = recipeOperations("frontmatterFieldIcons", { board: "board-1", id: "icons" });
	const marks = operations.filter(({ block }) => block === "Svg");
	assert.deepEqual(
		marks.map(({ patch }) => patch?.name),
		[
			"Text field icon",
			"Tags field icon",
			"List field icon",
			"Date field icon",
			"Date and time field icon",
			"Checkbox field icon",
			"Number field icon",
			"Link field icon",
		],
	);
	assert.equal(new Set(marks.map(({ patch }) => patch?.svg)).size, 8);
	assert.equal(new Set(RECIPE_IDS.map(recipeTitle)).size, RECIPE_IDS.length);
	assert.match(recipeTitle("thingTabLabel"), /Thing tab label/);
	assert.match(recipeTitle("workspaceMachinePicker"), /machine picker/);
});
