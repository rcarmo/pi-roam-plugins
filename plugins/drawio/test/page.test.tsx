// roam-test: server shared/test/scheme.node.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as ctx, deny, forbidden } from "@earendil-works/pi-roam/v1";
import { PiKeys } from "@earendil-works/pi-roam/v1/commands";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { useHostedRoute, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { FileViewers, type ViewedFile, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { waitFor, within } from "@testing-library/dom";
import {
	sidePaneId,
	TabNameReporters,
	TestSessionTabsProvider,
	tabArea,
} from "../../../shared/pane-close/test/tabs.tsx";
import { sendStandIn } from "../../../shared/send-to-agent/test/stand-in.ts";
import { fixturePage, type StandIn, standIn, standInValue } from "../../../shared/test/component.ts";
import { machineDirectoryStandIn } from "../../../shared/test/machines.ts";
import { checkPaneChrome } from "../../../shared/test/pane-chrome.ts";
import {
	type DiagramSnapshot,
	type DiagramTarget,
	type DrawioDiagramId,
	DrawioDiagramKind,
	DrawioPaneClose,
	type DrawioPaneCloseEvent,
	DrawioService,
	FRAME_ROUTE,
	MAX_EXPORT_BYTES,
} from "../contract.ts";
import { DrawioPane, drawioRoute } from "../contract.web.ts";
import { filesTarget, framePages, imageExportResult } from "../protocol.ts";
import web, { DrawioSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const workspace = ids.session("drawio");
const machine = ids.thing("build-host", Machine);
const token = "a".repeat(48);
const frame = `${FRAME_ROUTE}/${token}/index.html?embed=1`;
const xml = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
const revision = "b".repeat(64);
const noOp = (_status: ViewerStatus) => {};
const noRouteChange = () => {};

function SideDiagram({ piece }: { piece: readonly string[] }) {
	const route = useHostedRoute(drawioRoute, piece, noRouteChange);
	return <DrawioSidePane conversation={ROOT_CONVERSATION} route={route} session={workspace} />;
}

const BUILT_INS = [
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
	standIns: readonly StandIn[] = [],
	diagram?: DrawioDiagramId,
) {
	return fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [
					{
						workspace,
						kind: ids.kind("pi.sessions.session"),
						name: "Draw.io",
						things: diagram
							? [
									{
										thing: diagram,
										name: "Fixture diagram",
										kind: DrawioDiagramKind.name,
										ticks: ["read", "write"],
									},
								]
							: [],
					},
				],
			},
			serve: [
				PI_KEYS,
				machineDirectoryStandIn(),
				...standIns,
				{
					serve: (host) => {
						host.serve(
							DrawioService,
							() => ({
								open,
								resolve: async ({ path }) => ({ path }),
								save: async ({ content, expected }) => {
									writes.push({ content, expected });
									return writes.length === 1
										? { ok: true as const, revision: "c".repeat(64) }
										: { ok: false as const, conflict: true as const };
								},
							}),
							{ admit: () => constant(allow({})) },
						);
					},
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.drawio", facet: web }],
			address: "/",
		},
		ctx,
	);
}

function broadcast(data: string, origin: string, source: Window | null, ports: MessagePort[] = []) {
	// Use a real browser MessageChannel; emulate only the sandboxed document's initial delivery.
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
	channel.port1.onmessage = ({ data }) => {
		const message = JSON.parse(data);
		if (message.event !== "test-checkpoint") all.push(message);
	};
	const send = (msg: Record<string, unknown>) => channel.port1.postMessage(JSON.stringify(msg));
	// A round trip through the same FIFO drains preceding messages in both directions.
	const checkpoint = JSON.stringify({ event: "test-checkpoint" });
	const flush = () =>
		new Promise<void>((resolve) => {
			const answer = ({ data }: MessageEvent) => {
				if (data !== checkpoint) return;
				channel.port1.removeEventListener("message", answer);
				resolve();
			};
			channel.port1.addEventListener("message", answer);
			channel.port1.postMessage(checkpoint);
		});
	channel.port2.addEventListener("message", ({ data }) => {
		if (data === checkpoint) channel.port2.postMessage(checkpoint);
	});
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
		flush,
		image: (response: Record<string, unknown>) => channel.port1.postMessage(response),
		all,
		close: () => {
			channel.port1.close();
			channel.port2.close();
		},
	};
}

it("previews the current writable page in the session and leaves a dirty diagram open", async () => {
	const path = "/workspace/review.drawio";
	const piece = drawioRoute.format({ machine, path });
	const id = sidePaneId(DrawioPane.part, piece);
	const another = sidePaneId(DrawioPane.part, drawioRoute.format({ machine, path: "/workspace/another.drawio" }));
	const { tabs, closed } = tabArea(another, [id]);
	let emit: ((value: { id: number }) => void) | undefined;
	const page = await pageFor(
		async () => ({ writable: true, xml, revision, frame }),
		[],
		[
			sendStandIn(workspace),
			{
				session: workspace,
				serve: (host) =>
					host.serve(
						DrawioPaneClose,
						(_params, _principal, _admitted, self) => {
							const event = self.events<{ id: number }>();
							emit = (value) => event.emit(value);
							return { requested: () => event };
						},
						{ admit: () => constant(allow({ granted: ["read"] })) },
					),
			},
		],
	);
	try {
		page.render(
			<>
				<TestSessionTabsProvider value={tabs}>
					<SideDiagram piece={piece} />
				</TestSessionTabsProvider>
				<TabNameReporters part={DrawioPane.part} pieces={[piece]} session={workspace} tabs={tabs} />
			</>,
		);
		const port = await connect({ piPage: { index: 0, name: "Overview" } });
		try {
			const trigger = await page.screen.findByRole("button", { name: "Send to Agent" });
			await page.user.click(trigger);
			const preview = () => document.querySelector("[data-pane-send-preview]")?.textContent;
			await waitFor(() => assert.equal(preview(), `Diagram: ${path}\nCurrent page: Page 1 — Overview`));
			port.send({ event: "drawio-page", index: 1, name: "Review" });
			port.send({ event: "autosave", xml });
			await waitFor(() => assert.ok(document.querySelector('[data-drawio-status="unsaved"]')));
			assert.match(preview() ?? "", /Overview$/);
			await page.user.keyboard("{Escape}");
			await waitFor(() => assert.equal(preview(), undefined));
			const save = page.screen.getByRole("button", { name: "Save" });
			assert.equal(save.getAttribute("data-hierarchy"), "primary");
			await checkPaneChrome(page, save.parentElement!, [
				page.screen.getByRole("button", { name: "Export PNG" }),
				page.screen.getByRole("button", { name: "Export SVG" }),
				trigger,
				save,
			]);
			await page.user.click(trigger);
			await waitFor(() =>
				assert.equal(preview(), `Diagram: ${path}\nCurrent page: Page 2 — Review\nThe diagram has unsaved edits.`),
			);
			await waitFor(() => {
				assert.ok(emit);
				if (closed.length === 0) emit({ id: 1 });
				assert.deepEqual(closed, [[another]]);
			});
			port.send({ event: "save", xml });
			await waitFor(() => assert.ok(document.querySelector('[data-drawio-status="saved"]')));
			emit?.({ id: 2 });
			await waitFor(() => assert.deepEqual(closed, [[another], [another, id]]));
			assert.deepEqual(page.errors, []);
		} finally {
			port.close();
		}
	} finally {
		await page.close(ctx);
	}
});

it("binds one opaque iframe, saves, and blocks further writes after a conflict", async () => {
	const writes: { content: string; expected: string }[] = [];
	const file = fileNamed("test.drawio");
	let opens = 0;
	const page = await pageFor(async (requested) => {
		opens++;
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
			const save = page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
			await page.user.click(save);
			await waitFor(() => assert.deepEqual(port.all[1], { action: "invokeAction", actionName: "save" }));
			port.send({ event: "save", xml });
			await waitFor(() => assert.ok(document.querySelector('[data-drawio-status="saved"]')));
			assert.deepEqual(writes[0], { content: xml, expected: revision });
			port.send({ event: "save", xml });
			await waitFor(() =>
				assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /changed on disk/),
			);
			assert.deepEqual(writes[1], { content: xml, expected: "c".repeat(64) });
			assert.ok(save.disabled);
			port.send({ event: "save", xml });
			await port.flush();
			await page.loaded();
			assert.equal(writes.length, 2);
			const previousFrame = document.querySelector("iframe");
			const opensBeforeReload = opens;
			await page.user.click(page.screen.getByRole("button", { name: "Reload from disk" }));
			assert.equal(opens, opensBeforeReload);
			await page.user.click(await page.screen.findByRole("button", { name: "Discard edits and reload" }));
			await waitFor(() => {
				assert.ok(opens > opensBeforeReload);
				const nextFrame = document.querySelector("iframe");
				assert.ok(nextFrame && nextFrame !== previousFrame);
				assert.ok(!page.screen.queryByRole("alert"));
			});
			assert.ok(page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled);
			assert.deepEqual(page.errors, []);
		} finally {
			port.close();
		}
	} finally {
		await page.close(ctx);
	}
});

it("regenerates native SVG with a correlated export response and preserves newer edits", async () => {
	const writes: { content: string; expected: string }[] = [];
	const page = await pageFor(async () => ({ writable: true, xml, revision, frame }), writes);
	try {
		page.render(<Viewer file={fileNamed("test.dio.svg")} />);
		const port = await connect();
		try {
			port.send({ event: "save", xml });
			const request = await waitFor(() => {
				const req = port.all.find(({ action }) => action === "export");
				assert.ok(req);
				return req;
			});
			assert.equal(request.format, "xmlsvg");
			assert.ok(page.screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled);
			port.send({ event: "export", format: "svg", message: { piSaveId: 99 }, data: "ignored" });
			await port.flush();
			assert.deepEqual(writes, []);
			port.send({ event: "autosave", xml }); // A new edit while the SVG snapshot was rendering.
			port.send({ event: "export", format: "svg", message: request, data: "<svg/>" });
			await waitFor(() => {
				assert.deepEqual(writes, [{ content: "<svg/>", expected: revision }]);
				assert.ok(document.querySelector('[data-drawio-status="unsaved"]'));
			});
			assert.deepEqual(page.errors, []);
		} finally {
			port.close();
		}
	} finally {
		await page.close(ctx);
	}
});

it("does not export or write a native SVG when a read-only frame requests a save", async () => {
	const writes: { content: string; expected: string }[] = [];
	const page = await pageFor(async () => ({ writable: false, xml, revision, frame }), writes);
	try {
		page.render(<Viewer file={fileNamed("test.dio.svg")} />);
		const port = await connect();
		try {
			assert.match(document.body.textContent ?? "", /Read only/);
			assert.equal(port.all[0]?.autosave, 0);
			port.send({ event: "save", xml });
			await port.flush();
			await page.loaded();
			assert.deepEqual(writes, []);
			assert.equal(port.all.length, 1);
			assert.deepEqual(page.errors, []);
		} finally {
			port.close();
		}
	} finally {
		await page.close(ctx);
	}
});

it("lists decoded pages as text and selects them without requesting a save", async () => {
	const writes: { content: string; expected: string }[] = [];
	const page = await pageFor(async () => ({ writable: false, xml, revision, frame }), writes);
	try {
		page.render(<Viewer file={fileNamed("test.drawio")} />);
		const port = await connect({ piPages: ["Overview", "<b>Draft</b>", ""], currentPage: 0 });
		try {
			const picker = page.screen.getByRole("combobox", { name: "Page" });
			assert.match(picker.textContent ?? "", /Overview/);
			assert.ok(!page.screen.queryByRole("button", { name: "Save" }));
			picker.focus();
			await page.user.keyboard("{Enter}");
			const list = within(await page.screen.findByRole("listbox"));
			assert.deepEqual(
				list.getAllByRole("option").map((option) => option.textContent),
				["Overview", "<b>Draft</b>", "Page 3"],
			);
			assert.equal(list.getByRole("option", { name: "Overview", selected: true }).textContent, "Overview");
			await page.user.keyboard("{Escape}");
			await waitFor(() => {
				assert.ok(!page.screen.queryByRole("listbox"));
				assert.ok(document.activeElement === picker);
			});
			assert.equal(port.all.length, 1);
			await page.user.keyboard("{Enter}");
			await page.user.click(await page.screen.findByRole("option", { name: "<b>Draft</b>" }));
			await waitFor(() => assert.deepEqual(port.all[1], { action: "drawio-select-page", index: 1 }));
			assert.match(picker.textContent ?? "", /Overview/, "selection waits for the frame to acknowledge it");
			port.send({ event: "drawio-page", index: 99 });
			port.send({ event: "drawio-page", index: 1 });
			port.send({ event: "save", xml });
			await waitFor(() => {
				assert.match(picker.textContent ?? "", /<b>Draft<\/b>/);
				assert.ok(document.activeElement === picker);
			});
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
			const svg = page.screen.getByRole<HTMLButtonElement>("button", { name: "Export SVG" });
			const png = page.screen.getByRole<HTMLButtonElement>("button", { name: "Export PNG" });
			await page.user.click(svg);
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
			await page.user.click(png);
			await waitFor(() => assert.deepEqual(port.all[2], { action: "drawio-export-image", id: 2, format: "png" }));
			port.image({ event: "drawio-image", id: 2, format: "png" });
			await waitFor(() => assert.match(page.screen.getByRole("alert").textContent ?? "", /Could not export/));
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

it("fetches frame assets in the signed-in page and refuses paths outside the bundle", async (test) => {
	const page = await pageFor(async () => ({ writable: true, xml, revision, frame }), []);
	const fetched: string[] = [];
	const fetch = globalThis.fetch;
	test.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (!url.includes("/frame/")) return fetch(input, init);
		fetched.push(url);
		assert.equal(init?.credentials, "same-origin");
		return Promise.resolve(new Response("asset", { headers: { "content-type": "text/javascript" } }));
	});
	try {
		page.render(<Viewer file={fileNamed("assets.drawio")} />);
		const iframe = await waitFor(() => {
			const result = document.querySelector("iframe");
			assert.ok(result);
			return result;
		});
		const channel = new MessageChannel();
		const replies = new Map<number, Record<string, unknown>>();
		channel.port1.onmessage = ({ data }) => replies.set(data.id, data);
		broadcast(JSON.stringify({ event: "drawio-asset-connect", token }), "null", iframe.contentWindow, [
			channel.port2,
		]);
		channel.port1.postMessage({ id: 1, path: "js/app.min.js" });
		channel.port1.postMessage({ id: 2, path: "../private.txt" });
		await waitFor(() => assert.equal(replies.size, 2));
		assert.equal(replies.get(1)?.ok, true);
		assert.equal(replies.get(1)?.type, "text/javascript");
		assert.equal(new TextDecoder().decode(replies.get(1)?.body as ArrayBuffer), "asset");
		assert.deepEqual(replies.get(2), { id: 2, ok: false, status: 404 });
		assert.deepEqual(fetched, [`${FRAME_ROUTE}/${token}/js/app.min.js`]);
		channel.port1.close();
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(ctx);
	}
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
	const file = fileNamed("plain.svg");
	const sourceUrl = await file.url("once", ctx);
	const fetch = globalThis.fetch;
	let fetches = 0;
	test.mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => {
		if (input !== sourceUrl) return fetch(input, init);
		fetches++;
		return Promise.resolve(
			new Response(
				'<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><script>throw new Error("SVG script must not run")</script></svg>',
			),
		);
	});
	const blob = test.mock.method(URL, "createObjectURL");
	try {
		page.render(<Viewer file={file} />);
		await waitFor(() => {
			const img = document.querySelector<HTMLImageElement>("img.drawio-image");
			assert.match(img?.src ?? "", /^blob:/);
			assert.equal(img?.naturalWidth, 1);
		});
		assert.equal(fetches, 1);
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

it("closes the exact background Draw.io path carried in one encoded segment", async () => {
	const part = DrawioPane.part;
	const target = "/workspace/design.drawio";
	const selected = drawioRoute.format({ machine, path: target });
	const similar = drawioRoute.format({ machine, path: `${target}x` });
	const selectedId = sidePaneId(part, selected);
	const { tabs, closed } = tabArea(sidePaneId(part, similar), [selectedId]);

	let emit: ((value: { id: number; target: string }) => void) | undefined;
	const closePage = await fixturePage(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace, kind: ids.kind("pi.sessions.session"), name: "Close Drawio" }],
			},
			serve: [
				PI_KEYS,
				machineDirectoryStandIn(),
				{
					session: workspace,
					serve: (host) =>
						host.serve(
							DrawioPaneClose,
							(_params, _principal, _admitted, self) => {
								const event = self.events<{ id: number; target?: string }>();
								emit = (value) => event.emit(value);
								return { requested: () => event };
							},
							{ admit: () => constant(allow({ granted: ["read"] })) },
						),
				},
			],
			builtIns: BUILT_INS,
			facets: [{ name: "rcarmo.drawio", facet: web }],
		},
		ctx,
	);
	try {
		closePage.render(<TabNameReporters part={part} pieces={[similar, selected]} session={workspace} tabs={tabs} />);
		await waitFor(() => {
			assert.ok(emit);
			if (closed.length === 0) emit({ id: 1, target });
			assert.deepEqual(closed, [[selectedId]]);
		});
		assert.deepEqual(closePage.errors, []);
	} finally {
		await closePage.close(ctx);
	}
});

it("protects a dirty Thing and an in-flight save, and shares only the committed revision and counts", async () => {
	const diagram = ids.thing("fixture-diagram", DrawioDiagramKind);
	const piece = drawioRoute.format({ kind: "thing", thing: diagram });
	const id = sidePaneId(DrawioPane.part, piece);
	const file = sidePaneId(DrawioPane.part, drawioRoute.format({ machine, path: "/workspace/review.drawio" }));
	const { tabs, closed } = tabArea(file, [id]);
	const saving = Promise.withResolvers<void>();
	const nextRevision = "c".repeat(64);
	const liveRevision = standInValue(revision);
	const summary = { pages: 1, nodes: 0, edges: 0 };
	let emit: ((value: import("@earendil-works/pi-roam/v1").Static<typeof DrawioPaneCloseEvent>) => void) | undefined;
	const page = await pageFor(
		async () => {
			throw Error("A Thing is not a file");
		},
		[],
		[
			sendStandIn(workspace),
			standIn(DrawioDiagramKind, ({ self }) => ({
				revision: () => liveRevision.watch(self),
				openDiagram: async () => ({ xml, revision, writable: true, frame, summary }),
				inspectDiagram: async () => ({ revision, format: "mxGraphModel", pages: [], truncated: false }),
				saveDiagram: async ({ expectedRevision }) => {
					assert.equal(expectedRevision, revision);
					await saving.promise;
					liveRevision.set(nextRevision);
					return { ok: true, revision: nextRevision, summary };
				},
			})),
			{
				session: workspace,
				serve: (host) =>
					host.serve(
						DrawioPaneClose,
						(_params, _principal, _admitted, self) => {
							const event =
								self.events<import("@earendil-works/pi-roam/v1").Static<typeof DrawioPaneCloseEvent>>();
							emit = (value) => event.emit(value);
							return { requested: () => event };
						},
						{ admit: () => constant(allow({ granted: ["read"] })) },
					),
			},
		],
		diagram,
	);
	try {
		page.render(
			<>
				<TestSessionTabsProvider value={tabs}>
					<SideDiagram piece={piece} />
				</TestSessionTabsProvider>
				<TabNameReporters part={DrawioPane.part} pieces={[piece]} session={workspace} tabs={tabs} />
			</>,
		);
		const port = await connect();
		try {
			port.send({ event: "autosave", xml: "PRIVATE XML", piPage: { index: 0, name: "Private page name" } });
			await waitFor(() => assert.ok(document.querySelector('[data-drawio-status="unsaved"]')));
			assert.ok(!document.querySelector("[data-drawio-file-path], [data-drawio-open-file]"));
			const send = await page.screen.findByRole("button", { name: "Send to Agent" });
			const save = page.screen.getByRole("button", { name: "Save" });
			assert.equal(save.getAttribute("data-hierarchy"), "primary");
			await checkPaneChrome(page, save.parentElement!, [
				page.screen.getByRole("button", { name: "Export PNG" }),
				page.screen.getByRole("button", { name: "Export SVG" }),
				send,
				save,
			]);
			await page.user.click(send);
			await waitFor(() =>
				assert.equal(
					document.querySelector("[data-pane-send-preview]")?.textContent,
					`Diagram Thing: ${diagram}\nRevision: ${revision}\nPages: 1 · Nodes: 0 · Edges: 0`,
				),
			);
			const iframe = document.querySelector(".drawio-view iframe");
			page.behavior.setTicks(diagram, ["read"]);
			await waitFor(() => {
				assert.ok(!document.querySelector(".drawio-save"));
				assert.ok(!document.querySelector("[data-pane-send-preview]"));
				assert.ok(document.querySelector(".drawio-view[inert] iframe") === iframe);
			});
			page.behavior.setTicks(diagram, []);
			await page.screen.findByText("Not available");
			await waitFor(() => assert.ok(emit));
			emit?.({ id: 1 });
			await waitFor(() => assert.deepEqual(closed, [[file]]));
			page.behavior.setTicks(diagram, ["read", "write"]);
			await waitFor(() => {
				assert.ok(document.querySelector('[data-drawio-status="unsaved"] iframe') === iframe);
				assert.ok(document.querySelector(".drawio-save"));
			});
			port.send({ event: "save", xml });
			await waitFor(() => assert.ok(document.querySelector('[data-drawio-status="saving"]')));
			emit?.({ id: 3, diagram });
			emit?.({ id: 4, machine, target: "/workspace/review.drawio" });
			await waitFor(() => assert.deepEqual(closed, [[file], [file]]));
			saving.resolve();
			await waitFor(() => assert.ok(document.querySelector('[data-drawio-status="saved"]')));
			emit?.({ id: 5, diagram });
			await waitFor(() => assert.deepEqual(closed, [[file], [file], [id]]));
			assert.deepEqual(page.errors, []);
		} finally {
			port.close();
		}
	} finally {
		saving.resolve();
		await page.close(ctx);
	}
});
