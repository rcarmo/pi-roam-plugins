# Subscriptions

The Coding sidebar and **Subscriptions** session pane show Pi owners the allowances, reset times and prepaid balances reported by their providers.

[![Light-mode Subscriptions pane. Kiteforge AI has used 64% of its five-hour allowance and 27% of its weekly allowance. Mint Lantern has $48.60 in available credit.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-pane.png)

## Check whether an allowance will last

Choose **+ → Subscriptions** in a session or run **Open subscriptions pane** from `Cmd+K` / `Ctrl+K`. Compare the percentage of the allowance used with the percentage of time elapsed in each window. The coloured gap shows how far ahead of or behind a steady pace you are.

In this example, Kiteforge AI is **ahead of pace** in its five-hour window (64% used, about 40% elapsed) and **behind pace** for the week (27% used, 50% elapsed). Both screenshots use fictional providers, original logos and sample data.

**Forecast** estimates when you will reach the limit at the average rate since the window began. **Not before reset** means the allowance should last at that rate. Prepaid accounts show available credit and, where the provider reports it, spending this month. For local token counts and cost estimates, use **Usage**.

In the session pane, **Send to Agent** previews the active provider’s quota percentages. It does not include other accounts, account names, credit balances or billing details.

## Check the active account in the sidebar

Open the ring beside **Inbox** to see how much of the current allowance remains. The ring stays visible when you collapse the sidebar or hide its account list. Its popover names the allowance shown. It normally shows the primary window, switching if another window has reached its limit or is forecast to run out sooner. After a scheduled reset, the last reading remains until the provider confirms the new one.

[![Dark-mode sidebar with the footer gauge expanded beside Inbox. The popover shows 36% of Kiteforge AI’s current allowance left and $48.60 in Mint Lantern credit.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-footer.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-footer.png)

The sidebar puts the active account first. It follows the selected model in the conversation, focused subagent tab or New Session composer. Switching providers does not expand or collapse account cards. The sidebar and session pane remember your manual choices for each account until you reload the page. If the active provider has no meter, the ring shows no quota. Open it to see other accounts.

Choose **Show in sidebar** or **Hide in sidebar** in the footer, or change **Show subscriptions in the sidebar** in **Your preferences → Subscriptions**. The list sits above the optional PowerToys host meters (`order: 20`). Both the list and the ring disappear when there are no supported accounts.

## Supported accounts

Pi Roam finds configured model providers (`ModelProvider` things) in Global and other workspaces. It uses their `ProviderMark` icons to identify accounts.

- GitHub Copilot and OpenCode Go report subscription limits. Anthropic and xAI require a subscription OAuth sign-in.
- Mistral reports the monthly API allowance, separate from Vibe and prepaid credits. Its billing endpoint is in beta and may refuse your API key. Subscriptions skips accounts that require a model-specific key.
- Radius, OpenRouter, DeepSeek, Moonshot AI and Moonshot AI CN report balances. Radius checks billing at this Pi’s configured gateway, including a configured custom HTTPS origin. If you change the gateway, sign in again before checking usage.
- For **OpenAI** with **Sign in with ChatGPT**, select [ChatGPT usage](https://chatgpt.com/settings/usage). This opens the account signed in to ChatGPT in your browser, which may differ from the one in Pi Roam. This sign-in does not grant access to the Codex usage endpoint.
- **OpenAI Codex** shows its own usage windows in Pi Roam. Subscriptions skips OpenAI and OpenAI Codex accounts that use API keys, including keys that override stored sign-ins.

## Refresh readings and check access

The server queries providers and caches the results. Choose **Refresh subscriptions** to request an update. If a check fails temporarily, **Stale** marks the last successful reading. An explicit refusal to read usage clears the old numbers and shows **Unavailable**.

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
Poll and cache usage`"]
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
  Service -->|"Owner only"| Tracker
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.subscriptions
```
