import { randomBytes } from "node:crypto";
import type { HttpRequest, HttpResponse } from "@earendil-works/pi-roam/v1/server";
import { assetMime, type ClientAssets, rasterAsset } from "./client-archive.ts";
import { FRAME_ROUTE, MAX_DIAGRAM_PAGES, MAX_PAGE_NAME } from "./contract.ts";
import { FRAME_IMAGE_EXPORT } from "./frame-image-export.ts";

const MAX_LEASES = 256;
const LEASE_MS = 2 * 60 * 60 * 1000;

// Draw.io 31.4.2's public build reads these globals before starting. CSP also limits asset requests to this lease.
const PRECONFIG = `
window.DRAWIO_PUBLIC_BUILD = true;
window.DRAWIO_BASE_URL = new URL('.', location.href).href;
window.DRAWIO_SERVER_URL = window.DRAWIO_BASE_URL;
window.DRAWIO_LIGHTBOX_URL = window.DRAWIO_BASE_URL;
window.EXPORT_URL = window.DRAWIO_BASE_URL + 'disabled';
window.VSS_CONVERT_URL = window.EXPORT_URL;
window.PROXY_URL = window.EXPORT_URL;
window.SAVE_URL = window.EXPORT_URL;
window.REALTIME_URL = window.EXPORT_URL;
window.ALLOW_CUSTOM_PLUGINS = false;
window.DRAWIO_CONFIG = {compressXml: false};
urlParams['sync'] = 'manual';
`;

// embedMessageSource is the upstream JSON protocol's peer for both sends and receives. Give it a dedicated port.
// A new document in the same frame has a different realm; it cannot receive messages addressed to this port.
const POSTCONFIG = `
window.ICONSEARCH_PATH = null;
window.ICON_SERVICE_PATH = null;
(function () {
  const root = document.documentElement;
  if (window.parent === window) return;
  Editor.suppressNewWindows = true;
  Graph.prototype.openLink = function () {};
  document.addEventListener('click', function (event) {
    if (event.target.closest && event.target.closest('a[href], a[*|href]')) event.preventDefault();
  }, true);
  const readOnly = root.dataset.readonly === 'true';
  const channel = new MessageChannel();
  const port = channel.port1;
  const send = port.postMessage.bind(port);
  let embeddedUi;
  let imageInFlight = false;
  function pageDetails(ui) {
    return {
      index: ui.getSelectedPageIndex() ?? 0,
      name: String(ui.currentPage?.getName() ?? '').slice(0, ${MAX_PAGE_NAME})
    };
  }
${FRAME_IMAGE_EXPORT}
  if (readOnly) {
    const setData = EditorUi.prototype.setFileData;
    EditorUi.prototype.setFileData = function () {
      const answer = setData.apply(this, arguments);
      this.editor.graph.setEnabled(false);
      return answer;
    };
  }
  const loadMessage = EditorUi.prototype.createLoadMessage;
  EditorUi.prototype.createLoadMessage = function (event) {
    const message = loadMessage.call(this, event);
    if (event === 'load' || event === 'autosave') message.piPage = pageDetails(this);
    if (event === 'load') {
      if (readOnly && this.pages?.length > 1 && this.pages.length <= ${MAX_DIAGRAM_PAGES}) {
        message.piPages = this.pages.map((page) => String(page.getName() ?? '').slice(0, ${MAX_PAGE_NAME}));
      }
    }
    return message;
  };
  if (readOnly) {
    // Draw.io's quiet page switch changes the view without adding an undo entry.
    const select = EditorUi.prototype.selectPage;
    EditorUi.prototype.selectPage = function (page, _quiet, state) {
      return select.call(this, page, true, state);
    };
  }
  port.postMessage = function (data) { send(data); };
  EditorUi.prototype.embedMessageSource = port;
  // In 31.4.2 the stock Save action posts to window.parent directly, unlike load/export.
  // Route the action through the same port and let Pi Roam acknowledge persistence.
  const initializeEmbed = EditorUi.prototype.initializeEmbedMode;
  EditorUi.prototype.initializeEmbedMode = function () {
    embeddedUi = this;
    const publishPage = () => send(JSON.stringify({ event: 'drawio-page', ...pageDetails(this) }));
    for (const event of ['pageSelected', 'pageRenamed', 'pageMoved', 'pagesPatched']) {
      this.editor.addListener(event, publishPage);
    }
    if (!readOnly) {
      const graph = this.editor.graph;
      graph.addListener(mxEvent.EDITING_STARTED, () => send(JSON.stringify({ event: 'drawio-editing', active: true })));
      graph.addListener(mxEvent.EDITING_STOPPED, () => send(JSON.stringify({ event: 'drawio-editing', active: false })));
    }
    const save = this.actions.get('save');
    if (save != null) save.funct = () => {
      if (readOnly) return;
      const graph = this.editor.graph;
      if (graph.isEditing()) graph.stopEditing(!graph.isInvokesStopCellEditing());
      send(JSON.stringify({ event: 'save', xml: this.getFileData(true) }));
    };
    return initializeEmbed.apply(this, arguments);
  };
  window.addEventListener('message', function (event) {
    if (event.source !== port) event.stopImmediatePropagation();
  }, true);
  port.onmessage = function (event) {
    if (typeof event.data === 'string' && event.data.length <= 128) {
      let message;
      try { message = JSON.parse(event.data); } catch { /* upstream handles its own messages */ }
      if (message?.action === 'drawio-select-page') {
        const index = message.index;
        if (readOnly && Number.isInteger(index) && index >= 0 && index < (embeddedUi?.pages?.length ?? 0)) {
          embeddedUi.selectPage(embeddedUi.pages[index], true);
        }
        return;
      }
      if (message?.action === 'drawio-export-image') {
        const { id, format } = message;
        if (!Number.isSafeInteger(id) || id < 1 || (format !== 'png' && format !== 'svg')) return;
        const reply = { event: 'drawio-image', id, format };
        if (!embeddedUi || imageInFlight) {
          send(reply);
          return;
        }
        imageInFlight = true;
        void renderStandalone(embeddedUi, format).then(
          (blob) => send({ ...reply, blob }),
          () => send(reply)
        ).finally(() => { imageInFlight = false; });
        return;
      }
    }
    window.dispatchEvent(new MessageEvent('message', { source: port, data: event.data }));
  };
  window.parent.postMessage(JSON.stringify({ event: 'drawio-connect', token: root.dataset.token }), '*', [channel.port2]);
})();
`;

function entryHtml(token: string, writable: boolean): string {
	return `<!doctype html>
<html lang="en" data-token="${token}" data-readonly="${!writable}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>Draw.io</title><link rel="stylesheet" href="styles/grapheditor.css">
<script src="js/bootstrap.js"></script></head>
<body class="geEditor geClassic"><div id="geInfo"><div id="geStatus">Loading Draw.io…</div></div>
<script src="js/main.js"></script></body></html>`;
}

type FrameRequest = Pick<HttpRequest, "origin" | "framer" | "params">;

function headers(request: FrameRequest, token: string): Record<string, string> {
	const prefix = `${request.origin}${FRAME_ROUTE}/${token}/`;
	return {
		"Access-Control-Allow-Origin": "*", // only immutable public vendor assets, without credentials
		"Cache-Control": "no-store",
		"Cross-Origin-Resource-Policy": "cross-origin", // sandbox resources have an opaque origin
		"Referrer-Policy": "no-referrer",
		"X-Content-Type-Options": "nosniff",
		"Content-Security-Policy": [
			"sandbox allow-scripts",
			"default-src 'none'",
			`script-src ${prefix}`,
			`style-src ${prefix} 'unsafe-inline'`,
			`img-src ${prefix} data: blob:`,
			`font-src ${prefix} data:`,
			`connect-src ${prefix}`,
			"object-src 'none'",
			"base-uri 'none'",
			"form-action 'none'",
			`frame-ancestors 'self'${request.framer ? ` ${request.framer}` : ""}`,
		].join("; "),
		...(request.framer ? {} : { "X-Frame-Options": "SAMEORIGIN" }),
	};
}

function assetText(body: string, mime: string, h: Record<string, string>): HttpResponse {
	// Chord refuses binary download responses to an opaque origin. Serve only verified public client assets as text.
	const raster = mime === "image/png" || mime === "image/gif";
	return { kind: "html", body, headers: { ...h, "Content-Type": raster ? "image/svg+xml" : mime } };
}

export function makeFrames(load: () => Promise<ClientAssets>) {
	const leases = new Map<string, { expires: number; writable: boolean }>();
	// One decompression and text conversion per in-flight vendor path across all leases.
	const pending = new Map<string, Promise<string | undefined>>();
	function readAsset(path: string, mime: string) {
		const existing = pending.get(path);
		if (existing) return existing;
		if (pending.size >= 16) throw new Error("Draw.io asset reader busy.");
		const result = archive()
			.then((client) => client.read(path))
			.then((bytes) => {
				if (!bytes) return undefined;
				return mime === "image/png" || mime === "image/gif"
					? rasterAsset(bytes, mime)
					: new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			})
			.finally(() => pending.delete(path));
		pending.set(path, result);
		return result;
	}
	let assets: Promise<ClientAssets> | undefined;
	function archive() {
		assets ??= load().catch((err) => {
			assets = undefined;
			throw err;
		});
		return assets;
	}
	return {
		async issue(writable: boolean): Promise<string> {
			await archive();
			const now = Date.now();
			for (const [token, lease] of leases) if (lease.expires <= now) leases.delete(token);
			if (leases.size >= MAX_LEASES) {
				const oldest = leases.keys().next().value;
				if (oldest) leases.delete(oldest);
			}
			const token = randomBytes(24).toString("hex");
			leases.set(token, { expires: now + LEASE_MS, writable });
			// Use Draw.io's live media-query listener even in a chromeless, read-only frame.
			const options =
				"embed=1&proto=json&spin=1&offline=1&stealth=1&local=1&noExitBtn=1&libraries=0&lang=en&dark=auto";
			return `${FRAME_ROUTE}/${token}/index.html?${options}${writable ? "&saveAndExit=0" : "&chrome=0&toolbar=0&noSaveBtn=1&saveAndExit=0&edit=0"}`;
		},
		async handle(request: FrameRequest): Promise<HttpResponse> {
			const token = request.params.token ?? "";
			const lease = leases.get(token);
			if (!lease || lease.expires <= Date.now()) return { kind: "error", status: 404 };
			const path = request.params["*"] ?? "";
			const h = headers(request, token);
			if (path === "index.html") return { kind: "html", body: entryHtml(token, lease.writable), headers: h };
			const mime = assetMime(path);
			if (!mime) return { kind: "error", status: 404 };
			const override = path === "js/PreConfig.js" ? PRECONFIG : path === "js/PostConfig.js" ? POSTCONFIG : undefined;
			try {
				const body = override ?? (await readAsset(path, mime));
				return body !== undefined ? assetText(body, mime, h) : { kind: "error", status: 404 };
			} catch {
				return { kind: "error", status: 503 };
			}
		},
	};
}
