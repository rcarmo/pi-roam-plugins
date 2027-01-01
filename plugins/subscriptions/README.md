# Subscriptions

Know whether your provider allowance will last until it resets before you start a long task. The Coding sidebar and **Subscriptions** session pane show Pi owners the allowances, reset times and prepaid balances reported by their providers.

[![Light-mode Subscriptions pane. Kiteforge AI has used 64% of its five-hour allowance and 27% of its weekly allowance. Mint Lantern has $48.60 in available credit.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-pane.png)

## Check whether an allowance will last

Choose **+ → Subscriptions** in a session or run **Open subscriptions pane** from `Cmd+K` / `Ctrl+K`. A reading appears only for a [supported account](#supported-accounts). Compare the percentage of the allowance used with the percentage of time elapsed in each window. The coloured gap shows how far ahead of or behind a steady pace you are. The pacing legend appears only when a ring or bar for the active account shows that gap. The thin line marks elapsed time in both the pane and the footer popover.

In this example, Kiteforge AI is **ahead of pace** in its five-hour window (64% used, about 40% elapsed) and **behind pace** for the week (27% used, 50% elapsed). Both screenshots use fictional providers, original logos and sample data.

**Forecast** estimates when you will reach the limit at the average rate since the window began. **Not before reset** means the allowance should last at that rate. Prepaid accounts show available credit and, where the provider reports it, spending this month. For local token counts and cost estimates, use **Usage**.

In the session pane, **Send to Agent** previews the active provider’s quota percentages. It does not include other accounts, account names, credit balances or billing details.

## Check the active account in the sidebar

Open the ring beside **Inbox** to see how much of the current allowance remains. The ring stays visible when you collapse the sidebar or hide its account list. Its popover names the allowance shown. It normally shows the primary window, switching if another window has reached its limit or is forecast to run out sooner. After a scheduled reset, the last reading remains until the provider confirms the new one.

[![Dark-mode sidebar with the footer gauge expanded beside Inbox. The popover shows 36% of Kiteforge AI’s current allowance left and $48.60 in Mint Lantern credit.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-footer.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-footer.png)

The sidebar and footer show only providers Pi Roam offers in the current session, including inherited providers it can **Use**. On the New Session screen, they follow the workspace selected in **Where**. They stay hidden while the scope is unknown, such as in Inbox. The split pane stays on its own session.

The sidebar puts the active account first. It follows the selected model in the conversation, focused subagent tab or New Session composer. Switching providers does not expand or collapse account cards. The sidebar and session pane remember your manual choices for each account until you reload the page. If the active provider has no account, use the collapsible session token card in the same slot. Its compact status stays visible when collapsed. Expand it to see the chart. Other accounts remain available below it.

Choose **Show in sidebar** or **Hide in sidebar** in the footer, or change **Show subscriptions in the sidebar** in **Your preferences → Subscriptions**. The list sits above the optional PowerToys host meters (`order: 20`). The list and footer stay hidden when there is neither an account nor an active model reading.

## Read session token use without a quota account

Each bar shows tokens from replies completed in that interval. Empty intervals leave gaps. The lower segment shows reported cache reads. **Other tokens** includes uncached input, cache writes and output.

Hover or tap anywhere in the plot to see the interval in local time and its exact counts, including gaps. With the chart focused, use the arrow keys to move between intervals or Home and End to jump to the first or last. Escape dismisses the detail and keeps focus on the chart.

The chart counts replies from the available history of the latest consecutive run for the selected provider account and model in this conversation. Replies are counted by completion time. A successful reply from another provider or model ends the stretch. Copied chat history and failed or aborted replies do not count. Changing the picker without sending a request does not change the recorded history.

The chart updates after a reply is committed. If the pane cannot read back to the start of the run, it marks the total as **At least**. Older replies may be unavailable if their records identify only a provider family, rather than the account that served the request. The chart does not estimate allowances or costs. It is available to owners with Read access to the conversation for models the session can **Use**. It stays out of **Send to Agent** and agent tools.

## Supported accounts

Pi Roam lists configured model providers (`ModelProvider` things) that reach the current scope. It uses their `ProviderMark` icons to identify accounts.

- GitHub Copilot and OpenCode Go report subscription limits. Anthropic and xAI require a subscription OAuth sign-in.
- Mistral shows the monthly API allowance and the separate Vibe allowance when the billing endpoint reports them. These are allowances, not prepaid credits. The endpoint is in beta and may refuse your API key. Subscriptions skips accounts that require a model-specific key.
- MiniMax and MiniMax CN show the five-hour and weekly M Plan allowances. Scale has only the weekly one. The account needs an M Plan key; MiniMax refuses pay-as-you-go keys. Subscriptions skips accounts that require a model-specific key.
- Z.AI and Z.AI Coding CN show the available five-hour and weekly GLM Coding Plan allowances, the plan level and, when Z.AI reports them, the monthly tool calls. The account needs a Coding Plan key. Z.AI does not document this endpoint, so a change on its side can stop the meter. Subscriptions skips accounts that require a model-specific key.
- Radius, OpenRouter, DeepSeek, Moonshot AI and Moonshot AI CN report balances. Radius checks billing at this Pi’s configured gateway, including a configured custom HTTPS origin. If you change the gateway, sign in again before checking usage.
- For **OpenAI** with **Sign in with ChatGPT**, select [ChatGPT usage](https://chatgpt.com/settings/usage). This opens the account signed in to ChatGPT in your browser, which may differ from the one in Pi Roam. This sign-in does not grant access to the Codex usage endpoint.
- **OpenAI Codex** shows its own usage windows in Pi Roam. Subscriptions skips OpenAI and OpenAI Codex accounts that use API keys, including keys that override stored sign-ins.

### Accounts behind a Steward

When a session can use a Steward but not the upstream provider it masks, Subscriptions still shows that upstream account's allowance, labelled with the masking relationship by counts only: "Via Steward Careful Steward · 1 exposed · 2 masked · 1 unavailable". The counts say how many upstream models the Steward exposes, masks and keeps saved but unavailable; model names are never shown in the pane, the footer or the agent tool. If the upstream is also directly visible, it appears once with the Steward label attached, never twice. A Steward that exposes no models, or whose upstream is missing, adds no account.

Hidden accounts require Steward 0.2.2 or later and a current delegation. Subscriptions checks the delegation before opening credentials, before each provider request and before returning the result. If it cannot verify access, directly available accounts still work. Each account shows up to 32 Steward labels. Selecting any other authorised Steward for that account also brings it to the top.

### Check Codex credits

Expand an OpenAI Codex account to see its prepaid balance, monthly credits used and available reset credits. The monthly amount lists the reported cap or **No cap** only when OpenAI confirms it. Dated reset credits show up to eight upcoming expiries; those without a usable date still count towards the reported total. The footer popover shows the next recorded expiry.

The server uses the same account-scoped OAuth sign-in for optional billing reads. A refused, slow or malformed detail read leaves the ordinary quota available. Subscriptions does not import cookies or redeem credits.

## Refresh readings and check access

The server checks scope before querying providers, and caches readings separately for each scope. In an existing session, only owners with session **Read** can see the meters or token chart. On the New Session screen, owners must be able to start a session in the selected workspace. Choose **Refresh subscriptions** to request an update. If a check fails temporarily, **Stale** marks the last successful reading. An explicit refusal to read usage clears the old numbers and shows **Unavailable**.

API keys and OAuth tokens stay on the server. In Code Mode, `rcarmo__subscriptions__status` returns details only for providers the session has permission to **Use**. Agents can open or close the session pane with `rcarmo__subscriptions__pane__open` and `rcarmo__subscriptions__pane__close`.

```mermaid
---
config:
  flowchart:
    curve: step
    rankSpacing: 34
    nodeSpacing: 28
---
flowchart LR
  APIs["`**Provider APIs**
Usage and credits`"]
  Service["`**Pi Roam server**
Check scope and cache usage`"]
  APIs <--> Service
  subgraph Client["Browser"]
    Tracker["`**Active model**
Select provider`"]
    Footer["`**Footer gauge**
Allowance or credit`"]
    Rail["`**Sidebar**
Account meters`"]
    Pane["`**Session pane**
Usage details`"]
    Tracker --> Footer & Rail & Pane
  end
  Service -->|"Owner with scope access"| Tracker
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.subscriptions
```
