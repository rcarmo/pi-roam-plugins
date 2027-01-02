import assert from "node:assert/strict";
import type { ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { changeScheme } from "./scheme.node.ts";

/** Tests controls in an existing fixture, without inspecting the host control's internal DOM. */
export async function checkPaneChrome(
	page: Pick<ComponentPage, "setViewport">,
	toolbar: Element,
	orderedControls: readonly HTMLElement[],
) {
	assert.ok(orderedControls.length > 0);
	const focus = orderedControls.at(-1)!;
	const previous = document.activeElement;
	focus.focus({ preventScroll: true });
	for (const width of [390, 950]) {
		await page.setViewport({ width, height: 850, phone: width === 390 });
		for (const scheme of ["light", "dark"] as const) {
			await changeScheme(scheme);
			await new Promise<void>((done) => requestAnimationFrame(() => done()));
			assert.ok(matchMedia(`(prefers-color-scheme: ${scheme})`).matches);
			assert.ok(document.activeElement === focus, `toolbar focus at ${width}px in ${scheme}`);
			const bounds = toolbar.getBoundingClientRect();
			assert.ok(toolbar.scrollWidth <= toolbar.clientWidth + 1, `toolbar fits at ${width}px in ${scheme}`);
			let before: DOMRect | undefined;
			for (const [index, control] of orderedControls.entries()) {
				assert.ok(toolbar.contains(control), "the same control is still in the toolbar");
				if (index > 0) {
					assert.ok(
						orderedControls[index - 1]!.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING,
					);
				}
				const rect = control.getBoundingClientRect();
				assert.ok(rect.width > 0 && rect.height > 0);
				assert.ok(rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1, "control fits horizontally");
				assert.ok(rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1, "control fits vertically");
				if (before) {
					assert.ok(
						rect.top >= before.bottom - 1 || rect.left >= before.right - 1,
						"controls follow visual order",
					);
				}
				before = rect;
			}
		}
	}
	if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
}
