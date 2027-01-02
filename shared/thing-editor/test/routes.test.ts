import assert from "node:assert/strict";
import { test } from "node:test";
import type { ThingId } from "@earendil-works/pi-roam/v1";
import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import { drawioRoute } from "../../../plugins/drawio/contract.web.ts";
import { editorPaneRoute, encodeShowPartSpot } from "../../../plugins/editor/contract.web.ts";
import { encodeFlintSpot, flintPaneRoute } from "../../../plugins/flint/contract.web.ts";
import { encodeKanbanShowSpot, kanbanPaneRoute } from "../../../plugins/kanban/contract.web.ts";
import { encodeMindmapShowSpot, mindmapPaneRoute } from "../../../plugins/mindmap/contract.web.ts";
import { encodeThingSpot } from "../target.ts";

// The host sees an erased route and calls format with the string sent by Shows.
function roundTrip<T>(route: RouteShape<T>, spot: NoInfer<T>, wire: string) {
	assert.deepEqual(route.parse(route.format(spot)), { value: spot, inner: [] });
	assert.deepEqual(route.parse(route.format(wire as T)), { value: spot, inner: [] });
	assert.deepEqual(route.parse(route.format("" as T)), { value: undefined, inner: [] });
}

test("all editor panes accept both UI spots and agent Shows strings", () => {
	const thing = { kind: "thing", thing: "fixture:diagram/100%" as ThingId } as const;
	const wire = encodeThingSpot(thing);
	const machine = "dev-host";
	for (const route of [editorPaneRoute, flintPaneRoute, mindmapPaneRoute, kanbanPaneRoute, drawioRoute]) {
		roundTrip(route as RouteShape<unknown>, thing, wire);
		assert.throws(() => (route as RouteShape<unknown>).format("thing~%ZZ"), /Invalid Thing pane route/);
	}
	const text = { machine, path: "/workspace/a space: b.md", line: 42 } as Parameters<typeof encodeShowPartSpot>[0];
	const map = { machine, path: "/workspace/map.mindmap.yaml" } as Parameters<typeof encodeMindmapShowSpot>[0];
	const board = { machine, path: "/workspace/board.kanban.md" } as Parameters<typeof encodeKanbanShowSpot>[0];
	const diagram = { machine, path: "/workspace/a space: b.drawio" } as Exclude<
		Parameters<typeof drawioRoute.format>[0],
		undefined
	>;
	roundTrip(editorPaneRoute, text, encodeShowPartSpot(text));
	roundTrip(flintPaneRoute, text, encodeFlintSpot(text));
	roundTrip(mindmapPaneRoute, map, encodeMindmapShowSpot(map));
	roundTrip(kanbanPaneRoute, board, encodeKanbanShowSpot(board));
	roundTrip(drawioRoute, diagram, `${machine}:/workspace/a space: b.drawio`);
});
