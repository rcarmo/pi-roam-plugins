// roam-test: server plugins/office/test/office.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as context,
	deny,
	type EpochMs,
	type FolderPath,
} from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { Files, type FilesReach, type HomeRead } from "@earendil-works/pi-roam/v1/files";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FileViewers, type ViewedFile, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { fireEvent, getByRole, waitFor, within } from "@testing-library/dom";
import { strToU8, unzipSync, zipSync } from "fflate";
import { CloseReady } from "../../../shared/pane-close/test/close-request.tsx";
import { sidePaneId, TabNameReporters, tabArea } from "../../../shared/pane-close/test/tabs.tsx";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { fixturePage, type StandIn } from "../../../shared/test/component.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import { encodeOfficeShowSpot, OfficePaneClose } from "../contract.ts";
import { OfficePane, officePaneRoute } from "../contract.web.ts";
import { generateDocxBytes } from "../office-codec.ts";
import { computeFittedSlideSize } from "../office-viewers.tsx";
import officeWeb, {
	OfficeDocumentViewer,
	OfficeGridViewer,
	OfficeIcon,
	OfficePresentationViewer,
	OfficeSidePane,
	OfficeSpreadsheetViewer,
} from "../web.tsx";

const pi = ids.workspace("pi");
const testSession = ids.session("office-demo");
const testMachine = ids.thing("dev-host", Machine);
const NOOP = () => {};
const PAGE_BUILT_INS = [
	"things",
	"chrome",
	"commands",
	"preferences",
	"sessions",
	"transcript",
	"mentions",
	"layout",
	"coding",
	"files",
] as const;

const PI_KEYS: StandIn = {
	serve: (host) => {
		host.serve(PiKeys, () => ({ keys: constant({}), admin: constant({}) }), {
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({ person: principal.person }) : deny("Signed out")),
		});
	},
};

function toDataUrl(bytes: Uint8Array, mime: string): string {
	return `data:${mime};base64,${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))}`;
}

function makeBytesViewedFile(name: string, bytes: Uint8Array, mime: string): ViewedFile {
	const dataUrl = toDataUrl(bytes, mime);
	return {
		name,
		path: `/workspace/${name}`,
		size: bytes.byteLength,
		text: async () => undefined,
		url: async () => dataUrl,
		page: async () => "",
	};
}

function makeTextViewedFile(name: string, content: string): ViewedFile {
	return {
		name,
		path: `/workspace/${name}`,
		size: new TextEncoder().encode(content).byteLength,
		text: async () => {
			assert.fail("The grid should read via the bounded download, not the text RPC.");
		},
		url: async () => toDataUrl(new TextEncoder().encode(content), "text/plain"),
		page: async () => "",
	};
}

function RegistryProbe() {
	const viewers = useRegistry(FileViewers);
	const idsList = viewers ? [...viewers.keys()].sort().join(",") : "";
	const gridHolds = viewers?.get("rcarmo.office.grid")?.value.holds ?? "";
	const docHolds = viewers?.get("rcarmo.office.document")?.value.holds ?? "";
	return (
		<div>
			<span data-office-icon="">
				<OfficeIcon size={18} />
				<OfficeIcon size={32} />
			</span>
			<span data-doc-holds={docHolds} data-grid-holds={gridHolds} data-office-viewers={idsList} />
		</div>
	);
}

for (const [extension, bookType] of [
	["ods", "ods"],
	["xls", "biff8"],
] as const) {
	it(`shows a regular ${extension.toUpperCase()} workbook in the spreadsheet viewer`, async (test) => {
		const workbook = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Hardware"], ["Compute"]]), "Inventory");
		const bytes = new Uint8Array(XLSX.write(workbook, { type: "array", bookType, compression: true }) as ArrayBuffer);
		const page = await fixturePage(
			{ builtIns: PAGE_BUILT_INS, facets: [{ name: "rcarmo.office", facet: officeWeb }] },
			context,
		);
		test.after(() => page.close(context));
		page.render(
			<OfficeSpreadsheetViewer
				file={makeBytesViewedFile(`inventory.${extension}`, bytes, "application/octet-stream")}
				onStatus={NOOP}
			/>,
		);
		assert.ok(await page.screen.findByRole("cell", { name: "Compute" }));
		assert.deepEqual(page.errors, []);
	});
}

it("renders and navigates a sandboxed PPTX, auto-fits on resize and removes the frame on unmount", async (test) => {
	const p = "http://schemas.openxmlformats.org/presentationml/2006/main";
	const a = "http://schemas.openxmlformats.org/drawingml/2006/main";
	const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
	const slide = (color: string) =>
		strToU8(
			`<p:sld xmlns:p="${p}" xmlns:a="${a}"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></p:bgPr></p:bg><p:spTree/></p:cSld></p:sld>`,
		);
	const pptxBytes = zipSync({
		"_rels/.rels": strToU8(
			`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${r}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
		),
		"[Content_Types].xml": strToU8(
			`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
		),
		"ppt/presentation.xml": strToU8(
			`<p:presentation xmlns:p="${p}" xmlns:r="${r}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
		),
		"ppt/_rels/presentation.xml.rels": strToU8(
			`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${r}/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="${r}/slide" Target="slides/slide2.xml"/></Relationships>`,
		),
		"ppt/slides/slide1.xml": slide("FF0000"),
		"ppt/slides/slide2.xml": slide("0000FF"),
	});
	const pptxFile = makeBytesViewedFile(
		"autofit.pptx",
		pptxBytes,
		"application/vnd.openxmlformats-officedocument.presentationml.presentation",
	);

	let status: ViewerStatus = { kind: "loading" };
	const page = await fixturePage(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			serve: [PI_KEYS],
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
			address: "/",
		},
		context,
	);
	test.after(() => page.close(context));

	page.render(
		<OfficePresentationViewer
			file={pptxFile}
			onStatus={(next) => {
				status = next;
			}}
		/>,
	);

	await waitFor(() => {
		assert.equal(status.kind, "shown");
		assert.ok(document.querySelector("[data-office-pptx-stage]")?.getAttribute("data-fitted-size"));
	});

	const stage = document.querySelector<HTMLElement>("[data-office-pptx-stage]")!;
	let stageW = 900;
	const stageH = 600;
	Object.defineProperty(stage, "clientWidth", { configurable: true, get: () => stageW });
	Object.defineProperty(stage, "clientHeight", { configurable: true, get: () => stageH });

	// Wide stage (900×600) -> 868×488 (16:9)
	window.dispatchEvent(new window.Event("resize"));
	await waitFor(() => assert.equal(stage.dataset.fittedSize, "868x488"));

	// Compress horizontally down to 360px -> auto-fits down to 328×185 (16:9)!
	stageW = 360;
	window.dispatchEvent(new window.Event("resize"));
	await waitFor(() => assert.equal(stage.dataset.fittedSize, "328x185"));
	const frame = stage.querySelector("iframe")!;
	assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
	await waitFor(() => assert.ok(status.kind === "failed" || frame.dataset.slide === "0"));
	assert.equal(status.kind, "shown");
	await page.user.click(page.screen.getByRole("button", { name: "Next slide" }));
	await waitFor(() => assert.equal(frame.dataset.slide, "1"));
	assert.ok(!("Chart" in window) && !("setImmediate" in window));
	page.render(<div />);
	await waitFor(() => assert.ok(!frame.isConnected));
	assert.deepEqual(page.errors, []);
});

it("preserves exact PPTX slide aspect ratios across extreme horizontal compression and stretch", () => {
	// 16:9 widescreen slide (1280×720) inside narrow compressed pane (300×900)
	const narrow = computeFittedSlideSize(300, 900, 1280, 720, 1);
	assert.equal(narrow.width, 268);
	assert.equal(narrow.height, Math.round((268 * 720) / 1280));

	// 16:9 widescreen slide inside ultra-wide stretched pane (1800×420)
	const wide = computeFittedSlideSize(1800, 420, 1280, 720, 1);
	assert.ok(Math.abs(wide.width / wide.height - 16 / 9) < 0.01);
	assert.ok(wide.height <= 420 - 32);

	// 4:3 classic deck (960×720) zoomed to 150%
	const classicZoomed = computeFittedSlideSize(800, 600, 960, 720, 1.5);
	assert.ok(Math.abs(classicZoomed.width / classicZoomed.height - 4 / 3) < 0.01);
});

it("registers all four FileViewers and renders sortable/filterable CSV/TSV grids with line marks", async (test) => {
	let status: ViewerStatus = { kind: "loading" };
	const csvFile = makeTextViewedFile(
		"metrics.csv",
		["Service,LatencyMs,Owner", "Auth,45,Alice", "Billing,12,Bob", "Search,180,Carol"].join("\n"),
	);

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Office demo" }],
			},
			serve: [PI_KEYS],
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
			address: "/",
		},
		context,
	);
	test.after(() => page.close(context));
	// The file pane gives its viewer a flex slot; keep it sized even with the visibility wrapper.
	const render = (hidden = false) =>
		page.render(
			<div style={{ width: "640px", height: "440px", display: "flex", flexDirection: "column" }}>
				<RegistryProbe />
				<div hidden={hidden} style={{ flex: "1 1 0", minHeight: 0 }}>
					<OfficeGridViewer
						file={csvFile}
						line={3}
						onStatus={(next) => {
							status = next;
						}}
					/>
				</div>
			</div>,
		);

	render();
	await waitFor(() => {
		assert.equal(status.kind, "shown");
	});

	const regEl = document.querySelector("[data-office-viewers]");
	assert.ok(regEl);
	const registered = regEl.getAttribute("data-office-viewers") ?? "";
	assert.match(registered, /rcarmo\.office\.document/);
	assert.match(registered, /rcarmo\.office\.spreadsheet/);
	assert.match(registered, /rcarmo\.office\.presentation/);
	assert.match(registered, /rcarmo\.office\.grid/);
	assert.equal(regEl.getAttribute("data-grid-holds"), "text");
	assert.equal(regEl.getAttribute("data-doc-holds"), "bytes");

	// Line 3 in CSV (1 header + 2nd data row = Billing) carries data-files-line-mark
	const markedRow = document.querySelector("tr[data-files-line-mark]");
	assert.ok(markedRow);
	assert.match(markedRow.textContent ?? "", /Billing/);

	const latencyBtn = getByRole(document.body, "button", { name: "Sort by LatencyMs" });
	const latencyHeader = latencyBtn.closest("th");
	const sortedNames = () => [...document.querySelectorAll("tbody tr")].map((row) => row.children[1]?.textContent);
	assert.equal(latencyHeader?.hasAttribute("aria-sort"), false);
	await page.user.click(latencyBtn);
	assert.equal(latencyHeader?.getAttribute("aria-sort"), "ascending");
	assert.deepEqual(sortedNames(), ["Billing", "Auth", "Search"]);
	await page.user.keyboard("{Enter}");
	assert.equal(latencyHeader?.getAttribute("aria-sort"), "descending");
	assert.deepEqual(sortedNames(), ["Search", "Auth", "Billing"]);
	assert.match(document.querySelector("tbody tr:last-child[data-files-line-mark]")?.textContent ?? "", /Billing/);
	await page.user.keyboard(" ");
	assert.equal(latencyHeader?.hasAttribute("aria-sort"), false);
	assert.deepEqual(sortedNames(), ["Auth", "Billing", "Search"]);

	// Filter rows by "Carol" and clear from the same labelled control.
	const searchInput = getByRole(document.body, "searchbox", { name: "Filter or search…" });
	await page.user.type(searchInput, "Carol");

	await waitFor(() => {
		const filteredRows = document.querySelectorAll("tbody tr");
		assert.equal(filteredRows.length, 1);
		assert.equal(document.querySelector("tbody mark")?.textContent, "Carol");
	});

	await page.user.click(getByRole(document.body, "button", { name: "Clear search" }));
	assert.equal(document.querySelectorAll("tbody tr").length, 3);
	assert.equal(document.querySelectorAll("tbody mark").length, 0);
	assert.ok(document.activeElement === searchInput);

	render(true);
	await waitFor(() => {
		assert.equal(document.querySelectorAll("[hidden] [data-office-viewer] tbody tr").length, 3);
		assert.equal(document.querySelectorAll("[data-office-viewer] [data-selectable]").length, 0);
	});
	render();
	await waitFor(() => assert.equal(document.querySelectorAll("[data-office-viewer] [data-selectable] tr").length, 3));
	assert.deepEqual(page.errors, []);
});

it("renders multi-sheet XLSX workbooks with formulae toggle, merged cells, sanitized links and client exports", async (test) => {
	const wb = XLSX.utils.book_new();
	const ws1 = XLSX.utils.aoa_to_sheet([
		["Merged Header", "", "Link"],
		["Item A", 10, "Safe Site"],
		["Total", { t: "n", v: 10, f: "SUM(B2:B2)" }, "Unsafe Link"],
		["Item B", 2],
	]);
	ws1["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
	ws1.C2 = { t: "s", v: "Safe Site", l: { Target: "https://pi.dev" }, c: [{ a: "Fixture", t: "Review this link" }] };
	ws1.C3 = { t: "s", v: "Unsafe Link", l: { Target: "javascript:alert(1)" } };
	XLSX.utils.book_append_sheet(wb, ws1, "Summary");
	XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["SecondTabCell"], ["Fixture value"]]), "Details");
	XLSX.utils.book_set_sheet_visibility(wb, "Details", 1);
	XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), "No cells here");

	const xlsxBytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
	const xlsxFile = makeBytesViewedFile(
		"budget.xlsx",
		xlsxBytes,
		"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	);

	let status: ViewerStatus = { kind: "loading" };
	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Office demo" }],
			},
			serve: [PI_KEYS, sendStandIn(testSession)],
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
			address: "/",
		},
		context,
	);
	test.after(() => page.close(context));
	page.render(
		<OfficeSpreadsheetViewer
			file={xlsxFile}
			onStatus={(next) => {
				status = next;
			}}
			shareFile={{ machine: testMachine, target: { session: testSession, conversation: ROOT_CONVERSATION } }}
		/>,
	);

	await waitFor(() => {
		assert.equal(status.kind, "shown");
		assert.match(document.body.textContent ?? "", /Merged Header/);
	});

	// Merged cell carries colspan=2
	const mergedCell = Array.from(document.querySelectorAll<HTMLTableCellElement>("td")).find((td) =>
		(td.textContent ?? "").includes("Merged Header"),
	);
	assert.equal(mergedCell?.getAttribute("colspan"), "2");

	// Safe https link renders <a>, unsafe javascript: link renders plain text only
	const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>("tbody a"));
	assert.equal(anchors.length, 1);
	assert.equal(anchors[0]?.getAttribute("href"), "https://pi.dev");

	const comments = getByRole(document.body, "button", { name: "Comments" });
	assert.equal(comments.getAttribute("aria-pressed"), "true");
	const commentCell = getByRole(document.body, "img", { name: "Cell comment" }).closest("td");
	assert.equal(commentCell?.title, "Fixture: Review this link");
	await page.user.click(comments);
	assert.equal(document.querySelectorAll('[aria-label="Cell comment"]').length, 0);

	const sortB = getByRole(document.body, "button", { name: "Sort by B" });
	const columnB = sortB.closest("th");
	const firstRow = () => document.querySelector("tbody tr")?.textContent ?? "";
	await page.user.click(sortB);
	assert.equal(columnB?.getAttribute("aria-sort"), "ascending");
	assert.match(firstRow(), /Item B/);
	await page.user.click(sortB);
	assert.equal(columnB?.getAttribute("aria-sort"), "descending");
	assert.match(firstRow(), /Item A/);

	await page.user.click(getByRole(document.body, "button", { name: "Formulae" }));
	assert.match(document.body.textContent ?? "", /=SUM\(B2:B2\)/);
	const find = getByRole<HTMLInputElement>(document.body, "searchbox", { name: "Filter or search…" });
	await page.user.type(find, "SUM");
	assert.equal(document.querySelectorAll("tbody tr").length, 1);
	assert.equal(document.querySelector("tbody mark")?.textContent, "SUM");

	const sheetList = within(getByRole(document.body, "tablist", { name: "Workbook sheets" }));
	const summary = sheetList.getByRole("tab", { name: "Summary", selected: true });
	const details = sheetList.getByRole("tab", { name: "Details (hidden)", selected: false });
	await page.user.tab();
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Clear search");
	await page.user.tab();
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Send to Agent");
	await page.user.tab();
	assert.ok(document.activeElement === summary);
	await page.user.keyboard("{ArrowRight}");
	assert.ok(document.activeElement === details);
	assert.equal(summary.getAttribute("aria-selected"), "true", "arrow keys move focus before activation");
	await page.user.keyboard("{Enter}");
	assert.equal(details.getAttribute("aria-selected"), "true");
	assert.equal(find.value, "SUM", "same query applies to the newly selected sheet");
	assert.equal(document.querySelectorAll("tbody tr").length, 0);
	assert.equal(document.querySelectorAll("th[aria-sort]").length, 0);

	await page.user.keyboard("{End}{Enter}");
	assert.match(
		getByRole(document.body, "tabpanel", { name: "No cells here" }).textContent ?? "",
		/This sheet has no cells/,
	);
	await page.user.keyboard("{ArrowLeft}{Enter}");
	await page.user.click(getByRole(document.body, "button", { name: "Clear search" }));
	const detailsPanel = getByRole(document.body, "tabpanel", { name: "Details (hidden)" });
	assert.equal(details.getAttribute("aria-controls"), detailsPanel.id);
	assert.match(detailsPanel.textContent ?? "", /SecondTabCell/);
	assert.ok(document.activeElement === find);
	await page.user.tab();
	assert.equal(document.activeElement?.getAttribute("aria-label"), "Send to Agent");
	await page.user.tab();
	assert.ok(document.activeElement === details, "tabbing back into the strip focuses the selected sheet");
	await page.user.tab();
	assert.ok(document.activeElement === detailsPanel);

	await page.user.click(await page.screen.findByRole("button", { name: "Send to Agent" }));
	await page.screen.findByRole("dialog", { name: "Send to Agent" });
	assert.equal(
		document.querySelector("[data-pane-send-preview]")?.textContent,
		`File: /workspace/budget.xlsx\nMachine: ${testMachine}\nSheet: Details`,
	);
	await page.user.keyboard("{Escape}");

	const exports: { filename: string; href: string }[] = [];
	const blobs: Blob[] = [];
	test.mock.method(HTMLAnchorElement.prototype, "click", function (this: HTMLAnchorElement) {
		exports.push({ filename: this.download, href: this.href });
	});
	test.mock.method(URL, "createObjectURL", (blob: Blob) => {
		blobs.push(blob);
		return `blob:office-export-${blobs.length}`;
	});
	const revoke = test.mock.method(URL, "revokeObjectURL", () => {});
	await page.user.click(getByRole(document.body, "button", { name: "Export CSV" }));
	await page.user.click(getByRole(document.body, "button", { name: "Export JSON" }));
	assert.deepEqual(exports, [
		{ filename: "Details.csv", href: "blob:office-export-1" },
		{ filename: "Details.json", href: "blob:office-export-2" },
	]);
	assert.equal(await blobs[0]?.text(), "SecondTabCell\nFixture value");
	assert.deepEqual(JSON.parse((await blobs[1]?.text()) ?? ""), [{ SecondTabCell: "Fixture value" }]);
	await waitFor(() => assert.equal(revoke.mock.callCount(), 2));

	assert.deepEqual(page.errors, []);
});

it("reports a delimited grid limit through the loader rather than rendering an error", async (test) => {
	let status: ViewerStatus = { kind: "loading" };
	const page = await fixturePage(
		{ builtIns: PAGE_BUILT_INS, facets: [{ name: "rcarmo.office", facet: officeWeb }] },
		context,
	);
	test.after(() => page.close(context));
	page.render(
		<OfficeGridViewer
			file={makeTextViewedFile("wide.tsv", `${"Name\t".repeat(1024)}Name`)}
			onStatus={(next) => {
				status = next;
			}}
		/>,
	);
	await waitFor(() => assert.match(status.kind === "failed" ? status.text : "", /Office grid resource limit/));
	assert.equal(document.querySelectorAll("table").length, 0);
	assert.deepEqual(page.errors, []);
});

it("shows the empty CSV state without sortable headers or paging", async (test) => {
	const page = await fixturePage(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			serve: [PI_KEYS],
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
			address: "/",
		},
		context,
	);
	test.after(() => page.close(context));
	page.render(<OfficeGridViewer file={makeTextViewedFile("empty.csv", "\n")} onStatus={NOOP} />);
	await waitFor(() => assert.match(document.body.textContent ?? "", /No tabular rows found/));
	assert.equal(document.querySelectorAll("table, [aria-sort]").length, 0);
	assert.doesNotMatch(document.body.textContent ?? "", /Show more rows/);
	assert.equal(document.querySelectorAll("[data-office-viewer] [data-selectable]").length, 0);
});

for (const format of ["CSV", "XLSX"] as const) {
	it(`limits large ${format} grids and resets the row limit when changing or clearing the filter`, async (test) => {
		const values = Array.from({ length: 620 }, (_, i) => [i < 600 ? "Keep" : "Skip", i + 1]);
		const workbook = XLSX.utils.book_new();
		const large = XLSX.utils.sheet_add_aoa(XLSX.utils.aoa_to_sheet([]), values, { origin: "C4" });
		large["!ref"] = "C4:D623";
		XLSX.utils.book_append_sheet(workbook, large, "Large sheet");
		XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Other tab"]]), "Other tab");
		const file =
			format === "CSV"
				? makeTextViewedFile("large.csv", `Name,Number\n${values.map((row) => row.join(",")).join("\n")}`)
				: makeBytesViewedFile(
						"large.xlsx",
						new Uint8Array(XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer),
						"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
					);
		const Grid = format === "CSV" ? OfficeGridViewer : OfficeSpreadsheetViewer;
		const page = await fixturePage(
			{
				tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
				serve: [PI_KEYS],
				builtIns: PAGE_BUILT_INS,
				facets: [{ name: "rcarmo.office", facet: officeWeb }],
				address: "/",
			},
			context,
		);
		test.after(() => page.close(context));
		page.render(<Grid file={file} onStatus={NOOP} />);
		const countRows = () => document.querySelectorAll("tbody tr").length;
		const countCopyRows = () => document.querySelectorAll("tbody[data-selectable] tr").length;
		await waitFor(() => assert.equal(countRows(), 500));
		assert.equal(countCopyRows(), 500);
		assert.equal(document.querySelectorAll("[data-office-viewer] [data-selectable]").length, 1);
		assert.equal(document.querySelectorAll("[data-selectable] :is(button, input, th)").length, 0);
		if (format === "XLSX") {
			assert.ok(getByRole(document.body, "button", { name: "Sort by C" }));
			assert.equal(document.querySelector("tbody td")?.textContent, "4");
		}
		const load = getByRole(document.body, "button", { name: "Show more rows (120)" });
		load.focus();
		await page.user.keyboard("{Enter}");
		assert.equal(countRows(), 620);
		assert.equal(countCopyRows(), 620);

		const find = getByRole<HTMLInputElement>(document.body, "searchbox", { name: "Filter or search…" });
		fireEvent.change(find, { target: { value: "keep" } });
		assert.equal(countRows(), 500);
		assert.equal(document.querySelectorAll("tbody mark").length, 500);
		await page.user.click(getByRole(document.body, "button", { name: "Show more rows (100)" }));
		assert.equal(countRows(), 600);
		await page.user.click(getByRole(document.body, "button", { name: "Clear search" }));
		assert.equal(countRows(), 500);
		assert.equal(document.querySelectorAll("tbody mark").length, 0);
		assert.ok(document.activeElement === find);
		const longQuery = "x".repeat(240);
		fireEvent.change(find, { target: { value: longQuery } });
		assert.equal(find.value, longQuery);
		assert.equal(countRows(), 0);
		assert.equal(document.querySelectorAll("[data-office-viewer] [data-selectable]").length, 0);
		assert.ok(document.querySelector("[data-office-viewer] thead"), "filtered-out rows are not an empty file");
		await page.user.keyboard("{Escape}");
		assert.equal(countCopyRows(), 500);

		if (format === "XLSX") {
			await page.user.click(getByRole(document.body, "button", { name: "Show more rows (120)" }));
			await page.user.click(getByRole(document.body, "tab", { name: "Other tab" }));
			assert.equal(countRows(), 1);
			await page.user.keyboard("{ArrowLeft}{Enter}");
			assert.equal(countRows(), 500);
		}
		assert.deepEqual(page.errors, []);
	});
}

it("keeps DOCX toggles and text matches in the sanitized shadow tree and preserves bounded PPTX navigation", async (test) => {
	const cleanDocx = generateDocxBytes({
		title: "Security Audit",
		markdown: "# Security Audit\n\nVerified ShadowRoot isolation and search term alpha.",
	});
	const entries = unzipSync(cleanDocx);
	const wordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
	const relNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
	const docXml = new TextDecoder().decode(entries["word/document.xml"]!).replace(
		"<w:sectPr>",
		`<w:p><w:hyperlink r:id="rIdEvil"><w:r><w:t>ClickEvil</w:t></w:r></w:hyperlink></w:p>
		<w:p><w:r><w:t>Changed paragraph</w:t></w:r><w:del w:id="1" w:author="Fixture"><w:r><w:delText>Deleted wording</w:delText></w:r></w:del></w:p>
		<w:p><w:r><w:t>Reviewed paragraph</w:t></w:r><w:r><w:commentReference w:id="0"/></w:r></w:p><w:sectPr>`,
	);
	const relsXml = new TextDecoder().decode(entries["word/_rels/document.xml.rels"]!).replace(
		"</Relationships>",
		`<Relationship Id="rIdEvil" Type="${relNs}/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
		<Relationship Id="rIdComments" Type="${relNs}/comments" Target="comments.xml"/></Relationships>`,
	);
	entries["word/document.xml"] = strToU8(docXml);
	entries["word/_rels/document.xml.rels"] = strToU8(relsXml);
	entries["word/comments.xml"] = strToU8(
		`<w:comments xmlns:w="${wordNs}"><w:comment w:id="0" w:author="Fixture" w:date="2026-01-01T00:00:00Z"><w:p><w:r><w:t>Fixture reviewer comment</w:t></w:r></w:p></w:comment></w:comments>`,
	);
	const tamperedDocx = zipSync(entries);

	const docxFile = makeBytesViewedFile(
		"audit.docx",
		tamperedDocx,
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	);

	const slideXml = (text: string) =>
		strToU8(
			`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
		);
	const makeOutlineDeck = (name: string, first: string, second: string) =>
		makeBytesViewedFile(
			name,
			zipSync({ "ppt/slides/slide1.xml": slideXml(first), "ppt/slides/slide2.xml": slideXml(second) }),
			"application/vnd.openxmlformats-officedocument.presentationml.presentation",
		);

	let docStatus: ViewerStatus = { kind: "loading" };
	let pptxStatus: ViewerStatus = { kind: "loading" };

	const page = await fixturePage(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			serve: [PI_KEYS],
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
			address: "/",
		},
		context,
	);
	test.after(() => page.close(context));
	// Exercise the presentation's text fallback without a 2D context. The resize case uses the real canvas.
	test.mock.method(HTMLCanvasElement.prototype, "getContext", () => null);
	const renderViewers = (pptxFile: ViewedFile) =>
		page.render(
			<div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
				<OfficeDocumentViewer
					file={docxFile}
					onStatus={(next) => {
						docStatus = next;
					}}
				/>
				<OfficePresentationViewer
					file={pptxFile}
					onStatus={(next) => {
						pptxStatus = next;
					}}
				/>
			</div>,
		);
	renderViewers(makeOutlineDeck("deck.pptx", "Opening Slide", "Architecture Diagram"));

	await waitFor(() => {
		assert.equal(docStatus.kind, "shown");
		assert.equal(pptxStatus.kind, "shown");
		const host = document.querySelector("[data-office-docx-host]");
		assert.ok(host?.shadowRoot);
		assert.match(host.shadowRoot.textContent ?? "", /Security Audit/);
	});

	const shadow = document.querySelector("[data-office-docx-host]")!.shadowRoot!;
	assert.equal(document.querySelectorAll('[data-office-viewer="document"] [data-selectable]').length, 0);
	assert.equal(shadow.querySelectorAll("script, iframe, style").length, 0);
	assert.equal(document.querySelectorAll('[data-office-viewer="document"] iframe').length, 0);
	assert.ok(!("setImmediate" in window));
	const evilAnchor = Array.from(shadow.querySelectorAll<HTMLAnchorElement>("a")).find(
		(a) => a.textContent === "ClickEvil",
	);
	assert.ok(evilAnchor);
	assert.equal(evilAnchor.hasAttribute("href"), false, "javascript: href stripped from rendered DOCX");

	const doc = within(document.querySelector('[data-office-viewer="document"]')!);
	const comments = doc.getByRole("button", { name: "Comments" });
	const changes = doc.getByRole("button", { name: "Changes" });
	assert.doesNotMatch(shadow.textContent ?? "", /Fixture reviewer comment|Deleted wording/);
	await page.user.click(comments);
	await waitFor(() => assert.match(shadow.textContent ?? "", /Fixture reviewer comment/));
	assert.equal(comments.getAttribute("aria-pressed"), "true");
	await page.user.click(changes);
	await waitFor(() => assert.match(shadow.querySelector("del")?.textContent ?? "", /Deleted wording/));
	assert.equal(changes.getAttribute("aria-pressed"), "true");
	await page.user.click(comments);
	await page.user.click(changes);
	await waitFor(() => assert.doesNotMatch(shadow.textContent ?? "", /Fixture reviewer comment|Deleted wording/));

	const docFind = doc.getByRole("searchbox", { name: "Filter or search…" });
	await page.user.type(docFind, "ALPHA");
	assert.equal(shadow.querySelector("mark")?.textContent, "alpha");
	assert.ok(doc.getByText("1 match"));
	await page.user.keyboard("{Escape}");
	assert.equal(shadow.querySelectorAll("mark").length, 0);
	assert.ok(document.activeElement === docFind);

	const docHost = document.querySelector("[data-office-docx-host]")!;
	Object.defineProperty(docHost, "clientWidth", { configurable: true, value: 2500 });
	await page.user.click(doc.getByRole("button", { name: "Fit to pane" }));
	const zoomBox = shadow.querySelector<HTMLElement>(".office-docx-zoom");
	assert.equal(zoomBox?.style.zoom, "2.5", "DOCX fit has a lower cap than manual zoom");
	const zoomIn = doc.getByRole<HTMLButtonElement>("button", { name: "Zoom in" });
	const zoomOut = doc.getByRole<HTMLButtonElement>("button", { name: "Zoom out" });
	await page.user.click(zoomIn);
	await page.user.click(zoomIn);
	assert.equal(zoomBox?.style.zoom, "3");
	assert.equal(zoomIn.getAttribute("aria-disabled"), "true");
	assert.notEqual(zoomOut.getAttribute("aria-disabled"), "true");
	assert.ok(document.activeElement === zoomIn);
	await page.user.click(doc.getByRole("button", { name: "Reset zoom to 100%" }));
	assert.equal(zoomBox?.style.zoom, "1");
	for (let i = 0; i < 10 && zoomOut.getAttribute("aria-disabled") !== "true"; i += 1) {
		await page.user.click(zoomOut);
	}
	assert.equal(zoomBox?.style.zoom, "0.35");
	assert.equal(zoomOut.getAttribute("aria-disabled"), "true");
	assert.notEqual(zoomIn.getAttribute("aria-disabled"), "true");
	assert.ok(document.activeElement === zoomOut);

	// PPTX outline navigation.
	const deckRoot = document.querySelector<HTMLElement>('[data-office-viewer="presentation"]')!;
	const deck = within(deckRoot);
	const outline = document.querySelector("[data-office-pptx-outline]");
	assert.ok(outline);
	const prev = deck.getByRole<HTMLButtonElement>("button", { name: "Previous slide" });
	const next = deck.getByRole<HTMLButtonElement>("button", { name: "Next slide" });
	const number = deck.getByRole<HTMLInputElement>("spinbutton", { name: "Slide number" });
	assert.equal(number.value, "1");
	assert.ok(prev.disabled && !next.disabled);
	await page.user.click(next);
	assert.match(outline?.textContent ?? "", /Slide 2 of 2.*Architecture Diagram/s);
	const slideText = outline?.querySelector("[data-selectable]")?.textContent ?? "";
	assert.match(slideText, /Architecture Diagram/);
	assert.doesNotMatch(slideText, /Slide 2 of 2|Opening/);
	assert.ok(!prev.disabled && next.disabled);
	fireEvent.change(number, { target: { value: "-10" } });
	assert.equal(number.value, "1");
	fireEvent.change(number, { target: { value: "42" } });
	assert.equal(number.value, "2");
	const fit = deck.getByRole("button", { name: "Fit to pane" });
	const deckZoomOut = deck.getByRole("button", { name: "Zoom out" });
	for (let i = 0; i < 10 && deckZoomOut.getAttribute("aria-disabled") !== "true"; i += 1) {
		await page.user.click(deckZoomOut);
	}
	assert.ok(deck.getByText("40%"));
	await page.user.click(fit);
	assert.ok(deck.getByText("100%"));
	await page.user.keyboard("{ArrowLeft}{ArrowLeft}");
	assert.equal(number.value, "1");
	await page.user.keyboard("{ArrowRight}{ArrowRight}");
	assert.equal(number.value, "2");

	const deckFind = deck.getByRole<HTMLInputElement>("searchbox", { name: "Filter or search…" });
	await page.user.type(deckFind, "Opening");
	assert.equal(number.value, "1", "a new search shows its first match");
	assert.equal(outline.querySelector("mark")?.textContent, "Opening");
	assert.ok(deck.getByText("1 slide"));
	await page.user.click(next);
	assert.match(outline.textContent ?? "", /Slide 2 of 2.*Architecture Diagram/s);
	await page.user.click(prev);
	assert.equal(number.value, "1");

	deckRoot.focus();
	await page.user.keyboard("{ArrowRight}");
	assert.equal(number.value, "2");
	await page.user.keyboard("{ArrowLeft}");
	assert.equal(number.value, "1");
	await page.user.click(number);
	fireEvent.change(number, { target: { value: "2" } });
	assert.equal(number.value, "2");
	await page.user.keyboard("{ArrowLeft}");
	assert.equal(number.value, "2", "an arrow in the number field does not turn the slide");

	await page.user.click(deckFind);
	await page.user.keyboard("{End} ");
	assert.equal(deckFind.value, "Opening ");
	assert.equal(number.value, "2", "trailing space does not restart the search");
	fireEvent.change(deckFind, { target: { value: "OPENING " } });
	await page.loaded();
	assert.equal(deckFind.value, "OPENING ");
	assert.equal(number.value, "2", "changing case does not restart the search");
	assert.ok(deck.getByText("1 slide"));
	await page.user.keyboard("{ArrowLeft}");
	assert.equal(number.value, "2", "an arrow in the search box does not turn the slide");

	deckFind.select();
	await page.user.keyboard("i");
	assert.ok(deck.getByText("2 slides"));
	assert.equal(number.value, "2", "a changed search retains a matching current slide");
	deckFind.select();
	await page.user.keyboard("x");
	assert.ok(deck.getByText("0 slides"));
	assert.equal(number.value, "2", "no results leave the current slide alone");
	fireEvent.change(deckFind, { target: { value: "Opening" } });
	await waitFor(() =>
		assert.equal(number.value, "1", "a changed search jumps if the current slide no longer matches"),
	);
	await page.user.click(next);
	await page.user.click(deck.getByRole("button", { name: "Clear search" }));
	assert.equal(deckFind.value, "");
	assert.equal(number.value, "2", "clearing a search leaves the current slide alone");
	assert.ok(deck.queryByText("1 slide") === null);
	assert.ok(document.activeElement === deckFind);
	await page.user.type(deckFind, "Opening");
	assert.equal(number.value, "1");

	const replacement = makeOutlineDeck("replacement.pptx", "Agenda", "New Opening Slide");
	const download = Promise.withResolvers<string>();
	renderViewers({ ...replacement, url: () => download.promise });
	await waitFor(() => assert.ok(!deckRoot.isConnected));
	download.resolve(await replacement.url("once", context));
	const replacementHeader = await page.screen.findByText("Slide 2 of 2");
	assert.equal(replacementHeader.parentElement?.querySelector("mark")?.textContent, "Opening");
	assert.match(replacementHeader.parentElement?.textContent ?? "", /New Opening Slide/);
	const replacementDeck = within(document.querySelector('[data-office-viewer="presentation"]')!);
	assert.equal(
		replacementDeck.getByRole<HTMLInputElement>("searchbox", { name: "Filter or search…" }).value,
		"Opening",
	);
	assert.ok(replacementDeck.getByText("1 slide"));

	await checkPaneChrome(page, zoomOut.closest('[role="group"]')!.parentElement!, [
		zoomOut,
		zoomIn,
		doc.getByRole("button", { name: "Fit to pane" }),
	]);
	assert.deepEqual(page.errors, []);
});

it("displays refusal state in OfficeSidePane when machine Files access is denied", async (test) => {
	const encodedSpot = encodeOfficeShowSpot({ machine: testMachine, path: "/restricted/secret.csv" });

	function DeniedPaneHarness() {
		const route = useHostedRoute(officePaneRoute, [encodedSpot], NOOP);
		return <OfficeSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />;
	}

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Office demo" }],
			},
			serve: [
				PI_KEYS,
				sendStandIn(testSession),
				{
					serve: (host) => {
						host.serve(
							Files,
							() => {
								throw new Error("unreachable when denied");
							},
							{ admit: () => constant(deny("Machine access withheld for this session.")) },
						);
					},
				},
			],
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
			address: "/",
		},
		context,
	);
	test.after(() => page.close(context));
	page.render(<DeniedPaneHarness />);

	await waitFor(() => {
		assert.ok(document.querySelector("[data-things-not-available]"));
		assert.equal(document.querySelectorAll("[data-office-side-file], [data-selectable]").length, 0);
		assert.ok(page.screen.queryByRole("button", { name: "Send to Agent" }) === null);
	});

	assert.deepEqual(page.errors, []);
});

it("shares a TSV file and local selection coordinates without including cell values", async (test) => {
	const encodedSpot = encodeOfficeShowSpot({ machine: testMachine, path: "/workspace/team.tsv" });
	const homeFolder = "/workspace" as FolderPath;

	function AllowedPaneHarness() {
		const route = useHostedRoute(officePaneRoute, [encodedSpot], NOOP);
		return <OfficeSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />;
	}

	const page = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Office demo" }],
			},
			serve: [
				PI_KEYS,
				sendStandIn(testSession),
				{
					serve: (host) => {
						host.serve(
							Files,
							() => {
								const homeValue: HomeRead = {
									kind: "found",
									home: homeFolder,
									scratch: "/tmp",
								};
								const accessValue: FilesReach = { kind: "use" };
								return {
									home: constant(homeValue),
									access: constant(accessValue),
									refresh: async () => null,
									folder: async ({ path }) => path as FolderPath,
									makeFolder: async ({ path }) => path as FolderPath,
									nearestFolder: async () => ({ missing: [] }),
									info: async ({ path }) => ({
										name: "team.tsv",
										path,
										kind: "file" as const,
										size: 25,
										modified: 1000 as EpochMs,
									}),
									search: async () => ({ files: [], partial: false }),
									complete: async ({ folder }) => ({
										folder: folder as FolderPath,
										entries: [],
										partial: false,
									}),
									read: async () => ({
										kind: "text" as const,
										text: "Name\tRole\nGrace\tCompiler\n",
										size: 25,
									}),
									download: async () => ({
										url: toDataUrl(strToU8("Name\tRole\nGrace\tCompiler\n"), "text/tab-separated-values"),
									}),
									page: async () => ({ url: "" }),
									upload: async () => ({ url: "" }),
									attach: async ({ name }) => ({ url: "", path: `/workspace/${name}` }),
									entry: async () => ({ kind: "absent" as const }),
								};
							},
							{ admit: () => constant(allow({ access: "use" as const })) },
						);
					},
				},
			],
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
			address: "/",
		},
		context,
	);
	test.after(() => page.close(context));
	page.render(<AllowedPaneHarness />);

	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /TSV/);
		assert.match(document.body.textContent ?? "", /Grace/);
		assert.match(document.body.textContent ?? "", /Compiler/);
	});

	const send = await page.screen.findByRole("button", { name: "Send to Agent" });
	const preview = () => document.querySelector("[data-pane-send-preview]")?.textContent;
	const selection = document.getSelection()!;
	const range = document.createRange();
	const grace = page.screen.getByRole("cell", { name: "Grace" }).firstChild!;
	const compiler = page.screen.getByRole("cell", { name: "Compiler" }).firstChild!;
	range.setStart(grace, 0);
	range.setEnd(compiler, 4);
	selection.removeAllRanges();
	selection.addRange(range);
	assert.equal(selection.toString(), "Grace\tComp");
	await page.user.click(send);
	await page.screen.findByRole("dialog", { name: "Send to Agent" });
	const reference = `File: /workspace/team.tsv\nMachine: ${testMachine}`;
	assert.equal(preview(), `${reference}\nSelection begins at A1 and ends at B1.`);
	selection.removeAllRanges();
	assert.match(preview() ?? "", /A1 and ends at B1/, "preview is frozen when the selection changes");
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.equal(preview(), undefined));

	const header = page.screen.getByRole("button", { name: "Sort by Name" }).firstChild!;
	range.setStart(header, 0);
	range.setEnd(grace, 2);
	selection.addRange(range);
	await page.user.click(send);
	await page.screen.findByRole("dialog", { name: "Send to Agent" });
	assert.equal(preview(), reference, "a selection crossing the grid boundary contributes no cells");
	selection.removeAllRanges();
	assert.deepEqual(page.errors, []);
});

it("closes both Office route forms for the exact path", async () => {
	const part = OfficePane.part;
	const target = "/workspace/budget.xlsx";
	const spot = { machine: testMachine, path: target };
	const selected = officePaneRoute.format(spot);
	const encoded = [encodeOfficeShowSpot(spot)];
	const similar = officePaneRoute.format({ ...spot, path: `${target}x` });
	const selectedIds = [sidePaneId(part, selected), sidePaneId(part, encoded)];
	const { tabs, closed } = tabArea(sidePaneId(part, similar), selectedIds);

	let emit: ((value: { id: number; target: string }) => void) | undefined;
	const closePage = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Close Office" }],
			},
			serve: [
				PI_KEYS,
				{
					session: testSession,
					serve: (host) =>
						host.serve(
							OfficePaneClose,
							(_params, _principal, _admitted, self) => {
								const event = self.events<{ id: number; target?: string }>();
								emit = (value) => event.emit(value);
								return { requested: () => event };
							},
							{ admit: () => constant(allow({ granted: ["read"] })) },
						),
				},
			],
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
		},
		context,
	);
	try {
		closePage.render(
			<>
				<TabNameReporters part={part} pieces={[similar, selected, encoded]} session={testSession} tabs={tabs} />
				<CloseReady contract={OfficePaneClose} session={testSession} />
			</>,
		);
		await waitFor(() =>
			assert.equal(document.querySelector("[data-close-ready]")?.getAttribute("data-close-ready"), testSession),
		);
		assert.ok(emit);
		assert.deepEqual(closed, []);
		emit({ id: 1, target });
		await waitFor(() => assert.equal(closed.length, 1));
		assert.deepEqual(closed, [selectedIds]);
		assert.deepEqual(closePage.errors, []);
	} finally {
		await closePage.close(context);
	}
});
