# Webhooks: agent guide

How agents make, inspect, configure and test incoming webhooks, and what only people can do.

Webhooks are `rcarmo.webhooks.webhook` things. A webhook delivers only to the session it lives in. A session's own agents are Editors of things in their session, so they can make and manage webhooks there. Elsewhere, the agent's role on the webhook decides what it can do.

## Tools

Find webhooks with `pi__things__workspace__things({ kind: "rcarmo__webhooks__webhook" })` and open one with `pi__things__workspace__open({ thing })`.

| Tool | Needs | Does |
| --- | --- | --- |
| `rcarmo__webhooks__webhook__make({ workspace?, name, methods?, script?, model?, location?, enabled?, redirects? })` | Make in a session | Makes a webhook. Answers `{ webhook }`. It is refused outside a session. |
| `rcarmo__webhooks__webhook__inspect({ webhook })` | Read | Answers `settings`, `rateLimit`, `address`, `urls` without the token, the last 50 invocations and the 30-day `total`. |
| `rcarmo__webhooks__webhook__configure({ webhook, methods?, script?, model?, location?, enabled?, redirects?, expectedRedirects? })` | Edit | Replaces only the given fields. A model must be offered to the session. `null` clears the model or folder. When supplied, `expectedRedirects` refuses a stale redirect edit. |
| `rcarmo__webhooks__webhook__token({ webhook })` | Edit | Reads the token from the vault. Answers `{ token, urls, bookmarkletUrls }`. |
| `rcarmo__webhooks__webhook__rotate_token({ webhook })` | Edit | Issues a new token. The old one stops working at once. |
| `rcarmo__webhooks__webhook__test({ webhook, request, script? })` | Edit | Runs the saved script, or `script` as a draft, on `{ method, query?, headers?, body? }`. Does not submit a prompt, follow a redirect, save settings or add history. Answers `{ ok, prompt, value, output, error, redirect? }`; `redirect` is `{ to, url }` with `url: null` if it is unconfigured. |
| `rcarmo__webhooks__pane__open()` | Session | Opens the Webhooks side pane for everyone viewing the session. |
| `rcarmo__webhooks__pane__close()` | Session | Asks the session's pages to close their Webhooks tabs. Answers `{ requested: true }`; it cannot confirm a tab closed. |

There is no close tool for a webhook's own tab.

## People only

- Set a webhook's own rate limit. Agents have no tool for it, and its tick is for people only.
- Change the Pi-wide body size and rate limit in **Your preferences → Webhooks**. This needs a person at Admin of Pi.
- Copy URLs and bookmarklets from the clipboard actions on the webhook’s page. **Copy redirecting bookmarklet** opens the response in a new tab. **Copy bookmarklet** sends in the background. Neither clipboard action invokes a webhook.
- Use **Script starter** and **Load starter** to fill the local script and Test drafts. The picker never saves a setting or enables a method. Agents can pass their own script and samples to `test`.

## Handling tokens

A token lets anyone invoke the webhook. Prefer asking a person to copy it from the webhook's page for their sender. If you use `token` or `rotate_token`, do not print the value in tool output or include it in files, messages or commits. Rotate it if it leaks.

## Scripts

A script is an async function body with `request` and the `crypto.*` helpers in the README. There is no network, file, timer, module or tool access. Test a draft before saving it with `configure`. Do not put secret keys in scripts or samples. The CI starter's public demo key checks the implementation, not a sender's identity.

- `{ prompt, ...data }` submits a prompt. The text and data are limited to 24,000 characters together.
- `{ redirect: { to: "default" } }` or `{ redirect: { to: "name" } }` redirects without accessing the target conversation. Use only a configured name.
- `{ prompt, redirect: { to: "name" }, ...data }` admits a prompt before redirecting, without waiting for a model response.
- `null` ignores the request. Omit `redirect` or return `redirect: null` to suppress it while submitting a prompt.

`redirects` replaces the whole list: `{ defaultUrl: string | null, named: [{ name, url }, ...] }`. Use at most eight unique names other than `default`. Save trusted absolute HTTPS destinations without credentials, query strings, fragments or webhook routes. Use `{ defaultUrl: null, named: [] }` to clear the list. When there is no script, the default redirects without submitting a prompt. Without a default, the webhook sends the legacy framed prompt.

## Requests

`GET` and `POST` go to `/x/rcarmo.webhooks/<webhook id>` with `Authorization: Bearer <token>` or `?token=`. Successful JSON responses include `ok`, `sent`, `duplicate`, `invocationId` and `requestId`. Redirects answer `303` with a saved `Location`. A same-key retry repeats a redirect only if the original destination still matches the settings. Every missing or wrong token, and every unknown id, gets the same `401` unless the peer reached the failed-token limit. `HEAD` cannot invoke a webhook. Rate limits answer `429` with `Retry-After` and `retryAfter`. See the [request status table](../README.md#requests) for other responses.
