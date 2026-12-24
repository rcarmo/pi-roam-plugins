import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as ctx, forbidden } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FileViewers, type ViewedFile, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { fireEvent, waitFor } from "@testing-library/dom";
import { type DiagramSnapshot, type DiagramTarget, DrawioService, FRAME_ROUTE, MAX_EXPORT_BYTES } from "../contract.ts";
import { filesTarget, framePages, imageExportResult } from "../protocol.ts";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const workspace = ids.session("drawio");
const machine = ids.thing("build-host", Machine);
const token = "a".repeat(48);
const frame = `${FRAME_ROUTE}/${token}/index.html?embed=1`;
const xml = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
const revision = "b".repeat(64);
const noOp = (_status: ViewerStatus) => {};

function fileNamed(name: string): ViewedFile {
	return {
		name,
		path: `/workspace/${name}`,
		size: 96,
		text: async () => xml,
		url: async () => `/x/pi.files/download/${workspace}/${machine}/workspace/${name}?token=unused`,
		page: async () => {
			throw new Error("Draw.io must not serve a file as an HTML page");
		},
	};
}

function Viewer({ file }: { file: ViewedFile }) {
	const viewers = useRegistry(FileViewers);
	const entry = [...(viewers?.values() ?? [])].find(({ value }) =>
		value.extensions.includes(file.name.split(".").at(-1) ?? ""),
	);
	if (!entry) return null;
	const Component = entry.value.component;
	return (
		<div data-holds={entry.value.holds}>
			<Component file={file} onStatus={noOp} />
		</div>
	);
}

function pageFor(
	open: (target: DiagramTarget) => Promise<DiagramSnapshot>,
	writes: { content: string; expected: string }[],
) {
	return pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			serve: [
				{
					serve: (host) =>
						host.serve(
							DrawioService,
							() => ({
								open,
								save: async ({ content, expected }) => {
									writes.push({ content, expected });
									return writes.length === 1
										? { ok: true as const, revision: "c".repeat(64) }
										: { ok: false as const, conflict: true as const };
								},
							}),
							{ admit: () => constant(allow({})) },
						),
				},
			],
			builtIns: [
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
			],
			facets: [{ name: "rcarmo.drawio", facet: web }],
			address: "/",
		},
		ctx,
	);
}

function broadcast(data: string, origin: string, source: Window | null, ports: MessagePort[] = []) {
	// Use a real Node MessageChannel for the bound protocol; emulate the sandboxed document's initial delivery.
	const event = new Event("message");
	Object.defineProperties(event, {
		data: { value: data },
		source: { value: source },
		origin: { value: origin },
		ports: { value: ports },
	});
	window.dispatchEvent(event);
}

async function connect(loadDetails?: Record<string, unknown>) {
	const iframe = await waitFor(() => {
		const result = document.querySelector("iframe");
		assert.ok(result);
		return result;
	});
	assert.equal(iframe.getAttribute("sandbox"), "allow-scripts");
	assert.equal(iframe.getAttribute("referrerpolicy"), "no-referrer");
	const channel = new MessageChannel();
	const all: Record<string, unknown>[] = [];
	channel.port1.onmessage = ({ data }) => all.push(JSON.parse(data));
	const send = (msg: Record<string, unknown>) => channel.port1.postMessage(JSON.stringify(msg));
	const ack = JSON.stringify({ event: "drawio-connect", token });
	broadcast(ack, "null", window, [channel.port2]);
	broadcast(ack, location.origin, iframe.contentWindow, [channel.port2]);
	send({ event: "save", xml });
	broadcast(ack, "null", iframe.contentWindow, [channel.port2]);
	send({ event: "init" });
	await waitFor(() => assert.equal(all[0]?.action, "load"));
	assert.equal(all[0]?.xml, xml);
	send({ event: "load", ...loadDetails });
	await waitFor(() => assert.ok(document.querySelector('[data-drawio-status="ready"]')));
	return {
		send,
		image: (response: Record<string, unknown>) => channel.port1.postMessage(response),
		all,
		close: () => {
			channel.port1.close();
			channel.port2.close();
		},
	};
}

it("binds one opaque iframe, saves, and blocks further writes after a conflict", async () => {
	const writes: { content: string; expected: string }[] = [];
	const file = fileNamed("test.drawio");
	const page = await pageFor(async (requested) => {
		assert.deepEqual(requested, { workspace, machine, path: file.path });
		return { writable: true, xml, revision, frame };
	}, writes);
	try {
		page.render(<Viewer file={file} />);
		const port = await connect();
		try {
			broadcast(
				JSON.stringify({ event: "save", xml }),
				"null",
				document.querySelector("iframe")?.contentWindow ?? null,
			);
			port.send({ event: "autosave", xml });
			await waitFor(() => assert.ok(document.querySelector('[data-drawio-status="unsaved"]')));
			assert.deepEqual(writes, []);
			port.send({ event: "save", xml });
			await waitFor(() => assert.ok(document.querySelector('[data-drawio-status="saved"]')));
			assert.deepEqual(writes[0], { content: xml, expected: revision });
			port.send({ event: "save", xml });
			await waitFor(() =>
				assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /changed on disk/),
			);
			assert.deepEqual(writes[1], { content: xml, expected: "c".repeat(64) });
			port.send({ event: "save", xml });
			await new Promise((resolve) => setTimeout(resolve, 30));
			assert.equal(writes.length, 2);
			assert.deepEqual(page.errors, []);
		} finally {
			port.close();
		}
	} finally {
		await page.close(ctx);
	}
});

it("regenerates native SVG with a correlated export response; read-only frames cannot write", async () => {
	for (const writable of [true, false]) {
		const writes: { content: string; expected: string }[] = [];
		const page = await pageFor(async () => ({ writable, xml, revision, frame }), writes);
		try {
			page.render(<Viewer file={fileNamed("test.dio.svg")} />);
			const port = await connect();
			try {
				port.send({ event: "save", xml });
				if (writable) {
					const request = await waitFor(() => {
						const req = port.all.find(({ action }) => action === "export");
						assert.ok(req);
						return req;
					});
					assert.equal(request.format, "xmlsvg");
					port.send({ event: "export", format: "svg", message: { piSaveId: 99 }, data: "ignored" });
					assert.deepEqual(writes, []);
					port.send({ event: "autosave", xml }); // A new edit while the SVG snapshot was rendering.
					port.send({ event: "export", format: "svg", message: request, data: "<svg/>" });
					await waitFor(() => {
						assert.deepEqual(writes, [{ content: "<svg/>", expected: revision }]);
						assert.ok(document.querySelector('[data-drawio-status="unsaved"]'));
					});
				} else {
					assert.match(document.body.textContent ?? "", /Read only/);
					assert.equal(port.all[0]?.autosave, 0);
					await new Promise((resolve) => setTimeout(resolve, 30));
					assert.deepEqual(writes, []);
					assert.equal(port.all.length, 1);
				}
				assert.deepEqual(page.errors, []);
			} finally {
				port.close();
			}
		} finally {
			await page.close(ctx);
		}
	}
});

it("lists decoded pages as text and selects them without requesting a save", async () => {
	const writes: { content: string; expected: string }[] = [];
	const page = await pageFor(async () => ({ writable: false, xml, revision, frame }), writes);
	try {
		page.render(<Viewer file={fileNamed("test.drawio")} />);
		const port = await connect({ piPages: ["Overview", "<b>Draft</b>", ""], currentPage: 0 });
		try {
			const select = document.querySelector("select");
			assert.ok(select);
			assert.deepEqual(
				[...select.options].map((option) => option.text),
				["Overview", "<b>Draft</b>", "Page 3"],
			);
			assert.equal(select.value, "0");
			fireEvent.change(select, { target: { value: "1" } });
			await waitFor(() => assert.deepEqual(port.all[1], { action: "drawio-select-page", index: 1 }));
			port.send({ event: "drawio-page", index: 99 });
			port.send({ event: "drawio-page", index: 1 });
			port.send({ event: "save", xml });
			await waitFor(() => assert.equal(select.value, "1"));
			assert.ok(document.querySelector('[data-drawio-status="ready"]'));
			assert.deepEqual(writes, []);
			assert.deepEqual(page.errors, []);
		} finally {
			port.close();
		}
	} finally {
		await page.close(ctx);
	}
});

it("ignores single-page, malformed or oversized page lists from the frame", () => {
	assert.equal(framePages({ piPages: ["Only"], currentPage: 0 }), undefined);
	assert.equal(framePages({ piPages: ["First", 5], currentPage: 0 }), undefined);
	assert.equal(framePages({ piPages: ["First", "Last"], currentPage: -1 }), undefined);
	assert.equal(framePages({ piPages: Array(101).fill("Page"), currentPage: 3 }), undefined);
});

it("downloads only a correlated image and leaves read-only save state unchanged", async (test) => {
	const writes: { content: string; expected: string }[] = [];
	const page = await pageFor(async () => ({ writable: false, xml, revision, frame }), writes);
	try {
		const clicked: string[] = [];
		const anchors = Object.getPrototypeOf(document.createElement("a"));
		test.mock.method(anchors, "click", function (this: HTMLAnchorElement) {
			clicked.push(this.download);
		});
		const url = test.mock.method(URL, "createObjectURL", () => "blob:standalone-export");
		test.mock.method(URL, "revokeObjectURL", () => {});
		page.render(<Viewer file={fileNamed("test.drawio.svg")} />);
		const port = await connect();
		try {
			const svg = document.querySelector<HTMLButtonElement>(".drawio-export-svg");
			const png = document.querySelector<HTMLButtonElement>(".drawio-export-png");
			assert.ok(svg && png);
			fireEvent.click(svg);
			await waitFor(() => assert.deepEqual(port.all[1], { action: "drawio-export-image", id: 1, format: "svg" }));
			assert.ok(svg.disabled && png.disabled);
			const blob = new Blob(["<svg/>"], { type: "image/svg+xml" });
			port.image({ event: "drawio-image", id: 2, format: "svg", blob });
			port.image({ event: "drawio-image", id: 1, format: "svg", blob });
			await waitFor(() => {
				assert.deepEqual(clicked, ["test-export.svg"]);
				assert.ok(!png.disabled);
			});
			assert.equal(url.mock.callCount(), 1);
			fireEvent.click(png);
			await waitFor(() => assert.deepEqual(port.all[2], { action: "drawio-export-image", id: 2, format: "png" }));
			port.image({ event: "drawio-image", id: 2, format: "png" });
			await waitFor(() =>
				assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /Could not export/),
			);
			assert.equal(url.mock.callCount(), 1);
			assert.ok(!png.disabled && document.querySelector('[data-drawio-status="ready"]'));
			assert.deepEqual(writes, []);
			assert.deepEqual(page.errors, []);
		} finally {
			port.close();
		}
	} finally {
		await page.close(ctx);
	}
});

it("rejects image payloads with invalid MIME or excessive size", () => {
	const pending = { id: 1, format: "png" } as const;
	const result = { event: "drawio-image", id: 1, format: "png" };
	assert.equal(imageExportResult({ ...result, blob: new Blob(["<html/>"], { type: "text/html" }) }, pending), null);
	const huge = new Blob([new Uint8Array(MAX_EXPORT_BYTES + 1)], { type: "image/png" });
	assert.equal(imageExportResult({ ...result, blob: huge }, pending), null);
});

it("reports unreadable diagrams without mounting an iframe", async () => {
	const page = await pageFor(async () => {
		throw forbidden("Machine access denied");
	}, []);
	try {
		page.render(<Viewer file={fileNamed("unreadable.dio")} />);
		await waitFor(() =>
			assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /Machine access denied/),
		);
		assert.ok(document.querySelector("iframe") === null);
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(ctx);
	}
});

it("keeps Source for ordinary SVG and previews only through an inert image", async (test) => {
	const page = await pageFor(async () => {
		throw new Error("Plain SVG must not call DrawioService");
	}, []);
	const fetch = test.mock.method(
		globalThis,
		"fetch",
		async () => new Response("<svg><script>alert(1)</script></svg>"),
	);
	const blob = test.mock.method(URL, "createObjectURL", () => "blob:drawio-test");
	try {
		page.render(<Viewer file={fileNamed("plain.svg")} />);
		await waitFor(() =>
			assert.equal(document.querySelector("img.drawio-image")?.getAttribute("src"), "blob:drawio-test"),
		);
		assert.equal(fetch.mock.callCount(), 1);
		assert.equal(blob.mock.callCount(), 1);
		assert.equal(document.querySelector("[data-holds]")?.getAttribute("data-holds"), "text");
		assert.ok(document.querySelector("iframe, svg script") === null);
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(ctx);
	}
});

it("rejects ambiguous Download URLs without a default machine guess", () => {
	assert.equal(
		filesTarget(
			`https://else.test/x/pi.files/download/${workspace}/${machine}/bad.drawio`,
			"https://pi.test",
			"/bad.drawio",
		),
		undefined,
	);
	assert.equal(
		filesTarget(`/x/pi.files/download/${workspace}/${machine}/other.drawio`, "https://pi.test", "/bad.drawio"),
		undefined,
	);
});
