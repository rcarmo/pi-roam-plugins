import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import * as XLSX from "@e965/xlsx";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { FileTypes } from "@earendil-works/pi-roam/v1/files";
import {
	builtInPlugin,
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { strToU8, zipSync } from "fflate";
import { readPackage } from "../archive.ts";
import { encodeOfficeShowSpot } from "../contract.ts";
import { officePaneRoute } from "../contract.web.ts";
import {
	compareGridValues,
	detectDelimiter,
	filterAndSortGridRows,
	parseCsvGrid,
	splitSearchHighlights,
} from "../csv-grid.ts";
import { sanitizeCssForShadowSheet, sanitizeSafeHref, sanitizeSafeImageSrc } from "../dom-sanitize.ts";
import { generateDocxBytes, generateXlsxBytes, readOfficeDocument } from "../office-codec.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

it("checks the package budget before rendering or extracting properties", () => {
	const bytes = zipSync({ "docProps/core.xml": strToU8("metadata"), "word/document.xml": strToU8("body") });
	assert.deepEqual(Object.keys(readPackage(bytes, "metadata")), ["docProps/core.xml"]);
	assert.deepEqual(Object.keys(readPackage(bytes, "check")), []);
	const many = zipSync(Object.fromEntries(Array.from({ length: 4097 }, (_, i) => [`part${i}`, new Uint8Array()])), {
		level: 0,
	});
	for (const mode of ["all", "check", "metadata"] as const)
		assert.throws(() => readPackage(many, mode), /4096 entries/);
});

function buildSyntheticPptx(): Uint8Array {
	const slide1 = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Q4 Architecture Review</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr>
      <p:txBody>
        <a:p><a:pPr><a:buChar char="•"/></a:pPr><a:r><a:rPr b="1"/><a:t>Zero-trust</a:t></a:r><a:r><a:t> worker boundary</a:t></a:r></a:p>
      </p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

	const notes1 = `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody>
    <a:p><a:r><a:t>Highlight ShadowRoot style isolation.</a:t></a:r></a:p>
    <a:p><a:r><a:t>1</a:t></a:r></a:p>
  </p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`;

	const slide2 = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Latency Metrics</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <a:tbl>
      <a:tr><a:tc><a:t>Service</a:t></a:tc><a:tc><a:t>P95</a:t></a:tc></a:tr>
      <a:tr><a:tc><a:t>Gateway</a:t></a:tc><a:tc><a:t>12ms</a:t></a:tc></a:tr>
    </a:tbl>
  </p:spTree></p:cSld>
</p:sld>`;

	return zipSync({
		"ppt/slides/slide1.xml": strToU8(slide1),
		"ppt/slides/slide2.xml": strToU8(slide2),
		"ppt/notesSlides/notesSlide1.xml": strToU8(notes1),
		"docProps/core.xml": strToU8(
			'<cp:coreProperties xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Q4 Deck</dc:title><dc:creator>Ada</dc:creator></cp:coreProperties>',
		),
		"docProps/app.xml": strToU8("<Properties><Slides>2</Slides></Properties>"),
	});
}

it("parses CSV/TSV delimiters, quoted multiline cells, type-aware column sorting, and search highlights", () => {
	assert.equal(detectDelimiter("a;b;c\n1;2;3\n4;5;6", "euro.csv"), ";");
	assert.equal(detectDelimiter("a,b,c\n1,2,3", "data.tsv"), "\t");

	const csv = [
		"Item,Revenue,Updated",
		'"Widget ""Pro""","$1,250.50",2026-12-01',
		'"Multi\nLine",$95.00,2026-12-20',
		"Empty,,2026-11-15",
	].join("\r\n");

	const grid = parseCsvGrid(csv, "sales.csv");
	assert.deepEqual(grid.headers, ["Item", "Revenue", "Updated"]);
	assert.equal(grid.rows.length, 3);
	assert.equal(grid.rows[0]?.[0], 'Widget "Pro"');
	assert.equal(grid.rows[1]?.[0], "Multi\nLine");

	// Numeric currency sort puts $95 before $1,250.50, and empty cells last
	const ascByRev = filterAndSortGridRows(grid.rows, "", { column: 1, direction: "asc" });
	assert.deepEqual(
		ascByRev.map((r) => r.sourceRowNumber),
		[2, 1, 3],
	);

	const descByRev = filterAndSortGridRows(grid.rows, "", { column: 1, direction: "desc" });
	assert.deepEqual(
		descByRev.map((r) => r.sourceRowNumber),
		[1, 2, 3],
	);

	// ISO date sort
	const ascByDate = filterAndSortGridRows(grid.rows, "", { column: 2, direction: "asc" });
	assert.deepEqual(
		ascByDate.map((r) => r.sourceRowNumber),
		[3, 1, 2],
	);

	assert.ok(compareGridValues("item 2", "item 10", "asc") < 0, "natural numeric collation");

	const spans = splitSearchHighlights("Widget Pro Widget", "widget");
	assert.equal(spans.filter((s) => s.match).length, 2);
});

it("sanitizes unsafe URLs and ShadowRoot CSS rules", () => {
	assert.equal(sanitizeSafeHref("javascript:alert(1)"), undefined);
	assert.equal(sanitizeSafeHref("data:text/html,<script>alert(1)</script>"), undefined);
	assert.equal(sanitizeSafeHref("https://pi.dev/docs"), "https://pi.dev/docs");
	assert.equal(sanitizeSafeHref("#section-2"), "#section-2");

	assert.equal(sanitizeSafeImageSrc("https://evil.example/pixel.png"), undefined);
	assert.equal(sanitizeSafeImageSrc("data:image/svg+xml;base64,PHN2Zz4="), undefined);
	assert.equal(sanitizeSafeImageSrc("data:image/png;base64,iVBORw0KGgo="), "data:image/png;base64,iVBORw0KGgo=");

	const dirtyCss = `
		@import url("https://evil.example/steal.css");
		.docx { background: url("https://evil.example/beacon.gif"); width: expression(alert(1)); }
		.bullet { background: url("data:image/png;base64,iVBORw0KGgo="); }
	`;
	const cleanCss = sanitizeCssForShadowSheet(dirtyCss);
	assert.doesNotMatch(cleanCss, /@import/i);
	assert.doesNotMatch(cleanCss, /evil\.example/);
	assert.doesNotMatch(cleanCss, /expression\s*\(/i);
	assert.match(cleanCss, /data:image\/png;base64,iVBORw0KGgo=/);
});

it("round-trips DOCX, XLSX, ODS, PPTX, CSV, and rejects legacy OLE2 binary containers", () => {
	// 1. DOCX write -> read round-trip
	const mdDoc = [
		"# Quarterly Summary",
		"",
		"Prepared with **bold**, *italic*, `inline_code`, and [Pi Roam](https://pi.dev).",
		"",
		"- First bullet",
		"  - Nested bullet",
		"1. First step",
		"",
		"| Metric | Value |",
		"| --- | --- |",
		"| Cache hit | 94% |",
	].join("\n");

	const docxBytes = generateDocxBytes({ markdown: mdDoc, title: "Quarterly Summary" });
	const readDocx = readOfficeDocument(docxBytes, "/workspace/summary.docx");
	assert.equal(readDocx.format, "docx");
	assert.equal(readDocx.metadata?.title, "Quarterly Summary");
	assert.match(readDocx.markdown, /# Quarterly Summary/);
	assert.match(readDocx.markdown, /\*\*bold\*\*/);
	assert.match(readDocx.markdown, /\*italic\*/);
	assert.match(readDocx.markdown, /`inline_code`/);
	assert.match(readDocx.markdown, /\[Pi Roam\]\(https:\/\/pi\.dev\)/);
	assert.match(readDocx.markdown, /- First bullet/);
	assert.match(readDocx.markdown, /1\. First step/);
	assert.match(readDocx.markdown, /\| Cache hit \| 94% \|/);

	// 2. XLSX write (sheets + long/duplicate sheet names) -> read round-trip
	const xlsxBuilt = generateXlsxBytes({
		sheets: [
			{
				name: "Revenue / Forecast [2026] Extended Sheet Name",
				rows: [
					["Region", "Q1", "Q2"],
					["EMEA", 1200, 1450],
				],
			},
			{
				name: "Revenue / Forecast [2026] Extended Sheet Name",
				rows: [["Note"], ["Second tab"]],
			},
		],
	});
	assert.equal(xlsxBuilt.sheets.length, 2);
	assert.ok(xlsxBuilt.sheets[0]!.length <= 31);
	assert.notEqual(xlsxBuilt.sheets[0], xlsxBuilt.sheets[1]);

	const readXlsx = readOfficeDocument(xlsxBuilt.bytes, "/workspace/forecast.xlsx");
	assert.equal(readXlsx.format, "xlsx");
	assert.deepEqual(readXlsx.sheetNames, xlsxBuilt.sheets);
	assert.match(readXlsx.markdown, /\| EMEA \| 1200 \| 1450 \|/);

	// 3. ODS read via @e965/xlsx
	const wb = XLSX.utils.book_new();
	XLSX.utils.book_append_sheet(
		wb,
		XLSX.utils.aoa_to_sheet([
			["Host", "Cores"],
			["ms-r1", 12],
		]),
		"Hardware",
	);
	const odsBytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "ods" }) as ArrayBuffer);
	const readOds = readOfficeDocument(odsBytes, "/workspace/hosts.ods");
	assert.equal(readOds.format, "ods");
	assert.match(readOds.markdown, /## Hardware/);
	assert.match(readOds.markdown, /\| ms-r1 \| 12 \|/);

	// 4. PPTX read with slide titles, bullets, tables, and speaker notes
	const pptxBytes = buildSyntheticPptx();
	const readPptx = readOfficeDocument(pptxBytes, "/workspace/review.pptx");
	assert.equal(readPptx.format, "pptx");
	assert.equal(readPptx.slideCount, 2);
	assert.equal(readPptx.metadata?.title, "Q4 Deck");
	assert.match(readPptx.markdown, /## Slide 1: Q4 Architecture Review/);
	assert.match(readPptx.markdown, /- \*\*Zero-trust\*\* worker boundary/);
	assert.match(readPptx.markdown, /> \*\*Notes:\*\* Highlight ShadowRoot style isolation\./);
	assert.match(readPptx.markdown, /## Slide 2: Latency Metrics/);
	assert.match(readPptx.markdown, /\| Gateway \| 12ms \|/);

	// 5. Truncation & OLE2 rejection
	const truncated = readOfficeDocument(docxBytes, "/workspace/summary.docx", { maxChars: 40 });
	assert.equal(truncated.truncated, true);
	assert.match(truncated.markdown, /…\(truncated\)$/);

	const ole2Header = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
	assert.throws(() => readOfficeDocument(ole2Header, "/workspace/legacy.docx"), /Legacy OLE2/);

	// 6. Route round-trip
	const mach = ids.thing("dev-box", Machine);
	const spotStr = encodeOfficeShowSpot({ machine: mach, path: "/workspace/report.xlsx" });
	assert.deepEqual(officePaneRoute.parse([spotStr])?.value, { machine: mach, path: "/workspace/report.xlsx" });
});

it("exposes rcarmo__office__doc__* tools in Code Mode and registers Office FileTypes on the server", async () => {
	const isolated = await mkdtemp(join(tmpdir(), "office-isolated-"));
	const pluginDir = join(isolated, "office");
	await cp(ROOT, pluginDir, { recursive: true });
	await mkdir(join(pluginDir, "node_modules", "@e965"), { recursive: true });
	await cp(join(REPO_ROOT, "node_modules", "@e965", "xlsx"), join(pluginDir, "node_modules", "@e965", "xlsx"), {
		recursive: true,
	});
	await cp(join(REPO_ROOT, "node_modules", "fflate"), join(pluginDir, "node_modules", "fflate"), {
		recursive: true,
	});

	const server = await testServer({ plugins: [pluginDir, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	try {
		const typesReg = await server.host.registry(FileTypes, context);
		assert.equal(
			typesReg.value.get("docx")?.value.type,
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		);
		assert.equal(typesReg.value.get("ods")?.value.type, "application/vnd.oasis.opendocument.spreadsheet");
		assert.equal(typesReg.value.get("tsv")?.value.type, "text/tab-separated-values");

		const harness = await testHarness(
			server,
			{
				plugins: [pluginDir, TEST_PLACES, builtInPlugin("environments")],
				settings: "agent thing",
			},
			context,
		);
		try {
			const explicitMachine = ids.thing("local", Machine);
			let toolPayload = "";
			harness.respond([
				() =>
					fauxAssistantMessage(
						fauxToolCall(CODEMODE_TOOL_NAME, {
							code: `
								const xlsx = await tools.rcarmo__office__doc__write_xlsx({
									path: "reports/budget.xlsx",
									markdown: "## Q1 Budget\\n| Team | Spend |\\n| --- | --- |\\n| Platform | 4200 |\\n"
								});
								const docx = await tools.rcarmo__office__doc__write_docx({
									path: "reports/memo.docx",
									title: "Platform Memo",
									markdown: "# Platform Memo\\n\\nApproved **budget** for Q1."
								});
								let defaultRefusals = 0;
								const replacement = { path: "reports/memo.docx", markdown: "Updated memo" };
								try {
									await tools.rcarmo__office__doc__write_xlsx({
										path: "reports/budget.xlsx",
										markdown: "| A | B |\\n| --- | --- |\\n| 1 | 2 |"
									});
								} catch (error) {
									if (String(error).includes("already exists")) defaultRefusals++;
								}
								try {
									await tools.rcarmo__office__doc__write_docx(replacement);
								} catch (error) {
									if (String(error).includes("already exists")) defaultRefusals++;
								}
								let overwriteRefused = false;
								try {
									await tools.rcarmo__office__doc__write_docx({
										path: "reports/memo.docx",
										markdown: "should fail",
										overwrite: false
									});
								} catch {
									overwriteRefused = true;
								}
								const readSheet = await tools.rcarmo__office__doc__read({ path: "reports/budget.xlsx" });
								const readMemo = await tools.rcarmo__office__doc__read({ path: "reports/memo.docx" });
								await tools.rcarmo__office__doc__write_docx({ ...replacement, overwrite: true });
								const updated = await tools.rcarmo__office__doc__read({ path: replacement.path });
								const opened = await tools.rcarmo__office__doc__open({
									path: xlsx.path,
									machine: "${explicitMachine}"
								});
								const closed = await tools.rcarmo__office__doc__close({
									path: xlsx.path
								});
								return { xlsx, docx, defaultRefusals, overwriteRefused, readSheet, readMemo, updated, opened, closed };
							`,
						}),
						{ stopReason: "toolUse" },
					),
				(req) => {
					toolPayload = JSON.stringify(req.messages.at(-1));
					return fauxAssistantMessage("Generated and verified Office documents.");
				},
			]);

			const turn = await harness.ask("Generate Q1 Office artifacts", context);
			assert.equal(turn.status, "done");
			const lastMsg = JSON.parse(toolPayload) as { content?: { text?: string }[] };
			const scriptJson = JSON.parse(lastMsg.content?.[1]?.text ?? "{}") as {
				xlsx: { path: string };
				updated: { markdown: string };
				defaultRefusals: number;
				overwriteRefused: boolean;
				readSheet: { markdown: string; sheetNames: string[] };
				readMemo: { markdown: string; metadata?: { title?: string } };
				opened: { opened: boolean };
				closed: { closed: boolean };
			};
			assert.equal(scriptJson.defaultRefusals, 2);
			assert.match(scriptJson.updated.markdown, /Updated memo/);
			assert.equal(scriptJson.overwriteRefused, true);
			assert.deepEqual(scriptJson.readSheet.sheetNames, ["Q1 Budget"]);
			assert.match(scriptJson.readSheet.markdown, /4200/);
			assert.equal(scriptJson.readMemo.metadata?.title, "Platform Memo");
			assert.match(scriptJson.readMemo.markdown, /Approved \*\*budget\*\* for Q1\./);
			assert.equal(scriptJson.opened.opened, true);
			assert.equal(scriptJson.closed.closed, true);

			const _admin = await server.client(await owner(server, context), context);
		} finally {
			await harness.close(context);
		}
	} finally {
		await server.close(context);
		await rm(isolated, { recursive: true, force: true });
	}
});
