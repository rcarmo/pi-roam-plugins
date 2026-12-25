// Server-only direct HTTPS transport. The checked lookup supplies the actual socket address;
// the request URL still supplies the HTTP Host header and TLS peer name.
import dns from "node:dns";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { isPublicNotifyAddress, validateHttpsDestinationUrl } from "./policy.ts";

const lookupPublic: LookupFunction = (hostname, options, callback) => {
	// Use the absolute DNS name instead of allowing system search domains to expand it.
	dns.lookup(`${hostname.replace(/\.$/, "")}.`, { all: true }, (error, records) => {
		if (error) return callback(error, "");
		if (
			records.length === 0 ||
			records.some(({ address, family }) => isIP(address) !== family || !isPublicNotifyAddress(address))
		) {
			return callback(new Error("Webhook DNS did not return exclusively public addresses."), "");
		}
		if (options.all) return callback(null, records);
		const chosen = records.find(({ family }) => !options.family || family === options.family);
		if (!chosen) return callback(new Error("Webhook DNS did not return the required address family."), "");
		callback(null, chosen.address, chosen.family);
	});
};

export function postPublicWebhook(
	rawUrl: string,
	headers: Readonly<Record<string, string>>,
	body: string,
	signal: AbortSignal,
): Promise<{ ok: boolean; status: number }> {
	const url = validateHttpsDestinationUrl(rawUrl);
	return new Promise((resolve, reject) => {
		// A fresh direct HTTPS connection avoids global proxy settings and unchecked pooled sockets.
		// https.request never follows redirects; only a 2xx response counts as delivered.
		const request = https.request(
			url,
			{
				agent: false,
				lookup: lookupPublic,
				method: "POST",
				headers: { ...headers, "content-length": Buffer.byteLength(body) },
				rejectUnauthorized: true,
				signal,
			},
			(response) => {
				const status = response.statusCode ?? 0;
				// The body is unused. Close the direct connection rather than waiting on it.
				response.destroy();
				resolve({ ok: status >= 200 && status < 300, status });
			},
		);
		request.once("error", reject);
		request.end(body);
	});
}
