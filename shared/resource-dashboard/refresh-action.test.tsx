// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { useState } from "react";
import { checkPaneChrome } from "../test/pane-chrome.ts";
import { RefreshAction } from "./refresh-action.tsx";

it("keeps the refresh button, accessible name and keyboard focus while progress and guards change", async () => {
	const page = await componentPage({ colorScheme: "light" });
	let update: (state: { busy?: boolean; showProgress?: boolean; disabled?: boolean }) => void = () => {};
	let calls = 0;
	let button: HTMLButtonElement | null = null;
	function Toolbar() {
		const [state, setState] = useState({});
		update = setState;
		return (
			<header>
				<RefreshAction
					{...state}
					className="refresh-test"
					data={{ "data-fixture-refresh": "" }}
					label="Refresh samples"
					onClick={() => {
						calls++;
						setState({ busy: true });
					}}
					ref={(element) => {
						button = element;
					}}
					tooltip="Read new samples"
				/>
			</header>
		);
	}
	await page.render(<Toolbar />);
	const refresh = await page.screen.findByRole("button", { name: "Refresh samples" });
	assert.ok(button === refresh);
	assert.ok(refresh.classList.contains("refresh-test"));
	assert.ok(refresh.hasAttribute("data-fixture-refresh"));
	await page.user.tab();
	assert.ok(document.activeElement === refresh);
	await page.screen.findByRole("tooltip", { name: "Read new samples" });
	await page.user.keyboard("{Enter}");
	await waitFor(() => assert.equal(refresh.getAttribute("aria-busy"), "true"));
	assert.equal(refresh.getAttribute("aria-disabled"), "true");
	assert.ok(refresh.querySelector("[data-working]"));
	await checkPaneChrome(page, refresh.closest("header")!, [refresh]);
	await page.user.keyboard("{Enter}");
	assert.equal(calls, 1);
	update({ busy: true, showProgress: false });
	await waitFor(() => assert.ok(!refresh.querySelector("[data-working]")));
	assert.equal(refresh.getAttribute("aria-disabled"), "true");
	update({ showProgress: true });
	await waitFor(() => assert.ok(refresh.querySelector("[data-working]")));
	assert.equal(refresh.getAttribute("aria-busy"), null);
	assert.notEqual(refresh.getAttribute("aria-disabled"), "true");
	update({ disabled: true });
	await waitFor(() => assert.equal(refresh.getAttribute("aria-disabled"), "true"));
	assert.ok(!refresh.querySelector("[data-working]"));
	assert.ok(document.activeElement === refresh);
	assert.ok(page.screen.getByRole("button", { name: "Refresh samples" }) === refresh);
	assert.deepEqual(page.errors, []);
});
