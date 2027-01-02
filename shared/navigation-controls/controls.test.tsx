// roam-test: server shared/navigation-controls/test/controls.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { useState } from "react";
import { OverviewMap } from "./overview-map.tsx";
import { changeScheme, overviewMouse } from "./test/controls.node.ts";
import { ZoomStrip } from "./zoom-strip.tsx";

it("uses a controlled strip without a camera and preserves focus on live scheme changes", async () => {
	const page = await componentPage({ colorScheme: "light", viewport: { width: 900, height: 600, phone: false } });
	function Timeline() {
		const [step, setStep] = useState(0);
		return (
			<ZoomStrip
				value={["Fit", "1.5×", "2×"][step]!}
				labels={{ group: "Time scale", zoomIn: "Zoom in", zoomOut: "Zoom out", fit: "Fit all" }}
				canZoomOut={step > 0}
				onStep={(by) => setStep(Math.min(2, Math.max(0, step + by)))}
				onFit={() => setStep(0)}
			/>
		);
	}
	await page.render(<Timeline />);
	const zoom = await page.screen.findByRole("button", { name: "Zoom in" });
	await page.user.click(zoom);
	await page.screen.findByText("1.5×");
	await page.setViewport({ width: 315, height: 520, phone: true });
	await changeScheme("dark");
	assert.ok(matchMedia("(prefers-color-scheme: dark)").matches);
	assert.equal(document.activeElement, zoom);
	assert.ok(page.screen.queryByText("1.5×"));
	await page.user.click(page.screen.getByRole("button", { name: "Fit all" }));
	await page.screen.findByText("Fit");
	assert.deepEqual(page.errors, []);
});

it("moves one read-only view by keys without moving a peer or another tab", async () => {
	const page = await componentPage({ colorScheme: "dark", viewport: { width: 420, height: 680, phone: true } });
	const marks = [{ id: "A", x: 10, y: 30, w: 60, h: 40 }];
	function View({ title }: { title: string }) {
		const [x, setX] = useState(0);
		return (
			<section aria-label={title}>
				<output>{x}</output>
				<OverviewMap
					marks={marks}
					visible={{ x, y: 0, w: 80, h: 48 }}
					peers={[{ id: "agent-tab", label: "Agent", x: 4000, y: 20, w: 70, h: 80 }]}
					label="Map overview"
					instructions="Arrow keys pan; Enter recentres"
					onCentre={(point) => setX(point.x - 40)}
				/>
			</section>
		);
	}
	await page.render(
		<>
			<View title="Reader" />
			<View title="Reader's second tab" />
			<View title="Editor" />
		</>,
	);
	const reader = within(await page.screen.findByRole("region", { name: "Reader" }));
	const target = reader.getByRole("button", { name: "Map overview" });
	target.focus();
	await page.user.keyboard("{ArrowRight}");
	await reader.findByText("20");
	assert.equal(
		within(page.screen.getByRole("region", { name: "Reader's second tab" })).getByText("0").textContent,
		"0",
	);
	assert.equal(within(page.screen.getByRole("region", { name: "Editor" })).getByText("0").textContent, "0");
	await page.user.keyboard("{Enter}");
	await reader.findByText("0");
	assert.equal(document.activeElement, target);
	assert.deepEqual(page.errors, []);
});

it("fits the live viewport while captured input stays clamped to the original minimap projection", async () => {
	const page = await componentPage({ colorScheme: "light", viewport: { width: 900, height: 600, phone: false } });
	const marks = [{ id: "home", x: 0, y: 0, w: 1000, h: 500, selected: true }];
	const initial = { x: 500, y: 250, moves: 0 };
	function View({ title, invalid }: { title: string; invalid: boolean }) {
		const [camera, setCamera] = useState(initial);
		return (
			<section aria-label={title} style={{ margin: 72 }}>
				<output>{JSON.stringify(camera)}</output>
				<OverviewMap
					grid
					instructions="Arrow keys pan; Enter or Space recentres"
					label="Map overview"
					marks={marks}
					onCentre={({ x, y }) => setCamera(({ moves }) => ({ x, y, moves: moves + 1 }))}
					peers={[{ id: "peer", label: "Offscreen peer", x: 5000, y: 5000, w: 500, h: 250 }]}
					visible={{ x: camera.x - 200, y: camera.y - 100, w: invalid ? 0 : 400, h: 200 }}
				/>
			</section>
		);
	}
	const render = (invalid = false) =>
		page.render(
			<>
				<View title="First map" invalid={invalid} />
				<View title="Second map" invalid={false} />
			</>,
		);
	await render();
	const reader = within(await page.screen.findByRole("region", { name: "First map" }));
	const show = () => reader.getByRole<HTMLButtonElement>("button", { name: "Map overview" });
	const camera = () => JSON.parse(reader.getByRole("status").textContent!) as typeof initial;
	const lens = () => {
		const element = show().querySelector<SVGRectElement>("svg rect:last-of-type")!;
		return {
			x: element.x.baseVal.value,
			y: element.y.baseVal.value,
			w: element.width.baseVal.value,
			h: element.height.baseVal.value,
		};
	};
	const close = (actual: number, expected: number) =>
		assert.ok(Math.abs(actual - expected) < 0.01, `${actual} should be ${expected}`);
	const position = (x: number, y: number) => {
		const rect = show().getBoundingClientRect();
		return [rect.left + rect.width * x, rect.top + rect.height * y] as const;
	};
	const mouse = (type: Parameters<typeof overviewMouse>[0], x: number, y: number) =>
		overviewMouse(type, ...position(x, y));
	let captured = 0;
	show().addEventListener("pointerdown", (event) => {
		captured = event.pointerId;
	});

	close(lens().w, 75.2);
	close(lens().y, 39.2);
	await mouse("mousePressed", 0.5, 0.5);
	await waitFor(() => assert.equal(show().hasPointerCapture(captured), true));
	await mouse("mouseMoved", 1.2, 0.5);
	await waitFor(() => close(camera().x, 1000));
	close(lens().w, 188 / 3);
	close(lens().x + lens().w, 188);
	close(show().querySelector<SVGRectElement>("[data-selected]")!.width.baseVal.value, (188 * 1000) / 1200);
	assert.equal(show().querySelector("title")?.textContent, "Offscreen peer");
	await mouse("mouseMoved", 1.5, 0.5);
	close(camera().x, 1000);
	await changeScheme("dark");
	assert.equal(matchMedia("(prefers-color-scheme: dark)").matches, true);
	assert.equal(document.activeElement === show(), true);
	const right = lens();
	const beforeRelease = camera();
	await mouse("mouseReleased", 1.5, 0.5);
	assert.deepEqual(camera(), beforeRelease);
	assert.deepEqual(lens(), right);

	await page.user.keyboard("{Enter}");
	close(camera().x, 500);
	await mouse("mousePressed", 0.5, 0.5);
	show().style.inlineSize = "141px";
	await mouse("mouseMoved", -0.3, 0.5);
	await waitFor(() => close(camera().x, 0));
	close(lens().x, 0);
	await mouse("mouseMoved", 0.5, -0.2);
	await waitFor(() => close(camera().y, -11 / 0.188));
	close(camera().x, 500);
	close(lens().y, 0);
	await mouse("mouseMoved", 0.5, 1.2);
	await waitFor(() => close(camera().y, 105 / 0.188));
	close(lens().y + lens().h, 116);
	// The view dimensions, unlike the overview projection, do not zoom during this drag.
	close(lens().w / lens().h, 2);
	const bottom = camera();
	fireEvent.pointerCancel(show(), { pointerId: captured, pointerType: "mouse" });
	await mouse("mouseMoved", 0.5, 0.5);
	await mouse("mouseReleased", 0.5, 0.5);
	assert.deepEqual(camera(), bottom);

	await page.user.keyboard(" ");
	close(camera().y, 250);
	await mouse("mousePressed", 0.5, 0.5);
	await waitFor(() => assert.equal(show().hasPointerCapture(captured), true));
	// A real move installs the pending capture before we revoke it.
	await mouse("mouseMoved", 0.51, 0.5);
	await waitFor(() => close(camera().x, 510));
	show().releasePointerCapture(captured);
	const lost = camera();
	await mouse("mouseMoved", 0.9, 0.7);
	await mouse("mouseReleased", 0.9, 0.7);
	assert.deepEqual(camera(), lost);

	await mouse("mousePressed", 0.5, 0.5);
	await waitFor(() => assert.equal(show().hasPointerCapture(captured), true));
	await render(true);
	await waitFor(() => assert.ok(!reader.queryByRole("button", { name: "Map overview" })));
	await overviewMouse("mouseReleased", 20, 20);
	await render();
	await waitFor(() => assert.ok(!!reader.queryByRole("button", { name: "Map overview" })));
	await mouse("mousePressed", 0.75, 0.5);
	await waitFor(() => close(camera().x, 750));
	await page.user.keyboard("{Escape}");
	const escaped = camera();
	await mouse("mouseMoved", 1.2, 0.5);
	await mouse("mouseReleased", 1.2, 0.5);
	assert.deepEqual(camera(), escaped);
	await page.user.keyboard("{ArrowLeft}");
	close(camera().x, 650);
	assert.equal(document.activeElement === show(), true);
	assert.equal(
		within(page.screen.getByRole("region", { name: "Second map" })).getByRole("status").textContent,
		JSON.stringify(initial),
	);
	assert.deepEqual(page.errors, []);
});
