# Webhooks

Give another service, a script or a browser bookmark a token-protected URL that can start work in a session or redirect the caller. Each webhook is a thing in a session, with its own address, settings and history.

**Experimental.** Marked experimental on 2026-12-29. The webhook address is token-protected, and a script runs in the sandbox. Still, treat the address as a secret and review its script before sharing the URL outside your own services.

[![A webhook's page showing its address with Copy URL, Copy URL with token and Copy bookmarklet, then its delivery settings.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/webhooks-thing.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/webhooks-thing.png)

## Create a webhook

Open **Webhooks** from the session menu and choose **New webhook**. You can also add one from the session's **New** menu, under **Configuration**. A webhook delivers only to the session it lives in. If you move it out of a session, it stops delivering and its page says so until you move it back.

Open the webhook from the session's **Webhooks** pane to copy its address and token, set what it accepts, add an optional script and review its history. To try one before sharing the address, choose a **Script starter**, select **Load starter**, then choose **Run test** under **Test**. This uses a local script draft and sample request. Configuring and testing need **Edit** on the webhook.

New webhooks accept `POST` only and use the session's own model and folder. On the webhook's page you can:

- turn it off, or accept `GET` as well as `POST`;
- set a default HTTPS redirect and named destinations;
- enforce a model the session offers, and a working folder for prompts;
- set its own rate limit, in requests per minute. Only people can change this; `0` applies only the Pi-wide limit.

Webhooks apply the chosen folder and model to the main conversation before submitting a prompt. Other webhook deliveries to that conversation cannot interleave these changes. The settings persist, even if a later step fails. A busy agent queues the prompt as a follow-up; queued prompts share the conversation's settings.

## Copy the address and token

**Address** lists the webhook's URL once for this page's address and once for each host name in **Public address**. **Copy URL** copies an address without the token. With Edit on the webhook you also get:

- **Copy URL with token** adds `?token=` for clients that cannot set headers.
- **Copy bookmarklet** sends the current page’s address, title and selection in the background. If the webhook only accepts `GET`, it sends just the address and title. It does not open a tab, even if the webhook redirects.
- **Copy redirecting bookmarklet** sends the page data and opens the result in a new tab, leaving the source page open. With `POST` enabled, it sends a bounded URL-encoded form with the address, title and selection. With only `GET` enabled, it sends the address and title in the query string, without the selection.
- **Copy token** copies the key alone. Send it as `Authorization: Bearer <token>`.
- **Rotate token** issues a new token after you confirm. The old token, URLs and bookmarklets stop working at once.

Paste the copied bookmarklet as a browser bookmark’s URL. Run it only on trusted pages whose address, title and selected text you want to share. A bookmarklet runs on that page with a URL that includes your webhook token. For a visible thank-you page, save a redirect destination and use **Copy redirecting bookmarklet**. A page’s content security policy, including `form-action`, or the browser’s popup policy may block it. The bookmarklet leaves those controls in place.

Pi stores the token in its vault. Anyone with it can send prompts to the session, so share it only with trusted senders. Use a session with only the permissions the automation needs. Prefer the Bearer header: a token in a query string can appear in browser history and proxy logs. Clipboard access requires a secure browser context, such as HTTPS or localhost.

## Set redirect destinations

Under **Redirect destinations**, enter a **Default HTTPS destination**, or choose **Add named destination**. Choose **Save destinations** to apply the changes. A webhook accepts up to eight named destinations. Names start with a lowercase letter, use lowercase letters, digits or hyphens, and contain at most 32 characters. `default` is reserved for the default destination.

Use a trusted final HTTPS page without credentials, a query string, a fragment or a webhook route. Pi never constructs a destination URL from the request. The script can select only an exact name from the webhook's saved list. Pi returns `303 See Other` with the selected `Location`, `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. A client that follows the redirect uses `GET`. Pi does not make the destination request or forward the caller's token, query, headers or body.

Without a script, a default destination redirects without submitting a prompt. Without either, the webhook sends the legacy framed prompt. A script controls both actions: it can return a prompt only, an explicit redirect only, both, or `null` to ignore the request. If it returns both, Pi admits the prompt before issuing the redirect. It does not wait for the model to answer. An invalid destination or failed admission returns an error without a redirect.

## Requests

Send `GET` or `POST` to `/x/rcarmo.webhooks/<webhook id>`. Responses other than redirects are JSON.

| Status | Meaning |
| --- | --- |
| `200` | Sent to the session, or a repeated delivery ID (`duplicate: true`). |
| `202` | The script selected neither a prompt nor a redirect. |
| `303` | Redirect to a saved HTTPS destination. |
| `400` | The request body could not be read. |
| `401` | No token, a wrong token, or no such webhook. These look the same. |
| `403` | The webhook is off. |
| `405` | The method is unsupported or disabled for this webhook. `Allow` lists its enabled methods. |
| `413` | The body is larger than the Pi-wide maximum. |
| `429` | A rate limit was reached. `Retry-After` gives the seconds to wait. |
| `502` | The script failed, a selected destination is unavailable, or delivery could not proceed. |

Only `GET` and `POST` can invoke a webhook. An authenticated `HEAD` on an enabled webhook returns `405` without running the script, adding history or taking a delivery rate slot.

Requests without a valid token cannot run the script, reach a model or enter the history. After 30 refused token attempts from one peer in a minute, requests that supply a token receive `429`. Pi counts by the connection's peer address; clients behind the same reverse proxy can share that limit. Send `x-pi-delivery-id` or `Idempotency-Key` to recognise retries of a completed delivery while it is in history. After the same token, method and rate checks, a retry does not run the script or submit another prompt. It repeats a redirect only if the original name and exact destination are still configured and safe. Otherwise it returns `200` with `duplicate: true`.

## Scripts

A script is optional JavaScript. It runs in the session worker's sandbox for at most 10 seconds and 32 MiB, with no network, files, timers, modules or tools. It receives `request` with `method`, `path`, `query`, `headers`, `body`, `bodyIsUtf8`, `json`, `form`, `webhook` and `receivedAt`. The token query parameter, `Authorization`, `Cookie` and `Proxy-Authorization` are removed. Pi also redacts literal echoes of the accepted token. Keep other credentials out of scripts, samples and payloads.

`request.body` preserves the received text, including whitespace. `bodyIsUtf8` is true if the body contains valid UTF-8 and Pi did not redact it. For signature checks, use `request.body` only when `bodyIsUtf8` is true. Do not reserialise `request.json`. `request.form` is a parsed `application/x-www-form-urlencoded` POST or `null`. Pi accepts up to 8,192 body characters, 32 unique fields, 64 characters per name and 2,048 characters per value for this parser. Malformed escapes and duplicate fields leave `form` unset (`null`).

`crypto.hash`, `crypto.hmac`, `crypto.timingSafeEqual`, `crypto.randomUUID`, `crypto.randomBytes` and `crypto.encode` are available. The **CI failure** starter checks a `sha256=` signature over the raw body with a public demo key. It checks the signature format and compares decoded bytes in constant time. A valid demo signature cannot identify a real sender. Keep Pi's token check and never paste production signing keys into scripts.

| Return | Action |
| --- | --- |
| `{ prompt: "Summarise the event.", event: request.json?.type }` | Submit a prompt with the event as data. |
| `{ redirect: { to: "default" } }` | Redirect without model work. |
| `{ prompt: "Classify this event.", redirect: { to: "thanks" } }` | Admit the prompt before redirecting to `thanks`. |
| `null` | Ignore the request. |

Other keys beside `prompt` and `redirect` are appended to a prompt as JSON. Omit `redirect`, set it to `null`, or return `null` to suppress the default. A prompt and its data may be at most 24,000 characters; a longer result fails. The scriptless framed prompt includes up to 16,000 characters of body.

[![The script editor with a highlighted draft, and a test result showing the prompt the draft returned.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/webhooks-script.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/webhooks-script.png)

### Try a starter

| Starter | Sample behaviour |
| --- | --- |
| Quick test | Preview an acknowledgement prompt for a synthetic POST ping. |
| Shortcut redirect | Preview a GET with the saved default destination and no prompt. |
| Bookmark triage | Admit a prompt with the bookmark data, then redirect to the saved `bookmarks` destination. Accepts the redirecting form POST, the background JSON POST and the GET bookmarklet. |
| Form intake → thank you | Admit a triage prompt for the synthetic form topic, then redirect to the saved `thanks` destination. |
| CI failure | Verify a sample HMAC and prepare a prompt only for a completed failed run. Load the invalid signature sample to test the ignore path. |
| Critical service alert | Prepare a prompt for a critical alert that is still firing. Ignore routine and resolved alerts. |

For **Bookmark triage** and **Form intake → thank you**, Pi returns `303` as soon as the prompt is admitted. It does not wait for model output. If admission fails, Pi does not redirect.

**Load starter** fills the local script draft and Test fields. It asks before replacing a nonempty or changed script or edited sample. **Run test** previews the prompt, redirect or ignore decision with the saved destinations. Test accepts both methods, even if a method is disabled in Delivery. An unconfigured destination is shown without a link. Test does not save settings, send a prompt, follow redirects or add history. Choose **Save script** separately to apply the draft.

## Limits and history

**Your preferences → Webhooks** shows the Pi-wide limits: the largest request body (64 KiB by default, 1 KiB to 1 MiB) and requests per minute across all webhooks (60 by default). People at Admin of Pi can change them. Agents cannot.

The webhook's page lists up to 50 invocations from the past 30 days. Pi keeps the history in `webhooks/invocations.sqlite` under its data directory. Each row has a status and up to 280 characters from the POST body or GET query, with the webhook token removed. Webhook viewers can read these previews, so keep other secrets out of the request. Deleting the webhook removes its history and retires its vault token.

## How it works

The server checks the token and limits. It asks the session worker to evaluate a script only if one is set. Only a prompt accesses the conversation. The server sends any redirect after prompt admission, or directly if no prompt was requested.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Request --> Check["`**Admit request**
Token and limits`"]
  Check --> Decide["`**Choose action**
Script or default`"]
  Decide --> Submit["`**Admit prompt**
If requested`"]
  Decide --> Reply["JSON or 303"]
  Submit --> Reply
```

## Who may do what

| Action | Viewer | Editor | Agents in the session |
| --- | --- | --- | --- |
| Read settings, script, address and history | Yes | Yes | Yes |
| Configure, copy or rotate the token, test | No | Yes | Yes |
| Set the webhook's rate limit | No | Yes | No |
| Change the Pi-wide limits | No | No (Admin of Pi only) | No |

A session's own agents are Editors of things in their session. [The agent guide](docs/agent-guide.md) lists their tools.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.webhooks
```
