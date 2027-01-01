import assert from "node:assert/strict";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { PATH, PREFERENCES_PATH, RETURN_KEY } from "../contract.ts";
import { turnstilePage } from "../public-page.ts";

function fixture({ search = "", passkeys = false } = {}) {
	const location = new URL(`https://pi.example.test:8799${PATH}${search}#fragment`);
	const node = () => ({
		hidden: false,
		value: "",
		textContent: "",
		disabled: false,
		focus() {},
		querySelector: () => ({}),
	});
	const nodes = new Map<string, ReturnType<typeof node>>();
	let captured: { path: string; settings: RequestInit } | undefined;
	const script = /<script nonce="fixture">([\s\S]*?)<\/script>/.exec(turnstilePage("fixture", passkeys))?.[1];
	assert(script);
	const sessionStorage = new Map([[RETURN_KEY, "fixture"]]);
	const localStorage = new Map<string, string>();
	const navigations: string[] = [];
	const context = createContext({
		document: {
			getElementById(id: string) {
				if (!nodes.has(id)) nodes.set(id, node());
				return nodes.get(id);
			},
		},
		location: Object.assign(location, { replace: (path: string) => navigations.push(path) }),
		sessionStorage: { removeItem: (key: string) => sessionStorage.delete(key) },
		localStorage: { setItem: (key: string, value: string) => localStorage.set(key, value) },
		window: { PublicKeyCredential: {}, AbortController, addEventListener() {} },
		AbortController,
		isSecureContext: true,
		navigator: { credentials: { get() {} } },
		fetch(path: string, settings: RequestInit) {
			captured = { path, settings };
			return Promise.resolve({ ok: true, json: async () => ({ needsAccount: true }) });
		},
	});
	runInContext(script, context);
	return {
		captured,
		location,
		localStorage,
		sessionStorage,
		navigations,
		finish(fromCode: boolean) {
			runInContext(`done({token: 'synthetic-token'}, ${fromCode})`, context);
		},
	};
}

test("the sign-in page sends only its public address as the referrer for its same-origin POSTs", () => {
	const { captured, location } = fixture({ search: "?pwa=1&query=fixture" });
	assert(captured);
	assert.equal(captured.path, `${PATH}code/start`);
	assert.equal(captured.settings.referrer, location.origin + PATH);
	assert.equal(captured.settings.referrerPolicy, "same-origin");
	assert.equal(captured.settings.mode, "same-origin");
	assert.equal(captured.settings.credentials, "same-origin");
	assert.equal(captured.settings.redirect, "error");
});

test("successful sign-in returns only to the configured roots and Preferences paths", () => {
	for (const [search, prefix] of [
		["", ""],
		["?pwa=1", "/pwa"],
		["?other=fixture&pwa=1&next=https://invalid.test", "/pwa"],
		["?pwa=https://invalid.test", ""],
		["?pwa=//invalid.test", ""],
		["?pwa=2", ""],
		["?notpwa=1&pwa=10", ""],
	]) {
		for (const [passkeys, fromCode] of [
			[true, true],
			[true, false],
			[false, true],
		]) {
			const { finish, localStorage, sessionStorage, navigations } = fixture({ search, passkeys });
			finish(fromCode);
			const openPreferences = fromCode && passkeys;
			assert.deepEqual(navigations, [prefix + (openPreferences ? PREFERENCES_PATH : "/")]);
			assert.equal(localStorage.get(SIGN_IN_STORAGE), "synthetic-token");
			assert.equal(sessionStorage.has(RETURN_KEY), !openPreferences);
		}
	}
});
