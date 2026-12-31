import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import dns from "node:dns";
import { once } from "node:events";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Sealed } from "@earendil-works/pi-roam/v1/server/secrets";
import { ApiError, GiteaApi } from "../api.ts";
import { Store, type Vault } from "../store.ts";
import { operatorCa } from "../trust.ts";
import { loopbackHttps } from "./loopback-tls.ts";

// Synthetic loopback certificates and public test keys. Only the intermediate
// signs both rotations. Its parent signs the unrelated leaf for the same host.
const intermediateCert = `
-----BEGIN CERTIFICATE-----
MIIBRDCB66ADAgECAgECMAoGCCqGSM49BAMCMBQxEjAQBgNVBAMMCVRlc3QgUm9v
dDAeFw0yMDAxMDEwMDAwMDBaFw00OTAxMDEwMDAwMDBaMBwxGjAYBgNVBAMMEVRl
c3QgSW50ZXJtZWRpYXRlMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE1LV4dcez
7xDbSleoPa4gk4G/HkmuUA7tlIbuvHLpUWb7IxgsqWYFt0AKluabOuYAnO4ORTd/
PmnPKHo6rY5RxaMmMCQwEgYDVR0TAQH/BAgwBgEB/wIBADAOBgNVHQ8BAf8EBAMC
AQYwCgYIKoZIzj0EAwIDSAAwRQIhAKIMuhvRjNwUyO9SSYseoMj6CIF+UCNhQNP4
gaUfqs/hAiAv7CR2+dY99POnXslVWRMJITm48Zf1rM9KrJsxf6WmNQ==
-----END CERTIFICATE-----
`;
const firstKey = `
-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg18rogzk1suMQPWq1
MEo38aLUe+wihPhqxZB8qO4TSdGhRANCAAR8d1CMbokUKbiyG+UjLv2PogE8YOnm
T2oPAVDuWdZgfkP1DlVTh998heolteaIO4PTU7ZYTSk2AKtvkqdva+s4
-----END PRIVATE KEY-----
`;
const firstCert = `
-----BEGIN CERTIFICATE-----
MIIBbjCCARSgAwIBAgIBAzAKBggqhkjOPQQDAjAcMRowGAYDVQQDDBFUZXN0IElu
dGVybWVkaWF0ZTAeFw0yMDAxMDEwMDAwMDBaFw00OTAxMDEwMDAwMDBaMBYxFDAS
BgNVBAMMC2ZvcmdlLmxvY2FsMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEfHdQ
jG6JFCm4shvlIy79j6IBPGDp5k9qDwFQ7lnWYH5D9Q5VU4fffIXqJbXmiDuD01O2
WE0pNgCrb5Knb2vrOKNNMEswFgYDVR0RBA8wDYILZm9yZ2UubG9jYWwwDAYDVR0T
AQH/BAIwADATBgNVHSUEDDAKBggrBgEFBQcDATAOBgNVHQ8BAf8EBAMCB4AwCgYI
KoZIzj0EAwIDSAAwRQIgA3QopNLoJ1V7Aiy4PLQNdRTiONUxxVlwLiioaEqZhXsC
IQCoxk/W8TbvA/ARIpjilWjB4wqFlQ9HRViRb+notFm6fQ==
-----END CERTIFICATE-----
`;
const nextKey = `
-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgjCjbRmPE1hvB8zSM
915q/495YJU7U7u981Lg6uw03VGhRANCAATxWFkjNcw1laf9gdIbGLAUqTb+HURW
jkBunA7ctgF/qUg67zU2PJat7Fv2iy2/NYiY8VmTrdl4Fd/1jOyatQYw
-----END PRIVATE KEY-----
`;
const nextCert = `
-----BEGIN CERTIFICATE-----
MIIBbjCCARSgAwIBAgIBBDAKBggqhkjOPQQDAjAcMRowGAYDVQQDDBFUZXN0IElu
dGVybWVkaWF0ZTAeFw0yMDAxMDEwMDAwMDBaFw00OTAxMDEwMDAwMDBaMBYxFDAS
BgNVBAMMC2ZvcmdlLmxvY2FsMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE8VhZ
IzXMNZWn/YHSGxiwFKk2/h1EVo5AbpwO3LYBf6lIOu81NjyWrexb9ostvzWImPFZ
k63ZeBXf9YzsmrUGMKNNMEswFgYDVR0RBA8wDYILZm9yZ2UubG9jYWwwDAYDVR0T
AQH/BAIwADATBgNVHSUEDDAKBggrBgEFBQcDATAOBgNVHQ8BAf8EBAMCB4AwCgYI
KoZIzj0EAwIDSAAwRQIhAI56EE1BCxoQBHOFnUFkCuyulAUCMHSOWys+h5f4NWNp
AiBE9cE0m54YL58IGzl+wFJxV9nG171KJUiaVREu+Q0NSw==
-----END CERTIFICATE-----
`;
const unrelatedCert = `
-----BEGIN CERTIFICATE-----
MIIBZzCCAQygAwIBAgIBBTAKBggqhkjOPQQDAjAUMRIwEAYDVQQDDAlUZXN0IFJv
b3QwHhcNMjAwMTAxMDAwMDAwWhcNNDkwMTAxMDAwMDAwWjAWMRQwEgYDVQQDDAtm
b3JnZS5sb2NhbDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABPFYWSM1zDWVp/2B
0hsYsBSpNv4dRFaOQG6cDty2AX+pSDrvNTY8lq3sW/aLLb81iJjxWZOt2XgV3/WM
7Jq1BjCjTTBLMBYGA1UdEQQPMA2CC2ZvcmdlLmxvY2FsMAwGA1UdEwEB/wQCMAAw
EwYDVR0lBAwwCgYIKwYBBQUHAwEwDgYDVR0PAQH/BAQDAgeAMAoGCCqGSM49BAMC
A0kAMEYCIQD08+7RB1PBGarYornYAWT6kkRYi9amhrMJXShwCfl8jgIhAOdwEsKY
dpC1aXTyN6CO8aUNy+uOPkVpjC4cnDUDlx0c
-----END CERTIFICATE-----
`;

function fixture(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "gitea-trust-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "trust.json");
	const install = (origin: string, ca = intermediateCert, fingerprint = new X509Certificate(ca).fingerprint256) => {
		writeFileSync(`${file}.tmp`, JSON.stringify({ origin, ca, fingerprint }), { mode: 0o600 });
		renameSync(`${file}.tmp`, file);
	};
	return { dir, file, install };
}

test("requires a private regular file, canonical origin, single valid CA and explicit fingerprint", (t) => {
	const { file, install } = fixture(t);
	const origin = "https://forge.local";
	const refused = () =>
		assert.throws(
			() => operatorCa(file, origin),
			(e) => e instanceof ApiError && e.kind === "invalid",
		);
	assert.equal(operatorCa(file, origin), undefined);
	install(origin);
	assert.equal(operatorCa(file, origin)?.ca, true);
	assert.equal(operatorCa(file, `${origin}:8443`), undefined);
	assert.equal(operatorCa(file, "https://other.local"), undefined);
	for (const value of [`${origin}/`, `${origin}:443`, "http://forge.local", `${origin}/path`]) {
		install(value);
		refused();
	}
	for (const ca of [firstCert, intermediateCert + firstCert, intermediateCert + firstKey]) {
		install(origin, ca);
		refused();
	}
	install(origin, intermediateCert, new X509Certificate(firstCert).fingerprint256);
	refused();
	install(origin);
	const clock = t.mock.method(Date, "now", () => Date.UTC(2050, 0));
	refused();
	clock.mock.mockImplementation(() => Date.UTC(2019, 0));
	refused();
	clock.mock.restore();
	writeFileSync(file, '{"private-text"');
	refused();
	install(origin);
	writeFileSync(file, readFileSync(file, "utf8").padEnd(65_537));
	refused();
	install(origin);
	if (process.platform !== "win32") {
		chmodSync(file, 0o666);
		refused();
		chmodSync(file, 0o600);
		renameSync(file, `${file}.real`);
		symlinkSync(`${file}.real`, file);
		refused();
		unlinkSync(`${file}.real`);
		refused();
	}
	unlinkSync(file);
	mkdirSync(file);
	refused();
});

test("trusts rotated leaves for one origin without changing the saved pin, token or repositories", async (t) => {
	const { dir, file, install } = fixture(t);
	t.mock.method(dns, "lookup", (_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
		if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
		else callback(null, "127.0.0.1", 4);
	});
	const authorizations: (string | undefined)[] = [];
	const name = "Team/Project";
	const repo = {
		full_name: name,
		private: false,
		internal: false,
		has_code: false,
		has_issues: true,
		has_pull_requests: true,
	};
	const at = new Date().toISOString();
	const issue = { number: 7, title: "Issue", repository: repo, created_at: at, updated_at: at, pull_request: null };
	const responses: Record<string, unknown> = {
		"/api/v1/user": { login: "Tester" },
		"/api/v1/user/repos": [repo],
		[`/api/v1/repos/${name}`]: repo,
		[`/api/v1/repos/${name}/issues`]: [issue],
		[`/api/v1/repos/${name}/issues/7`]: issue,
	};
	const server = createServer({ cert: firstCert, key: firstKey }, (request, response) => {
		authorizations.push(request.headers.authorization);
		const data = responses[request.url!.split("?")[0]];
		response.writeHead(200, { "content-type": "application/json", "x-total-count": "1" }).end(JSON.stringify(data));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const origin = `https://forge.local:${address.port}`;
	const token = "fixture_secret_token";
	const records: Uint8Array[] = [];
	const vault: Vault = {
		async seal(value) {
			return records.push(value.slice()) as unknown as Sealed;
		},
		async unseal(id) {
			return records[(id as unknown as number) - 1].slice();
		},
	};
	const store = new Store(dir);
	await assert.rejects(store.connect(origin, token, vault, ""));
	assert.deepEqual(authorizations, []);
	await store.connect(origin, token, vault, "", undefined, true);
	const { binding } = store.state;
	assert.equal(store.state.customCa, true);
	await store.discover(vault);
	store.configure({ repos: [name], enabled: true, start: 0, end: 0 }, binding, store.state.settingsRevision);
	const saved = () => JSON.parse(readFileSync(store.file, "utf8"));
	const before = saved();
	const sealed = records[0].slice();
	const probe = () => new Store(dir).discover(vault);
	const count = authorizations.length;
	install(origin, intermediateCert, new X509Certificate(firstCert).fingerprint256);
	await assert.rejects(probe); // Invalid trust must not fall back even to a working pin.
	assert.equal(authorizations.length, count);
	install(origin);
	assert.deepEqual(await probe(), [name]);
	server.setSecureContext({ cert: nextCert, key: nextKey });
	unlinkSync(file);
	await assert.rejects(probe);
	install("https://other.local");
	await assert.rejects(probe);
	install(origin);
	assert.deepEqual(await probe(), [name]);
	assert.equal(authorizations.length, count + 2);
	assert.ok(authorizations.every((value) => value === `token ${token}`));
	assert.deepEqual(saved(), before);
	assert.equal(await store.refresh(true, vault), true);
	assert.deepEqual(store.state.failed, []);
	assert.deepEqual(saved().connection, before.connection);
	assert.deepEqual(saved().settings, before.settings);
	assert.deepEqual(records, [sealed]);
	assert.doesNotMatch(JSON.stringify(store.state), /CERTIFICATE|fixture_secret_token/);
	assert.equal(await store.checkPublic(binding, name, 7, false), true);
	assert.deepEqual(authorizations.slice(-2), [undefined, undefined]);
	const after = authorizations.length;
	unlinkSync(file);
	assert.equal(await store.checkPublic(binding, name, 7, false), false);
	install(origin);
	const record = JSON.parse(new TextDecoder().decode(sealed));
	for (const field of ["ca", "origin", "account"]) {
		records[0] = new TextEncoder().encode(JSON.stringify({ ...record, [field]: "changed" }));
		await assert.rejects(probe);
	}
	records[0] = sealed;
	const wrong = `https://other.local:${address.port}`;
	install(wrong);
	await assert.rejects(store.connect(wrong, token, vault, binding));
	install(origin);
	server.setSecureContext({ cert: unrelatedCert, key: nextKey });
	await assert.rejects(probe);
	await assert.rejects(store.connect(origin, token, vault, binding, undefined, true));
	assert.equal(authorizations.length, after);
	server.setSecureContext({ cert: nextCert, key: nextKey });
	await store.connect(origin, token, vault, binding, undefined, true);
	assert.equal(store.state.customCa, false);
	assert.equal(saved().connection.ca, undefined);
	assert.equal(authorizations.at(-1), `token ${token}`);
});

test("dispatches a comment once using the configured intermediate CA and verified hostname", async (test) => {
	const repo = { id: 2, full_name: "Team/Project", private: false, internal: true, archived: false, has_issues: true };
	const attempts: (string | undefined)[] = [];
	const instance = await loopbackHttps(
		test,
		(request, response) => {
			if (request.method === "POST") {
				attempts.push(request.headers.authorization);
				request.resume();
				request.on("end", () => response.writeHead(421).end());
				return;
			}
			const data = request.url?.endsWith("/user")
				? { id: 1, login: "Tester" }
				: request.url?.endsWith("/issues/7")
					? {
							id: 3,
							number: 7,
							title: "Issue fixture",
							repository: repo,
							pull_request: null,
							state: "open",
							is_locked: false,
							updated_at: "2026-12-10T00:00:00Z",
						}
					: repo;
			response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
		},
		{ cert: firstCert, key: firstKey },
	);
	const api = new GiteaApi(instance, "fixture_secret_token", undefined, new X509Certificate(intermediateCert));
	const input = { repo: repo.full_name, number: 7, pr: false, body: "Fixture comment" };
	const target = await api.commentTarget(input, "Fixture agent");
	assert.equal(target.repoInternal, true);
	assert.equal(await api.postComment(target, input.body, () => true), "uncertain");
	assert.deepEqual(attempts, ["token fixture_secret_token"]);
});
