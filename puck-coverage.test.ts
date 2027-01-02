import { test } from "bun:test";
import { RECIPE_IDS } from "./plugins/puck/recipes.ts";
import { assertPuckCoverage } from "./scripts/lib/puck-inventory.ts";

test("accounts for every shared runtime source, public visual and Elyx design in the editable Puck catalogue", async () => {
	await assertPuckCoverage(import.meta.dir, RECIPE_IDS);
});
