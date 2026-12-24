import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { deflateRawSync } from "node:zlib";
import { MAX_DIAGRAM_BYTES } from "../contract.ts";
import { decodeBytes, parseDiagram } from "../mxgraph-xml.ts";

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");
const xml = fixture("example.drawio");
const bare = xml.slice(xml.indexOf("<mxGraphModel>"), xml.indexOf("</diagram>"));

it("inspects uncompressed, multi-page compressed, bare and SVG-wrapped diagrams", () => {
	const plain = parseDiagram(xml).inspection;
	assert.equal(plain.format, "mxfile");
	assert.deepEqual(
		plain.pages.map(({ id, name, cells, nodeCount, edgeCount }) => [id, name, cells, nodeCount, edgeCount]),
		[["overview", "Overview", 5, 2, 1]],
	);
	assert.deepEqual(plain.pages[0]?.nodes[1], {
		id: "server",
		label: "Service",
		parent: "1",
		geometry: { x: 220, y: 20, width: 120, height: 50 },
	});
	assert.deepEqual(plain.pages[0]?.edges[0], {
		id: "connection",
		parent: "1",
		source: "client",
		target: "server",
		geometry: {},
	});
	assert.equal(parseDiagram(bare).inspection.format, "mxGraphModel");
	const compressed = parseDiagram(fixture("compressed.dio")).inspection;
	assert.deepEqual(
		compressed.pages.map((p) => p.encoding),
		["deflate", "xml"],
	);
	assert.deepEqual(compressed.pages[0]?.nodes, plain.pages[0]?.nodes);
	assert.equal(parseDiagram(fixture("example.drawio.svg")).inspection.format, "svg");
	assert.equal(parseDiagram(`<svg content="${encodeURIComponent(xml)}"/>`).xml, xml.trim());
});

it("refuses malformed, unsafe and oversized diagrams", () => {
	assert.throws(() => parseDiagram("<mxfile><diagram></mxfile>"), /unexpected close tag/);
	assert.throws(() => parseDiagram("<mxfile><diagram>YQ==</diagram></mxfile>"), /inflate/);
	assert.throws(() => parseDiagram("<svg/>"), /does not contain/);
	assert.throws(
		() => parseDiagram('<!DOCTYPE mxfile [<!ENTITY x SYSTEM "file:///etc/hosts">]><mxfile>&x;</mxfile>'),
		/document types/,
	);
	assert.throws(() => parseDiagram("<svg><script>alert(1)</script></svg>"), /active content/);
	assert.throws(() => parseDiagram('<svg onload="abc"/>'), /active content/);
	assert.throws(
		() =>
			parseDiagram(
				xml.replace('value="Client"', 'value="&lt;a href=&quot;java&amp;#x73;cript:go()&quot;&gt;A&lt;/a&gt;"'),
			),
		/active content/,
	);
	assert.throws(() => parseDiagram(xml.replace('source="client"', 'source="missing"')), /source reference/);
	assert.throws(() => parseDiagram(xml.replace('id="server"', 'id="client"')), /duplicate cell/);
	assert.throws(
		() => parseDiagram(xml.replace('vertex="1" parent="1"', 'vertex="1" parent="client"')),
		/Parent cycle/,
	);
	assert.throws(() => parseDiagram(xml.replace('width="120"', 'width="NaN"')), /geometry width/);
	assert.throws(() => parseDiagram(xml.replace('parent="0"', 'parent="1"')), /root cell/);
	assert.throws(() => decodeBytes(new Uint8Array([0xff, 0x00])), /encoded data/);
	assert.throws(() => parseDiagram(" ".repeat(MAX_DIAGRAM_BYTES + 1)), /2 MiB/);
	const bomb = deflateRawSync(Buffer.alloc(9 * 1024 * 1024, 97)).toString("base64");
	assert.throws(() => parseDiagram(`<mxfile><diagram>${bomb}</diagram></mxfile>`), /XML size limit/);
});

it("caps inspection output without skipping validation of later cells", () => {
	const many = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${Array.from({ length: 270 }, (_, i) => `<mxCell id="a${i}" vertex="1" parent="1"/>`).join("")}</root></mxGraphModel>`;
	const { inspection } = parseDiagram(many);
	assert.equal(inspection.truncated, true);
	assert.equal(inspection.pages[0]?.nodeCount, 270);
	assert.equal(inspection.pages[0]?.nodes.length, 250);
	assert.throws(() => parseDiagram(many.replace('id="a269"', 'id="1"')), /duplicate cell/);
});
