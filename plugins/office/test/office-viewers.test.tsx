import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import * as XLSX from "@e965/xlsx";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as context,
	deny,
	type EpochMs,
	type FolderPath,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { Files, type FilesReach, type HomeRead } from "@earendil-works/pi-roam/v1/files";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FileViewers, type ViewedFile, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { fireEvent, waitFor } from "@testing-library/dom";
import { strToU8, unzipSync, zipSync } from "fflate";
import { encodeOfficeShowSpot } from "../contract.ts";
import { officePaneRoute } from "../contract.web.ts";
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

function toDataUrl(bytes: Uint8Array, mime: string): string {
	return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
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
		size: Buffer.byteLength(content),
		text: async () => content,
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

let page: PageStandIns | undefined;

beforeEach(() => {
	page = undefined;
});

afterEach(async () => {
	if (page !== undefined) {
		await page.close(context);
		page = undefined;
	}
});

it("attaches resize listener after async PPTX load and auto-fits the slide when compressed horizontally", async () => {
	const pptxBytes = zipSync({
		"ppt/presentation.xml": strToU8(
			'<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldSz cx="12192000" cy="6858000"/></p:presentation>',
		),
		"ppt/slides/slide1.xml": strToU8(
			'<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>AutoFit Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
		),
	});
	const pptxFile = makeBytesViewedFile(
		"autofit.pptx",
		pptxBytes,
		"application/vnd.openxmlformats-officedocument.presentationml.presentation",
	);

	let status: ViewerStatus = { kind: "loading" };
	page = await pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
			address: "/",
		},
		context,
	);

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
	assert.equal(stage.dataset.fittedSize, "868x488");

	// Compress horizontally down to 360px -> auto-fits down to 328×185 (16:9)!
	stageW = 360;
	window.dispatchEvent(new window.Event("resize"));
	assert.equal(stage.dataset.fittedSize, "328x185");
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

it("registers all four FileViewers and renders sortable/filterable CSV/TSV grids with line marks", async () => {
	let status: ViewerStatus = { kind: "loading" };
	const csvFile = makeTextViewedFile(
		"metrics.csv",
		["Service,LatencyMs,Owner", "Auth,45,Alice", "Billing,12,Bob", "Search,180,Carol"].join("\n"),
	);

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Office demo" }],
			},
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
			address: "/",
		},
		context,
	);
	page.render(
		<div style={{ width: "640px", height: "440px", display: "flex", flexDirection: "column" }}>
			<RegistryProbe />
			<OfficeGridViewer
				file={csvFile}
				line={3}
				onStatus={(next) => {
					status = next;
				}}
			/>
		</div>,
	);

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

	// Click LatencyMs column header to sort numerically ascending (12 -> 45 -> 180)
	const latencyBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("th button")).find((b) =>
		(b.textContent ?? "").includes("LatencyMs"),
	);
	assert.ok(latencyBtn);
	await page.user.click(latencyBtn);

	const rowsAfterAsc = Array.from(document.querySelectorAll("tbody tr"));
	assert.equal(rowsAfterAsc.length, 3);
	assert.match(rowsAfterAsc[0]!.textContent ?? "", /Billing/);
	assert.match(rowsAfterAsc[2]!.textContent ?? "", /Search/);

	// Filter rows by "Carol"
	const searchInput = document.querySelector<HTMLInputElement>('input[type="search"]');
	assert.ok(searchInput);
	fireEvent.change(searchInput, { target: { value: "Carol" } });

	await waitFor(() => {
		const filteredRows = document.querySelectorAll("tbody tr");
		assert.equal(filteredRows.length, 1);
		assert.equal(document.querySelector("tbody mark")?.textContent, "Carol");
	});

	assert.deepEqual(page.errors, []);
});

it("renders multi-sheet XLSX workbooks with formulae toggle, merged cells, and link sanitization", async () => {
	const wb = XLSX.utils.book_new();
	const ws1 = XLSX.utils.aoa_to_sheet([
		["Merged Header", "", "Link"],
		["Item A", 10, "Safe Site"],
		["Total", { t: "n", v: 10, f: "SUM(B2:B2)" }, "Unsafe Link"],
	]);
	ws1["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
	ws1.C2 = { t: "s", v: "Safe Site", l: { Target: "https://pi.dev" } };
	ws1.C3 = { t: "s", v: "Unsafe Link", l: { Target: "javascript:alert(1)" } };
	XLSX.utils.book_append_sheet(wb, ws1, "Summary");
	XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["SecondTabCell"]]), "Details");

	const xlsxBytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
	const xlsxFile = makeBytesViewedFile(
		"budget.xlsx",
		xlsxBytes,
		"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	);

	let status: ViewerStatus = { kind: "loading" };
	page = await pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
			address: "/",
		},
		context,
	);
	page.render(
		<OfficeSpreadsheetViewer
			file={xlsxFile}
			onStatus={(next) => {
				status = next;
			}}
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

	// Toggle Formulae button reveals =SUM(B2:B2)
	const formulaBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
		(b.textContent ?? "").includes("Formulae"),
	);
	assert.ok(formulaBtn);
	await page.user.click(formulaBtn);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /=SUM\(B2:B2\)/);
	});

	// Switch to second sheet tab "Details"
	const detailsTab = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
		(tab) => tab.textContent === "Details",
	);
	assert.ok(detailsTab);
	await page.user.click(detailsTab);
	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /SecondTabCell/);
	});

	assert.deepEqual(page.errors, []);
});

it("renders DOCX inside an isolated ShadowRoot without script execution and navigates PPTX slides", async () => {
	const cleanDocx = generateDocxBytes({
		title: "Security Audit",
		markdown: "# Security Audit\n\nVerified ShadowRoot isolation and search term alpha.",
	});
	const entries = unzipSync(cleanDocx);
	const docXml = new TextDecoder()
		.decode(entries["word/document.xml"]!)
		.replace(
			"</w:body>",
			'<w:p><w:hyperlink r:id="rIdEvil"><w:r><w:t>ClickEvil</w:t></a:r></w:r></w:hyperlink></w:p></w:body>'.replace(
				"</a:r>",
				"",
			),
		);
	const relsXml = new TextDecoder()
		.decode(entries["word/_rels/document.xml.rels"]!)
		.replace(
			"</Relationships>",
			'<Relationship Id="rIdEvil" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/></Relationships>',
		);
	entries["word/document.xml"] = strToU8(docXml);
	entries["word/_rels/document.xml.rels"] = strToU8(relsXml);
	const tamperedDocx = zipSync(entries);

	const docxFile = makeBytesViewedFile(
		"audit.docx",
		tamperedDocx,
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	);

	const pptxBytes = zipSync({
		"ppt/slides/slide1.xml": strToU8(
			'<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Opening Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
		),
		"ppt/slides/slide2.xml": strToU8(
			'<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Architecture Diagram</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
		),
	});
	const pptxFile = makeBytesViewedFile(
		"deck.pptx",
		pptxBytes,
		"application/vnd.openxmlformats-officedocument.presentationml.presentation",
	);

	let docStatus: ViewerStatus = { kind: "loading" };
	let pptxStatus: ViewerStatus = { kind: "loading" };

	page = await pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			builtIns: PAGE_BUILT_INS,
			facets: [{ name: "rcarmo.office", facet: officeWeb }],
			address: "/",
		},
		context,
	);
	page.render(
		<div>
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

	await waitFor(() => {
		assert.equal(docStatus.kind, "shown");
		assert.equal(pptxStatus.kind, "shown");
		const host = document.querySelector("[data-office-docx-host]");
		assert.ok(host?.shadowRoot);
		assert.match(host.shadowRoot.textContent ?? "", /Security Audit/);
	});

	const shadow = document.querySelector("[data-office-docx-host]")!.shadowRoot!;
	assert.equal(shadow.querySelectorAll("script, iframe, style").length, 0);
	const evilAnchor = Array.from(shadow.querySelectorAll<HTMLAnchorElement>("a")).find(
		(a) => a.textContent === "ClickEvil",
	);
	assert.ok(evilAnchor);
	assert.equal(evilAnchor.hasAttribute("href"), false, "javascript: href stripped from rendered DOCX");

	// PPTX outline navigation in headless DOM
	const outlineEl = document.querySelector("[data-office-pptx-outline]");
	assert.ok(outlineEl);
	assert.match(outlineEl.textContent ?? "", /Slide 1 of 2/);
	assert.match(outlineEl.textContent ?? "", /Opening Slide/);

	const nextSlideBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Next slide"]');
	assert.ok(nextSlideBtn);
	await page.user.click(nextSlideBtn);
	await waitFor(() => {
		assert.match(document.querySelector("[data-office-pptx-outline]")?.textContent ?? "", /Architecture Diagram/);
	});

	assert.deepEqual(page.errors, []);
});

it("displays refusal state in OfficeSidePane when machine Files access is denied", async () => {
	const encodedSpot = encodeOfficeShowSpot({ machine: testMachine, path: "/restricted/secret.csv" });

	function DeniedPaneHarness() {
		const route = useHostedRoute(officePaneRoute, [encodedSpot], NOOP);
		return <OfficeSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />;
	}

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Office demo" }],
			},
			serve: [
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
	page.render(<DeniedPaneHarness />);

	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /Machine access withheld|Not available/i);
	});

	assert.deepEqual(page.errors, []);
});

it("renders allowed TSV files inside OfficeSidePane when Files access is granted", async () => {
	const encodedSpot = encodeOfficeShowSpot({ machine: testMachine, path: "/workspace/team.tsv" });
	const homeFolder = "/workspace" as FolderPath;

	function AllowedPaneHarness() {
		const route = useHostedRoute(officePaneRoute, [encodedSpot], NOOP);
		return <OfficeSidePane conversation={ROOT_CONVERSATION} route={route} session={testSession} />;
	}

	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: testSession, kind: ids.kind("pi.sessions.session"), name: "Office demo" }],
			},
			serve: [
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
									download: async () => ({ url: "" }),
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
	page.render(<AllowedPaneHarness />);

	await waitFor(() => {
		assert.match(document.body.textContent ?? "", /TSV/);
		assert.match(document.body.textContent ?? "", /Grace/);
		assert.match(document.body.textContent ?? "", /Compiler/);
	});

	assert.deepEqual(page.errors, []);
});
