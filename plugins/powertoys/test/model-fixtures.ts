import { type ModelInfo, ModelProvider, type ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { ids } from "@earendil-works/pi-roam/v1/testing";

export const anthropic = ids.thing("anthropic-account", ModelProvider);
export const openai = ids.thing("openai-account", ModelProvider);
export const offline = ids.thing("offline-account", ModelProvider);

export function model(id: string, name: string, reasoning = false): ModelInfo {
	return {
		model: ids.model(id),
		name,
		reasoning,
		contextWindow: 80_000,
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
	};
}

export const haiku = model("claude-haiku", "Claude Haiku");
export const sonnet = model("claude-sonnet", "Claude Sonnet", true);
export const gpt = model("gpt-5.2", "GPT-5.2", true);
export const anthropicRow: ProviderRows = {
	provider: anthropic,
	name: "Anthropic work",
	providerName: "Anthropic",
	models: [sonnet, haiku],
};
export const openaiRow: ProviderRows = { provider: openai, name: "OpenAI", providerName: "OpenAI", models: [gpt] };
export const modelRows = [anthropicRow, openaiRow];
