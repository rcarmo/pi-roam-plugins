import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { chromium, firefox, webkit } from "playwright";
import { PATH } from "../contract.ts";
import { turnstilePage } from "../public-page.ts";

const exec = promisify(execFile);
const engines = { chromium, firefox, webkit };
const enabled = new Set((process.env.PI_TURNSTILE_TEST_ENGINES ?? "chromium").split(","));

// Real browser requests to a loopback HTTPS fixture, not a live Turnstile install. No credentials are sent.
for (const name of ["chromium", "firefox", "webkit"] as const) {
	test(
		`${name}: code entry sends exact Origin and a clean same-origin referrer`,
		{ skip: !enabled.has(name) },
		async () => {
			const root = await mkdtemp(join(tmpdir(), "turnstile-referrer-"));
			try {
				const certPath = join(root, "cert.pem");
				const keyPath = join(root, "key.pem");
				await exec("openssl", [
					"req",
					"-x509",
					"-newkey",
					"rsa:2048",
					"-nodes",
					"-days",
					"1",
					"-subj",
					"/CN=127.0.0.1",
					"-addext",
					"subjectAltName=IP:127.0.0.1",
					"-keyout",
					keyPath,
					"-out",
					certPath,
				]);
				let origin: string;
				let received = false;
				const server = createServer(
					{ cert: await readFile(certPath), key: await readFile(keyPath) },
					(req, res) => {
						if (req.method === "GET" && req.url?.startsWith(`${PATH}?`)) {
							res.writeHead(200, {
								"Content-Type": "text/html; charset=utf-8",
								"Referrer-Policy": "no-referrer",
								"Set-Cookie": "__Host-test-ceremony=fixture; Path=/; Secure; HttpOnly; SameSite=Strict",
							});
							res.end(turnstilePage("fixture", false));
							return;
						}
						if (req.method === "POST" && req.url === `${PATH}code/start`) {
							received =
								req.headers.origin === origin &&
								req.headers.referer === origin + PATH &&
								req.headers["x-pi-turnstile"] === "1" &&
								req.headers.cookie === "__Host-test-ceremony=fixture";
							req.resume();
							res.writeHead(received ? 200 : 403, { "Content-Type": "application/json" }).end(
								'{"needsAccount":true}',
							);
							return;
						}
						res.writeHead(404).end();
					},
				).listen(0, "127.0.0.1");
				await once(server, "listening");
				try {
					const address = server.address();
					assert(address && typeof address === "object");
					origin = `https://127.0.0.1:${address.port}`;
					const browser = await engines[name].launch({
						executablePath: name === "chromium" ? process.env.PI_TURNSTILE_TEST_CHROMIUM : undefined,
					});
					try {
						const page = await browser.newPage({ ignoreHTTPSErrors: true });
						await page.goto(`${origin}${PATH}?pwa=1&fixture=query#fragment`);
						await page.getByRole("heading", { name: "Enter your sign-in name" }).waitFor({ timeout: 5000 });
						assert.equal(received, true);
					} finally {
						await browser.close();
					}
				} finally {
					const closed = once(server, "close");
					server.close();
					server.closeAllConnections();
					await closed;
				}
			} finally {
				await rm(root, { force: true, recursive: true });
			}
		},
	);
}
