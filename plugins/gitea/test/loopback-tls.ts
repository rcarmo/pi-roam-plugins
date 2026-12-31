import dns from "node:dns";
import { once } from "node:events";
import type { RequestListener } from "node:http";
import { createServer } from "node:https";
import type { TestContext } from "node:test";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

// Public test fixture key: never use outside this loopback TLS test.
export const testKey = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg2xetW2N4Pr7c46sl
IPXCa0FDt8LERsJb6GipfTZZELqhRANCAATdSal1dosBKsOO7lRO1/GovhkrkxhW
g4y/CyHG6mY6a/Wa+RJ291FJXii+7A7CcA623EiEK7Epa5dVWkllQ3gO
-----END PRIVATE KEY-----
`;
export const testCertificate = `-----BEGIN CERTIFICATE-----
MIIBQzCB6aADAgECAgEBMAoGCCqGSM49BAMCMBYxFDASBgNVBAMMC2ZvcmdlLmxv
Y2FsMB4XDTIwMDEwMTAwMDAwMFoXDTQ5MDEwMTAwMDAwMFowFjEUMBIGA1UEAwwL
Zm9yZ2UubG9jYWwwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAATdSal1dosBKsOO
7lRO1/GovhkrkxhWg4y/CyHG6mY6a/Wa+RJ291FJXii+7A7CcA623EiEK7Epa5dV
WkllQ3gOoygwJjAWBgNVHREEDzANggtmb3JnZS5sb2NhbDAMBgNVHRMBAf8EAjAA
MAoGCCqGSM49BAMCA0kAMEYCIQCJd0ZVlUGpLx9eqpyhAkmWzj5yt/jVnd4gjmbJ
LHa/MAIhANCw20kCC2wHCSsmBkFVXbDCyRfSUFhnBrEvzUarUeeK
-----END CERTIFICATE-----
`;

export function trustLoopback(test: TestContext) {
	const previous = getCACertificates("default");
	setDefaultCACertificates([...previous, testCertificate]);
	test.after(() => setDefaultCACertificates(previous));
}

export async function loopbackHttps(
	test: TestContext,
	respond: RequestListener,
	identity = { cert: testCertificate, key: testKey },
) {
	const lookup = dns.lookup;
	test.mock.method(dns, "lookup", (host: string, opts: { all?: boolean }, callback: (...args: unknown[]) => void) => {
		if (host !== "forge.local") return Reflect.apply(lookup, dns, [host, opts, callback]);
		if (opts.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
		else callback(null, "127.0.0.1", 4);
	});
	const server = createServer(identity, respond);
	server.listen(0, "127.0.0.1");
	test.after(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	);
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing loopback server address");
	return `https://forge.local:${address.port}`;
}
