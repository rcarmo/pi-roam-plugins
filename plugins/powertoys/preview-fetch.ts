// No global fetch, browser cookies, ambient proxy, redirect following or shared connection pool.
import { Resolver } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import ipaddr from "ipaddr.js";
import { rasterTypes } from "./preview-raster.ts";
import { previewUrl } from "./preview-url.ts";

const HTML_LIMIT = 200_000;
const IMAGE_LIMIT = 512 * 1024;
export type Payload = { url: URL; mime: string; bytes: Buffer };

export function isPublicAddress(address: string): boolean {
	if (!ipaddr.isValid(address)) return false;
	const ip = ipaddr.parse(address);
	if (ip.range() !== "unicast") return false;
	if (ip.kind() === "ipv4") return address !== "168.63.129.16"; // Azure platform virtual address
	const [first, second, third] = ip.toByteArray();
	return (
		(first & 0xe0) === 0x20 && !(first === 0x20 && second === 1 && third < 2) && !(first === 0x3f && second === 0xff)
	);
}

async function resolveHost(host: string, signal: AbortSignal) {
	signal.throwIfAborted();
	const resolver = new Resolver({ tries: 1, timeout: 2500 });
	const cancel = () => resolver.cancel();
	signal.addEventListener("abort", cancel, { once: true });
	try {
		const results = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
		return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
	} finally {
		signal.removeEventListener("abort", cancel);
	}
}

// Pin the TCP endpoint, keeping the DNS name for the Host header and TLS verification.
function request(url: URL, address: string, signal: AbortSignal): Promise<http.IncomingMessage> {
	const secure = url.protocol === "https:";
	return new Promise((resolve, reject) => {
		const send = secure ? https.request : http.request;
		const req = send(
			{
				hostname: address,
				agent: false,
				signal,
				maxHeaderSize: 16384,
				...(secure ? { servername: url.hostname, rejectUnauthorized: true } : {}),
				path: url.pathname + url.search,
				headers: {
					Host: url.hostname,
					Accept: "text/html, image/png, image/jpeg, image/webp",
					"Accept-Encoding": "identity",
					"User-Agent": "Pi-Roam-Link-Preview/1.0",
				},
			},
			resolve,
		);
		req.once("error", reject);
		req.end();
	});
}

export async function readBody(stream: AsyncIterable<Buffer>, limit: number, prefix: boolean) {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of stream) {
		const left = limit - size;
		if (!prefix && chunk.length > left) return;
		chunks.push(chunk.subarray(0, left));
		size += Math.min(left, chunk.length);
		if (prefix && size === limit) break;
	}
	return Buffer.concat(chunks, size);
}

export async function fetchPreviewPayload(
	start: URL,
	signal: AbortSignal,
	imageOnly = false,
	io = { resolveHost, request },
): Promise<Payload | undefined> {
	let url = previewUrl(start.href);
	for (let hop = 0; url && hop <= 3; hop++) {
		const addresses = await io.resolveHost(url.hostname, signal);
		if (!addresses.length || !addresses.every(isPublicAddress)) return;
		signal.throwIfAborted();
		const response = await io.request(url, addresses[0], signal);
		try {
			const { statusCode: status, headers } = response;
			if (status && [301, 302, 303, 307, 308].includes(status) && headers.location) {
				const next = previewUrl(headers.location, url);
				if (url.protocol === "https:" && next?.protocol === "http:") return;
				url = next;
				continue;
			}
			if (status !== 200 || (headers["content-encoding"] && headers["content-encoding"] !== "identity")) return;
			const mime = headers["content-type"]?.split(";")[0].trim().toLowerCase() ?? "";
			const html = !imageOnly && mime === "text/html";
			if (!html && (!rasterTypes.has(mime) || Number(headers["content-length"]) > IMAGE_LIMIT)) return;
			const bytes = await readBody(response, html ? HTML_LIMIT : IMAGE_LIMIT, html);
			if (bytes?.length) return { url, mime, bytes };
			return;
		} finally {
			response.destroy();
		}
	}
}
