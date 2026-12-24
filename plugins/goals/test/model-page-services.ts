import { allow, constant, listOf, obj, plugin, Server, str } from "@earendil-works/pi-roam/v1";
import {
	ModelInfo,
	ModelsRefreshedAt,
	ProviderId,
	type ProviderRows,
	SessionModels,
} from "@earendil-works/pi-roam/v1/providers";
import type { StandIn } from "@earendil-works/pi-roam/v1/testing/page";

// useSessionModels follows the provider list and then each provider's model rows.
// This descriptor mirrors the SDK's private model-row read for page stand-ins.
const ModelProviderModels = plugin("pi.providers").remote("model-provider-models", {
	version: 1,
	params: { provider: ProviderId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { providerName: str(), refreshedAt: ModelsRefreshedAt, defined: str(), models: listOf(ModelInfo) },
});

export function modelPageServices(rows: readonly ProviderRows[]): StandIn {
	return {
		serve: (host) => {
			host.serve(
				SessionModels,
				() => ({
					complete: constant(true),
					providers: constant(rows.map(({ provider }) => provider)),
					listed: constant({
						rows: rows.map(({ provider, name }, at) => ({ provider, name, at })),
						moreAfter: false,
					}),
					definition: async () => {
						throw new Error("Unexpected model definition");
					},
					list: async () => [...rows],
					typed: async () => [],
				}),
				{ admit: () => constant(allow({})) },
			);
			host.serve(
				ModelProviderModels,
				({ provider }) => {
					const row = rows.find((row) => row.provider === provider);
					if (!row) throw new Error(`Unexpected model provider ${provider}`);
					return {
						providerName: constant(row.providerName),
						refreshedAt: constant({ kind: "none" } as const),
						defined: constant(""),
						models: constant({ rows: row.models, moreAfter: false }),
					};
				},
				{ admit: () => constant(allow({})) },
			);
		},
	};
}
