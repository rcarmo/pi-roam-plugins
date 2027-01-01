# Check provider quotas and reset times

When someone asks how much allowance remains or when it resets, check the provider’s own reading. Use Usage instead for tokens and estimated costs recorded by Pi.

## Find the right account

Inspect `api("rcarmo__subscriptions")` in Code Mode. Call `rcarmo__subscriptions__status({})`. The agent sees supported accounts the session can Use. An empty list does not mean every account is exhausted.

Match the provider and account before quoting a number. For an update, call `rcarmo__subscriptions__status({ providerId, refresh: true })` with the returned `providerId`. Respect provider cooldowns. Check `stale`, `error` and `usage.checkedAt` where available. Label an old reading with its time. Missing usage is unknown. An explicit usage-access refusal removes cached figures; do not quote an earlier reading as current.

A hidden account appears only while Steward can verify the delegation. An account reached through a Steward carries `viaSteward`: up to 32 count-only masking labels (`exposedModels`, `maskedModels`, `unavailableModels` per steward). Its `providerId` is a provider the session can Use — the upstream when directly visible, otherwise the steward — while `provider`, `thingKind` and `accountName` describe the upstream account. Masked model ids are never included; do not try to infer or enumerate them from the counts. An upstream shown once with a Steward label is the same account, not two allowances.

## Interpret the reading

Distinguish `windows[].usedPercent` from `allowances[].remainingPercent`. Give each window’s duration and `resetsAt` when available. Label estimated percentages and forecasts. Share account names or balances only with permission.

For `openai`, `usage` is null. Direct the person to [ChatGPT usage](https://chatgpt.com/settings/usage) and remind them to check the browser account. Only `openai-codex` reports Codex limits here.

Radius checks billing only at this Pi’s configured gateway. If the sign-in belongs to another gateway, ask the owner to sign in again in Pi.

For `mistral`, the `API month` window is the monthly API allowance, not a balance or Vibe usage. The beta endpoint can refuse an inference key.

For `minimax` and `minimax-cn`, the five-hour and weekly windows cover the M Plan. On tiers with both, M4, DeepSeek, image and video models count only towards the weekly window, so they can still run when the five-hour one is exhausted.

For `zai` and `zai-coding-cn`, the five-hour and weekly windows cover the GLM Coding Plan. Z.AI rounds `usedPercent` to whole numbers, so 100 does not confirm exhaustion. `usage.windows[].limitReached` is `false` and `usage.limitReached` is `null`. The monthly tool-call count appears in `details` when available.

`rcarmo__subscriptions__pane__open({})` opens the session pane. An owner with session **Read** sees only accounts that session can **Use**. Opening it does not grant access. The Coding sidebar and footer use the active session’s grants or, on New Session, the workspace selected in **Where**. **Send to Agent** previews only the active provider’s quota percentages. The plugin cannot buy credit or change plans.

The session token chart for models without a quota account is UI-only. It shows the available history of the latest matching run in the active conversation and is not included in `status` or **Send to Agent**.

Codex credit expiry and monthly-credit details and the Mistral Vibe allowance are in the owner UI only. They are not included in the agent tool or **Send to Agent**.
