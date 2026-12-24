# Notify

Pushover and HTTPS Web Push / webhook operator alerts (`rcarmo.notify`) with `pi.secrets` vault sealing, session transition triggers, quiet-hour suppression, and `rcarmo__notify__push__send`.

## Features

- **`pi.secrets`-sealed credentials:** Seals Pushover App/User keys and HTTPS Web Push / webhook signing secrets exclusively with Pi Roam's primary vault (`Secrets.seal` / `Secrets.unseal`), zeroing decrypted buffers immediately after use and never exposing secret values to session workers or transcripts.
- **Outbound HTTPS URL policy bounds:** Enforces `https:` destinations and rejects loopback (`localhost`, `127.0.0.1`, `::1`) and RFC1918/link-local private network addresses.
- **Session transitions & quiet hours:** Watches session completion and failure transitions with per-trigger toggles and IANA-zoned quiet hours (suppressing `low` and `normal` alerts while allowing `high`-priority failures through).
- **Code Mode tools (`rcarmo__notify`):** Exposes `push__send`, `status`, and `pane__open`.
- **Preferences & side-pane (`~side/rcarmo.notify.pane`):** Configure channels, send a test notification, toggle triggers, and inspect recent deliveries from **Your preferences -> Notify** or the **Notify** session pane.

## How notification routing works

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Worker["`**Session worker**
push__send & transitions`"]
  Gate["`**Notify gateway**
Triggers & quiet hours`"]
  Vault["`**pi.secrets**
AES-256-GCM unseal`"]
  Out["`**HTTPS channels**
Pushover · Web Push`"]
  Worker --> Gate
  Vault --> Gate
  Gate --> Out
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.notify
```
