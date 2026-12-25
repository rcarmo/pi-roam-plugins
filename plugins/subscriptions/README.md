# Subscriptions

Provider subscription window, pacing, and prepaid credit meters for Pi Roam, with a frameless bottom sidebar pane, a permanent footer gauge with a rich popover, and a splittable session pane.

## Screenshots

These examples use fictional providers, original logos, and sample usage and billing data.

**Session pane.** Open **Subscriptions** from the session’s **+** menu to see what you’ve used, when each window resets, and whether you’re on pace. In this example, Kiteforge AI is ahead of pace in the five-hour window but behind pace for the week.

[![Light-mode Subscriptions pane. Kiteforge AI has used 64% of its five-hour allowance and 27% of its weekly allowance. Mint Lantern has $48.60 in available credit.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-pane.png)

**Sidebar and footer gauge.** Open the ring beside **Inbox** for a quick look at the current allowance and any prepaid balance.

[![Dark-mode sidebar with the footer gauge expanded beside Inbox. The popover shows 36% of Kiteforge AI’s current allowance left and $48.60 in Mint Lantern credit.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-footer.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/subscriptions-footer.png)

## Features

- **Matches Pi Roam model providers**: Discovers configured `ModelProvider` Things across Global and workspaces (using native Pi Roam `ProviderMark` icons) for **GitHub Copilot**, **Anthropic**, **OpenAI** (ChatGPT OAuth), **OpenAI Codex**, **OpenCode Go**, **Radius** (both Global Radius accounts and custom HTTPS gateways), **xAI**, **OpenRouter**, **DeepSeek**, **Moonshot AI**, and **Moonshot AI CN**.
- **Follows the active chat model & provider**: Tracks the model and provider selected in the active conversation, focused subagent tab, or New Session composer, automatically promoting and expanding that provider's meter.
- **Permanent footer gauge with rich popover**: Places a live conic-gradient pace ring + `ProviderMark` beside the **Inbox** icon in the Coding sidebar footer (visible whether the sidebar is expanded or collapsed), opening a rich breakdown popover matching Pi Roam's native Context and Cache figures.
- **Frameless bottom sidebar pane & session split**: Docks a divider-only **Subscriptions** pane above the sidebar footer (leaving `order: 20` below it for CPU/host meters), stays hidden when no supported provider is connected, and exposes **Subscriptions** in every session's `+` pane menu, `Cmd+K` / `Ctrl+K`, and Code Mode (`rcarmo__subscriptions__status`, `rcarmo__subscriptions__pane__open`, `rcarmo__subscriptions__pane__close`).

## OpenAI sign-ins

If you chose **Sign in with ChatGPT** for **OpenAI**, select [ChatGPT usage](https://chatgpt.com/settings/usage) to check limits. The link shows the account signed in to ChatGPT in your browser, which may differ from the account in Pi Roam. This sign-in does not grant access to the Codex usage endpoint.

**OpenAI Codex** shows its own usage windows in Pi Roam. Subscriptions skips OpenAI and OpenAI Codex accounts that use API keys, including keys that override stored sign-ins. If the active provider has no meter, the footer opens your other subscriptions without showing their usage as the active provider’s.

## Architecture

The server checks usage with each provider and sends the results to the owner's browser. API keys and OAuth tokens stay on the server. The browser uses the active model to decide which provider to show first. Agents can use `rcarmo__subscriptions__status` to check only providers their session can use.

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
Usage pace`"]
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
