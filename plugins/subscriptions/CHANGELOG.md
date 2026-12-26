# Changelog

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
