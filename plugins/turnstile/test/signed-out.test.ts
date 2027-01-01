import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { PATH, PREFERENCES_PATH, RETURN_KEY } from "../contract.ts";
import { AVAILABILITY_HEADER, AVAILABILITY_PATH, returnToPreferencesScript, signedOutLink } from "../signed-out.ts";

type Link = { href: string; textContent: string; style: object; setAttribute(): void };
async function fixture({ protocol = "https:", status = 204, available = true, framed = false, pathname = "" } = {}) {
	const links: Link[] = [];
	const requests: { path: string; settings: RequestInit }[] = [];
	let observe: (() => void) | undefined;
	let stop: (() => void) | undefined;
	let rendered = false;
	const copy = { querySelector: () => links[0], append: (link: Link) => links.push(link) };
	const window = { top: {} };
	if (!framed) window.top = window;
	runInNewContext(signedOutLink, {
		window,
		location: { protocol, ...(pathname && { pathname }) },
		document: {
			documentElement: {},
			querySelector: () => (rendered ? { parentElement: copy } : null),
			createElement: (): Link => ({ href: "", textContent: "", style: {}, setAttribute() {} }),
		},
		fetch: async (path: string, settings: RequestInit) => {
			requests.push({ path, settings });
			return { status, headers: new Headers(available ? { [AVAILABILITY_HEADER]: "1" } : {}) };
		},
		AbortSignal,
		setTimeout: (callback: () => void) => {
			stop = callback;
			return 1;
		},
		clearTimeout: () => {
			stop = undefined;
		},
		MutationObserver: class {
			readonly update: () => void;
			constructor(update: () => void) {
				this.update = update;
			}
			observe() {
				observe = this.update;
			}
			disconnect() {
				observe = undefined;
			}
		},
	});
	await setImmediate();
	return {
		links,
		requests,
		render() {
			rendered = true;
			observe?.();
		},
		expire() {
			stop?.();
		},
	};
}

test("Signed out waits for Pi Roam's view and adds one credential-free, same-origin link", async () => {
	const out = await fixture();
	assert.equal(out.requests.length, 1);
	const [{ path, settings }] = out.requests;
	assert.equal(path, AVAILABILITY_PATH);
	assert.equal(settings.credentials, "omit");
	assert.equal(settings.redirect, "error");
	assert.equal(settings.mode, "same-origin");
	assert.equal(settings.cache, "no-store");
	assert.equal(settings.referrerPolicy, "no-referrer");
	assert.equal(out.links.length, 0);
	out.render();
	out.render();
	assert.equal(out.links.length, 1);
	assert.equal(out.links[0].href, PATH);
	assert.equal(out.links[0].textContent, "Sign in with Turnstile");
});

test("Signed out does not advertise an unavailable provider or keep watching a missing host view", async () => {
	for (const options of [{ status: 404 }, { available: false }, { protocol: "http:" }, { framed: true }]) {
		const out = await fixture(options);
		if (options.protocol || options.framed) assert.equal(out.requests.length, 0);
		out.render();
		assert.equal(out.links.length, 0);
	}
	const oldHost = await fixture();
	oldHost.expire();
	oldHost.render();
	assert.equal(oldHost.links.length, 0);
});

test("Signed out preserves the Android app scope only on /pwa paths", async () => {
	for (const pathname of ["/", "/pwa", "/pwa/", "/pwa/w/fixture", "/pwa-other"]) {
		const out = await fixture({ pathname });
		out.render();
		assert.equal(out.links[0].href, pathname === "/pwa" || pathname.startsWith("/pwa/") ? `${PATH}?pwa=1` : PATH);
	}
});

const now = 1_000_000;
function returnFixture(url: string, until = now + 120_000) {
	const values = new Map([[RETURN_KEY, String(until)]]);
	const location = new URL(url, "https://pi.example.test");
	const state = { fixture: true };
	const rewrites: string[] = [];
	return {
		values,
		rewrites,
		run() {
			runInNewContext(returnToPreferencesScript, {
				location,
				Date: { now: () => now },
				sessionStorage: {
					getItem: (key: string) => values.get(key) ?? null,
					removeItem: (key: string) => values.delete(key),
				},
				history: {
					state,
					replaceState(nextState: unknown, _title: string, path: string) {
						assert.equal(nextState, state);
						rewrites.push(path);
					},
				},
			});
		},
	};
}

test("return marker opens Preferences once on a clean browser or Android app root", () => {
	for (const path of ["/", "/pwa", "/pwa/"]) {
		const { values, rewrites, run } = returnFixture(path);
		run();
		assert.equal(values.has(RETURN_KEY), false);
		run();
		assert.deepEqual(rewrites, [path === "/" ? PREFERENCES_PATH : `/pwa${PREFERENCES_PATH}`]);
	}
});

test("return marker leaves other routes alone and discards stale or implausible markers on the root", () => {
	for (const path of ["/pwa/w/fixture", "/pwa-other", "/w/fixture", "/?fixture=1", "/pwa/#fixture"]) {
		const { values, rewrites, run } = returnFixture(path);
		run();
		assert.deepEqual(rewrites, []);
		assert.equal(values.has(RETURN_KEY), true);
	}
	for (const until of [now - 1, now, now + 120_001, Number.NaN]) {
		const { values, rewrites, run } = returnFixture("/pwa", until);
		run();
		assert.deepEqual(rewrites, []);
		assert.equal(values.has(RETURN_KEY), false);
	}
});
