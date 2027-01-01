// A real version-1 Thing value for the upgrade test. This replaces only the staged server facet.
import { constant, defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { WebhookKindV1, WebhookSettingsV1, webhookPath } from "../../contract.ts";
import { webhooksPlugin } from "../../plugin.ts";

const defaults = { methods: ["POST"] as ("POST" | "GET")[], script: "", model: null, location: null, enabled: true };
const value = webhooksPlugin.thingValue(WebhookKindV1, "webhook-settings", {
	version: 1,
	schema: WebhookSettingsV1,
	empty: defaults,
});

export default defineFacet((host) => {
	thingServer(host, WebhookKindV1, {
		values: [value],
		making: ({ thing, input }, ctx) => value.start(thing, { ...defaults, ...input }, ctx).then(() => undefined),
		implement: ({ self, thing }) => {
			const open = value.at(self, thing);
			const noToken = async () => ({ token: "unused" });
			return {
				settings: () => open.value,
				rateLimit: () => constant({ perMinute: 0 }),
				address: () => constant({ path: webhookPath(thing), origins: [] }),
				history: () => constant({ rows: [], total: 0 }),
				configure: async (patch, ctx) => {
					await open.update((settings) => ({ ...settings, ...patch }), ctx);
					return open.value.value;
				},
				token: noToken,
				rotateToken: noToken,
				test: async () => ({ ok: true, prompt: null, value: null, output: [], error: null }),
				setRateLimit: async (limit) => limit,
			};
		},
	});
});
