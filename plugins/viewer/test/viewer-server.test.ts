import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	idOf,
	PI_WORKSPACE,
	ThingsList,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import {
	BROWSER_SKIP,
	Browser,
	builtInPlugin,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	TEST_PLACES,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { CODEMODE_TOOL_NAME, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stagePlugin } from "../../../scripts/lib/stage-plugin.ts";
import {
	classifyTreeItemKind,
	classifyViewerPath,
	instantiateStepwright,
	joinViewerPath,
	matchVendoredThreeAsset,
	parentViewerPath,
	parseGltfContainerMesh,
	parseObjBuffer,
	parsePlyBuffer,
	parseStlBuffer,
	VENDOR_THREE_MANIFEST,
	ViewerService,
} from "../contract.ts";
import { formatViewerSpot, parseViewerSpot } from "../contract.web.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

function makeCylinderStep(withColour: boolean): Uint8Array {
	const styleBlock = withColour
		? [
				"#61 = COLOUR_RGB('coral',0.9,0.35,0.2);",
				"#62 = FILL_AREA_STYLE_COLOUR('',#61);",
				"#63 = FILL_AREA_STYLE('',(#62));",
				"#64 = SURFACE_SIDE_STYLE('',(#63));",
				"#65 = SURFACE_STYLE_USAGE(.BOTH.,#64);",
				"#66 = PRESENTATION_STYLE_ASSIGNMENT((#65));",
				"#67 = STYLED_ITEM('',(#66),#57);",
			].join("\n")
		: "";

	const src = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Test Cylinder'),'2;1');
FILE_NAME('cyl.step','2026-12-24T00:00:00',(''),(''),'viewer','viewer','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1 = APPLICATION_CONTEXT('automotive design');
#2 = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);
#3 = PRODUCT_CONTEXT('',#1,'mechanical');
#4 = PRODUCT('Pin','Pin','',(#3));
#5 = PRODUCT_DEFINITION_FORMATION('','',#4);
#6 = PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');
#7 = PRODUCT_DEFINITION('design','',#5,#6);
#8 = PRODUCT_DEFINITION_SHAPE('','',#7);
#9 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
#10 = ( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );
#11 = ( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() );
#12 = UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),#9,'distance_accuracy_value','');
#13 = ( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#12)) GLOBAL_UNIT_ASSIGNED_CONTEXT((#9,#10,#11)) REPRESENTATION_CONTEXT('','3D') );
#20 = CARTESIAN_POINT('',(0.,0.,0.));
#21 = CARTESIAN_POINT('',(0.,0.,30.));
#22 = CARTESIAN_POINT('',(10.,0.,0.));
#23 = CARTESIAN_POINT('',(10.,0.,30.));
#24 = DIRECTION('',(0.,0.,1.));
#25 = DIRECTION('',(0.,0.,-1.));
#26 = DIRECTION('',(1.,0.,0.));
#27 = AXIS2_PLACEMENT_3D('',#20,#24,#26);
#28 = AXIS2_PLACEMENT_3D('',#21,#24,#26);
#29 = VERTEX_POINT('',#22);
#30 = VERTEX_POINT('',#23);
#31 = CIRCLE('',#27,10.);
#32 = CIRCLE('',#28,10.);
#33 = VECTOR('',#24,1.);
#34 = LINE('',#22,#33);
#35 = EDGE_CURVE('',#29,#29,#31,.T.);
#36 = EDGE_CURVE('',#30,#30,#32,.T.);
#37 = EDGE_CURVE('',#29,#30,#34,.T.);
#38 = ORIENTED_EDGE('',*,*,#35,.F.);
#39 = ORIENTED_EDGE('',*,*,#37,.T.);
#40 = ORIENTED_EDGE('',*,*,#36,.T.);
#41 = ORIENTED_EDGE('',*,*,#37,.F.);
#42 = ORIENTED_EDGE('',*,*,#35,.T.);
#43 = ORIENTED_EDGE('',*,*,#36,.F.);
#44 = EDGE_LOOP('',(#42));
#45 = EDGE_LOOP('',(#43));
#46 = EDGE_LOOP('',(#38,#39,#40,#41));
#47 = FACE_OUTER_BOUND('',#44,.T.);
#48 = FACE_OUTER_BOUND('',#45,.T.);
#49 = FACE_OUTER_BOUND('',#46,.T.);
#50 = PLANE('',#27);
#51 = PLANE('',#28);
#52 = CYLINDRICAL_SURFACE('',#27,10.);
#53 = ADVANCED_FACE('',(#47),#50,.F.);
#54 = ADVANCED_FACE('',(#48),#51,.T.);
#55 = ADVANCED_FACE('',(#49),#52,.T.);
#56 = CLOSED_SHELL('',(#53,#54,#55));
#57 = MANIFOLD_SOLID_BREP('PinBody',#56);
#58 = ADVANCED_BREP_SHAPE_REPRESENTATION('',(#57),#13);
#60 = SHAPE_DEFINITION_REPRESENTATION(#8,#58);
${styleBlock}
ENDSEC;
END-ISO-10303-21;
`;
	return new TextEncoder().encode(src);
}

it("parses binary/ASCII STL, OBJ, PLY, glTF, and STEP AP214 B-Rep models via stepwright WASM", async () => {
	const asciiStl = new TextEncoder().encode(
		[
			"solid tri",
			"facet normal 0 0 1",
			"  outer loop",
			"    vertex 0 0 0",
			"    vertex 10 0 0",
			"    vertex 0 20 0",
			"  endloop",
			"endfacet",
			"endsolid tri",
		].join("\n"),
	);
	const parsedAscii = parseStlBuffer(asciiStl.buffer);
	assert.equal(parsedAscii.triangles, 1);
	assert.deepEqual(parsedAscii.size, [10, 20, 0]);

	const binBuf = new ArrayBuffer(84 + 50);
	const dv = new DataView(binBuf);
	dv.setUint32(80, 1, true);
	dv.setFloat32(84 + 12, 0, true);
	dv.setFloat32(84 + 16, 0, true);
	dv.setFloat32(84 + 20, 0, true);
	dv.setFloat32(84 + 24, 5, true);
	dv.setFloat32(84 + 28, 0, true);
	dv.setFloat32(84 + 32, 0, true);
	dv.setFloat32(84 + 36, 0, true);
	dv.setFloat32(84 + 40, 8, true);
	dv.setFloat32(84 + 44, 3, true);
	const parsedBin = parseStlBuffer(binBuf);
	assert.equal(parsedBin.triangles, 1);
	assert.deepEqual(parsedBin.size, [5, 8, 3]);

	const objBytes = new TextEncoder().encode(["v 0 0 0", "v 4 0 0", "v 4 6 0", "v 0 6 0", "f 1 2 3 4"].join("\n"));
	const parsedObj = parseObjBuffer(objBytes.buffer);
	assert.equal(parsedObj.triangles, 2);
	assert.deepEqual(parsedObj.size, [4, 6, 0]);

	const plyBytes = new TextEncoder().encode(
		[
			"ply",
			"format ascii 1.0",
			"element vertex 3",
			"property float x",
			"property float y",
			"property float z",
			"property uchar red",
			"property uchar green",
			"property uchar blue",
			"element face 1",
			"property list uchar int vertex_indices",
			"end_header",
			"0 0 0 255 0 0",
			"2 0 0 0 255 0",
			"0 3 0 0 0 255",
			"3 0 1 2",
		].join("\n"),
	);
	const parsedPly = parsePlyBuffer(plyBytes.buffer);
	assert.equal(parsedPly.triangles, 1);
	assert.ok(parsedPly.colors && parsedPly.colors.length === 12);

	const posArr = new Float32Array([0, 0, 0, 2, 0, 0, 0, 4, 0]);
	const posB64 = Buffer.from(posArr.buffer).toString("base64");
	const gltfDoc = JSON.stringify({
		asset: { version: "2.0" },
		buffers: [{ uri: `data:application/octet-stream;base64,${posB64}`, byteLength: posArr.byteLength }],
		bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: posArr.byteLength }],
		accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
		meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
		nodes: [{ mesh: 0 }, { mesh: 0, translation: [2, 0, 0] }],
		scenes: [{ nodes: [0, 1] }],
	});
	const parsedGltf = parseGltfContainerMesh(new TextEncoder().encode(gltfDoc));
	assert.equal(parsedGltf.triangles, 2);
	assert.deepEqual(parsedGltf.size, [4, 4, 0]);

	const deepAssembly = {
		...JSON.parse(gltfDoc),
		nodes: Array.from({ length: 66 }, (_, i) => (i === 65 ? { mesh: 0 } : { children: [i + 1] })),
		scenes: [{ nodes: [0] }],
	};
	assert.throws(
		() => parseGltfContainerMesh(new TextEncoder().encode(JSON.stringify(deepAssembly))),
		/glTF scene graph exceeds complexity limit/,
	);

	const truncatedPly = new TextEncoder().encode(
		"ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n",
	);
	assert.throws(() => parsePlyBuffer(truncatedPly.buffer), /Truncated PLY body/);

	// Real STEP AP214 solid via `stepwright_wasm_bg.wasm`
	const wasmBytes = await readFile(join(ROOT, "vendor/stepwright/stepwright_wasm_bg.wasm"));
	const stepwright = await instantiateStepwright(wasmBytes);
	assert.ok(stepwright.version().length > 0);
	const brep = stepwright.tessellate(makeCylinderStep(true));
	assert.equal(brep.solids, 1);
	assert.ok(brep.triangles >= 100);
	assert.ok(Math.abs(brep.size[0] - 20) <= 1);
	assert.ok(Math.abs(brep.size[1] - 30) <= 1);
	assert.ok(Math.abs(brep.size[2] - 20) <= 1);
	assert.ok(brep.colors !== undefined, "extracts per-part STEP RGB colours");

	assert.deepEqual(parseViewerSpot(formatViewerSpot("slot:preview")), { kind: "slot", slot: "preview" });
	for (const path of ["/", "/work/part .stl ", "models/pin.step", "~/model %2F.stl", "../pin.step", ".", "..", "~"]) {
		const spot = { kind: "path" as const, path };
		assert.deepEqual(parseViewerSpot(formatViewerSpot(spot)), spot);
	}
	assert.equal(classifyViewerPath("housing.step").kind, "cad");
	assert.equal(classifyViewerPath("diagram.svg").kind, "svg");
	assert.equal(classifyTreeItemKind("part.stl", false), "cad");
	assert.equal(joinViewerPath("/work/src", "index.ts"), "/work/src/index.ts");
	assert.equal(parentViewerPath("/work/src"), "/work");
	assert.deepEqual(matchVendoredThreeAsset("nested/scene/_vendor/three/three.module.js"), { kind: "core" });
	assert.deepEqual(matchVendoredThreeAsset("_vendor/three/addons.js"), { kind: "addons" });
	assert.deepEqual(matchVendoredThreeAsset("_vendor/three/jsm/controls/OrbitControls.js"), {
		kind: "jsm",
		subPath: "controls/OrbitControls.js",
	});
	assert.equal(matchVendoredThreeAsset("_vendor/three/jsm/../../secret.js"), null);
	assert.equal(VENDOR_THREE_MANIFEST.three.module, "./_vendor/three/three.module.js");
});

it("serves fuzzy and step search, confines Read, and exposes Code Mode tools", async (test) => {
	const stageRoot = await mkdtemp(join(tmpdir(), "rcarmo-viewer-stage-"));
	test.after(() => rm(stageRoot, { recursive: true, force: true }));
	const stagedPlugin = await stagePlugin(stageRoot, "viewer");
	const server = await testServer({ plugins: [stageRoot, TEST_MODEL_PROVIDER, TEST_PLACES] }, context);
	test.after(() => server.close(context));
	const admin = await server.client(await owner(server, context), context);
	const machine = await admin.root(async (call) => {
		const ref = await call.get(ThingsList, { workspace: PI_WORKSPACE, kind: Machine.name, from: "" });
		const list = await ref.list.watch(call);
		try {
			const id = list.value.rows.map((row) => idOf(Machine, row)).find(Boolean);
			assert.ok(id);
			return id;
		} finally {
			await list.stop();
		}
	}, context);
	const folder = join(server.home, "drawing");
	const models = join(folder, "models");
	const outside = join(server.home, "outside");
	const housing = join(models, "housing.step");
	const notes = join(models, "notes.txt");
	const future = join(folder, "generated", "output.stl");
	const sceneDir = join(folder, "scene");
	await mkdir(join(sceneDir, "assets"), { recursive: true });
	await Promise.all([
		writeFile(
			join(sceneDir, "index.html"),
			`<!doctype html>
			<link rel="stylesheet" href="./assets/scene.css">
			<output>Loading</output>
			<script type="module">
				import { label } from './assets/scene.mjs';
				const buffer = await (await fetch('./assets/mesh.glb')).arrayBuffer();
				document.querySelector('output').textContent = [label, buffer.byteLength, self.origin].join(':');
			</script>`,
		),
		writeFile(join(sceneDir, "assets", "scene.css"), "output { color: rgb(1, 2, 3) } rect { fill: rgb(4, 5, 6) }"),
		writeFile(join(sceneDir, "local.txt"), "same directory"),
		writeFile(join(sceneDir, "assets", "scene.mjs"), 'export const label = "Studio";'),
		writeFile(join(sceneDir, "assets", "mesh.glb"), "glTF"),
		writeFile(
			join(sceneDir, "assets", "drawing.svg"),
			'<?xml-stylesheet type="text/css" href="./scene.css"?><svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
		),
	]);
	await mkdir(models, { recursive: true });
	await mkdir(outside);
	await Promise.all([
		writeFile(housing, "step data"),
		symlink(models, join(sceneDir, "other-folder")),
		writeFile(notes, "notes"),
		writeFile(join(outside, "confidential.step"), "not in the workspace"),
		symlink(outside, join(folder, "hop")),
		symlink(join(outside, "confidential.step"), join(folder, "confidential-link.step")),
	]);

	const harness = await testHarness(
		server,
		{
			plugins: [stagedPlugin, TEST_PLACES, builtInPlugin("environments")],
			settings: "agent thing",
			location: { machine, folder: folder as FolderPath },
		},
		context,
	);
	try {
		const workspace = harness.workspace;
		const reader = await server.client(
			await person(server, { name: "Reader", in: [workspace], role: "viewer" }, context),
			context,
		);
		const guest = await server.client(await person(server, { name: "Guest" }, context), context);
		await reader.root(async (call) => {
			const svc = await call.get(ViewerService, {});
			const args = { workspace, machine };
			const fuzzy = await svc.findFiles({ ...args, query: "hsng" }, call);
			assert.equal(fuzzy.machine, machine);
			assert.equal(fuzzy.rootFolder, folder);
			assert.equal(fuzzy.items[0]?.path, housing);
			assert.equal(fuzzy.items[0]?.displayPath, "models/housing.step");
			assert.ok(fuzzy.items[0]?.marks?.length);
			const relative = await svc.findFiles({ ...args, query: "models/" }, call);
			assert.deepEqual(new Set(relative.items.map((item) => item.path)), new Set([housing, notes]));
			const step = await svc.findFiles({ ...args, query: "~/drawing/models/no" }, call);
			assert.deepEqual(
				step.items.map((item) => item.path),
				[notes],
			);
			assert.equal((await svc.openCapability({ ...args, path: "models" }, call)).kind, "directory");
			assert.equal((await svc.openCapability({ ...args, path: "generated/output.stl" }, call)).status, "missing");
			assert.equal((await svc.statTarget({ ...args, path: future }, call)).status, "missing");
			await mkdir(join(folder, "generated"));
			await writeFile(future, "generated object");
			assert.equal((await svc.statTarget({ ...args, path: future }, call)).status, "ready");
			for (const query of ["confidential", "hop/", `${folder}/hop/`, `${outside}/`, "../outside/"]) {
				assert.deepEqual((await svc.findFiles({ ...args, query }, call)).items, [], query);
			}
			await assert.rejects(
				svc.findFiles({ ...args, folder: outside, query: "" }, call),
				/outside this place's folders/,
			);
			await assert.rejects(
				svc.findFiles({ ...args, folder: join(folder, "hop"), query: "" }, call),
				/outside this place's folders/,
			);
			await assert.rejects(
				svc.openCapability({ ...args, path: join(folder, "hop", "future.step") }, call),
				/outside this place's folders/,
			);
		}, context);
		await guest.root(async (call) => {
			const svc = await call.get(ViewerService, {});
			await assert.rejects(svc.findFiles({ workspace, machine, query: "" }, call));
		}, context);

		const scene = await reader.root(async (call) => {
			const svc = await call.get(ViewerService, {});
			return svc.openCapability({ workspace, machine, path: "scene" }, call);
		}, context);
		const sceneUrl = `http://127.0.0.1:${server.port}${scene.frameUrl}`;
		const topLevel = await fetch(sceneUrl);
		assert.equal(topLevel.status, 200);
		assert.match(
			topLevel.headers.get("content-security-policy") ?? "",
			/(?:^|; )sandbox allow-scripts allow-downloads;/,
		);
		assert.equal(topLevel.headers.get("referrer-policy"), "no-referrer");
		await topLevel.text();
		assert.equal(await (await fetch(new URL("local.txt", sceneUrl))).text(), "same directory");
		// The reader has access to both folders but this scene only has its own directory tree.
		assert.equal((await fetch(new URL("other-folder/notes.txt", sceneUrl))).status, 403);
		const asset = new URL("assets/mesh.glb", sceneUrl);
		const raw = await fetch(asset, { headers: { Range: "bytes=1-2" } });
		assert.equal(raw.status, 206);
		assert.equal(await raw.text(), "lT");
		const encoded = await fetch(`${asset}?encoding=base64`, { headers: { Origin: "null" } });
		assert.equal(encoded.headers.get("access-control-allow-origin"), "null");
		assert.equal((await encoded.json()).base64, "Z2xURg==");
		const named = await fetch(`${asset}?encoding=base64`, { headers: { Origin: "https://example.invalid" } });
		assert.equal(named.headers.get("access-control-allow-origin"), null);
		await named.arrayBuffer();
		const svgUrl = new URL("assets/drawing.svg", sceneUrl);
		const svg = await fetch(svgUrl);
		assert.equal(svg.status, 200);
		assert.match(svg.headers.get("content-security-policy") ?? "", /(?:^|; )sandbox;/);
		await svg.text();
		const single = await reader.root(async (call) => {
			const svc = await call.get(ViewerService, {});
			return svc.openCapability({ workspace, machine, path: "scene/assets/mesh.glb" }, call);
		}, context);
		const singleUrl = `http://127.0.0.1:${server.port}${single.frameUrl}`;
		assert.equal(await (await fetch(singleUrl)).text(), "glTF");
		assert.equal((await fetch(new URL("drawing.svg", singleUrl))).status, 403);

		if (!BROWSER_SKIP) {
			const browser = await Browser.start();
			try {
				await browser.open(sceneUrl);
				await browser.wait('document.querySelector("output")?.textContent === "Studio:4:null"');
				const color = await browser.evaluate('getComputedStyle(document.querySelector("output")).color');
				assert.equal(color, "rgb(1, 2, 3)");
				await browser.open(svgUrl.href);
				assert.equal(await browser.evaluate("self.origin"), "null");
				const fill = await browser.evaluate('getComputedStyle(document.querySelector("rect")).fill');
				assert.equal(fill, "rgb(4, 5, 6)");
			} finally {
				await browser.close();
			}
		}
		const wallTime = Date.now;
		let elapsed = 60 * 60 * 1000;
		const clock = test.mock.method(Date, "now", () => wallTime() + elapsed);
		try {
			const live = await fetch(sceneUrl);
			assert.equal(live.status, 200);
			await live.text();
			elapsed = 2 * 60 * 60 * 1000;
			const expired = await fetch(sceneUrl);
			assert.equal(expired.status, 404);
			assert.match(await expired.text(), /Viewer capability expired or not found/);
		} finally {
			clock.mock.restore();
		}

		let toolOutput = "";
		harness.respond([
			() =>
				fauxAssistantMessage(
					fauxToolCall(CODEMODE_TOOL_NAME, {
						code: `
								const vendor = await tools.rcarmo__viewer__view__vendor({});
								const reloaded = await tools.rcarmo__viewer__view__reload({ slot: "preview" });
								const closed = await tools.rcarmo__viewer__view__close({ slot: "preview" });
								return { vendor, reloaded, closed };
							`,
					}),
					{ stopReason: "toolUse" },
				),
			(req) => {
				toolOutput = JSON.stringify(req.messages.at(-1));
				return fauxAssistantMessage("Viewer ready.");
			},
		]);

		const turn = await harness.ask("Check viewer vendor", context);
		assert.equal(turn.status, "done");
		assert.match(toolOutput, /three\.module\.js/);
		assert.match(toolOutput, /\\"reloaded\\":true/);
		assert.match(toolOutput, /\\"closed\\":true/);
	} finally {
		await harness.close(context);
	}
});
