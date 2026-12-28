# Changelog

## [0.1.16] - 2026-12-28

- Move the active account first without reopening or collapsing cards. The sidebar and session pane share manual expand and collapse choices while the browser page is open.

## [0.1.15] - 2026-12-27

- Send Radius billing requests only to the gateway configured for this Pi. Ask for a new sign-in when the credential belongs to a different gateway.

## [0.1.14] - 2026-12-26

- Name the allowance in the Inbox gauge’s popover. The gauge promotes an exhausted window or one forecast to run out before the primary window.
- Remove cached readings when a provider explicitly refuses usage access. Keep the last reading marked stale on temporary failures.
- Use the documented OpenCode Go usage endpoint and show Mistral’s monthly API allowance where its beta billing endpoint accepts the inference key.

## [0.1.13] - 2026-12-26

- Add an agent guide for `rcarmo.subscriptions:agent-guide` in Pi Roam’s built-in Docs.

## [0.1.12] - 2026-12-26

- Show progress while checking connected accounts before the list is available.

## [0.1.11] - 2026-12-26

- Share the active provider’s quota percentages from the session pane. The sidebar and footer gauge do not offer this action.

## [0.1.10] - 2026-12-26

- Skip the scroll reset when the account list is already at the top. This avoids forcing the browser to recalculate styles during session and provider switches.

## [0.1.9] - 2026-12-26

- Keep the sidebar dock and quota gauge in sync with the selected provider without searching the page for the footer and model picker on every streamed reply or meter update.

## [0.1.8] - 2026-12-25

- Require HTTPS for custom Radius billing gateways. Refuse invalid addresses instead of sending the request to a fallback gateway.

## [0.1.7] - 2026-12-25

- Use shared tab matching for pane-close events. Requests still affect only this plugin’s closable tabs in the receiving area.

## [0.1.6] - 2026-12-25

- Keep the subscription dock in place when Pi Roam replaces the sidebar footer. The dock preserves its order relative to PowerToys meters.

## [0.1.5] - 2026-12-24

- OpenAI accounts signed in with ChatGPT now link to ChatGPT usage instead of asking you to reconnect OpenAI Codex. Codex accounts still show their own usage windows.
- Agents can check only providers their session can use. OpenAI and Codex accounts using API keys no longer show another login’s usage.

## [0.1.4] - 2026-12-24

- Added `rcarmo__subscriptions__pane__close` so agents can close the **Subscriptions** pane in the current session.

## [0.1.3] - 2026-12-24

- Added `rcarmo__subscriptions__status` and `rcarmo__subscriptions__pane__open` in Code Mode so agents can inspect redacted provider subscription windows/balances and open the Subscriptions pane.

## [0.1.2] - 2026-12-23

- Simplified plugin description and settings copy to focus directly on Pi Roam provider subscriptions and credit meters.

## [0.1.1] - 2026-12-23

- Opened external API JSON validation schemas (`toOpenSchema`) so extra vendor fields returned by GitHub Copilot (`/copilot_internal/user`), Anthropic, OpenAI Codex, OpenRouter, Radius, xAI, OpenCode Go, DeepSeek, and Moonshot AI validate cleanly.
- Scaled down the footer gauge `Popover` title and headline typography to compact single-line `ui-secondary` (`500` weight) with compact `K`/`M` credit counts.

## [0.1.0] - 2026-12-23

- Initial release of `rcarmo.subscriptions` (`Subscriptions`, #30) with 11-provider quota and credit adapters, frameless bottom sidebar dock, permanent Inbox-side gauge with rich popover, and `SubscriptionsPane` session split.
