# Portainer

Connect Portainer instances as workspace-inheritable things in **Settings → Things**, inspect live Docker environments, Compose stacks, containers, and disk usage in the **Portainer** session pane, and give agents bounded Code Mode workflows while keeping API keys sealed on the server.

[![Portainer pane showing two Docker hosts, the selected host’s Compose stacks and disk usage, and a Docker stats snapshot for the Prometheus container.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/portainer-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/portainer-pane.png)

## Add and configure an endpoint

Open **Settings → Things → + New → Portainer endpoint** in **This Pi**, a project, or a session:

- Enter a hostname, IP address, or full URL and a Portainer access token (`ptr_…`). A bare hostname uses HTTPS on port 9443. Use an access token from a Portainer account with only the environments and permissions you want to share.
- Select **Test connection** to check that the token can list Docker environments. The test also shows the Portainer version and stack count when available. If the key works but has no visible Docker environments, the test says so. **Save anyway** lets you add an offline endpoint. API keys live in Pi Roam's active vault. Changing the URL requires re-entering the API key.
- New endpoints verify TLS certificates and start in **Read-only mode**, with **Allow destructive workflows** off. Use **Allow self-signed TLS** only on a trusted network. An explicit `http://` proxy URL sends `X-API-Key` in cleartext to that proxy; use HTTPS where possible.

People with **Edit** manage the connection, credentials, and guardrails. People and session agents with **Use** can inspect environments and perform any actions allowed by both the endpoint's guardrails and the Portainer token. Turning off read-only mode grants those write capabilities to everyone with **Use**, including inherited access in sessions below the endpoint's workspace.

## Preferences and session pane

Choose **+ → Portainer** in a session. The pane selects an inherited Portainer connection; **Docker environment** selects a host managed by that connection. Each host card shows the Docker version, capacity and Portainer’s last snapshot time when available.

Filter **Docker hosts**, **Compose stacks**, **Containers** and **Disk usage** independently. Choose **View host** to see that host’s stacks, containers and Docker disk usage. The **All**, **Running** and **Standalone** filters apply to containers only. Open **Details** on one running container for a Docker stats snapshot; CPU can exceed 100% across several cores, and network and disk I/O readings are counters since the container started. Docker does not provide history through this view.

The header shows when the server last fetched the inventory. **Refresh** fetches it again and updates the open container’s stats. A failed refresh keeps the last successful inventory for that host. Offline or refused reads are marked as unavailable; they are not zero counts.

Open **Your preferences → Portainer** to choose a default container filter, show or hide the pane, or change automatic refresh. **Refresh scale** sets cadence, not a history window: at the default five **Refresh minutes per hour of scale**, Hour refreshes every five minutes, Day every two hours and Week every 14 hours. Automatic refresh runs only while the dashboard is visible.

## Agent workflows in Code Mode

Agents discover and call Portainer operations progressively under `rcarmo__portainer__endpoint`:

- `discover` and `overview` find inherited Portainer endpoints and read live environment, stack, container, and disk-usage summaries.
- `capabilities`, `recommend`, and `workflow_help` narrow 42 workflows across six families (`container`, `endpoint`, `image`, `network`, `stack`, and `volume`) before calling `workflow`—including `stack.pull_and_update` for Compose stacks and `container.upgrade` with automatic rollback if a replacement standalone container fails to start.
- `request` (`request_help`) runs raw `/api` and Docker Engine proxy requests or sequential batches when curated workflows do not cover an endpoint. Raw writes require read-only mode to be off and **Allow destructive workflows** to be on. Batch retries apply only to reads.
- `open_pane` opens Portainer beside the conversation. `close_pane` asks connected browsers to close open Portainer tabs in that session.

Container upgrades are for standalone Docker containers. The workflow pulls the image before stopping the original, preserves an originally stopped state, and attempts to restore the original when a replacement fails to start. A lost connection can leave the outcome uncertain; inspect the containers before retrying. Use the stack workflow for Compose-managed containers.

## How it works

The Pi Roam server performs each authenticated request. It reads the API key from the active vault for the duration of the operation, checks the endpoint guardrails, and clears the mutable secret buffer afterward. The browser sends the key to the server when a person enters it. Dashboard reads and session tools never receive the stored key.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Browser["`**Browser**
Endpoint view, pane, settings`"]
  Worker["`**Session worker**
Code Mode tools`"]
  subgraph Server["Pi Roam server"]
    Endpoint["`**Portainer endpoint**
Guardrails and HTTP client`"]
    Vault["`**Active vault**
Sealed API key`"]
  end
  Portainer["`**Portainer**
/api & Docker proxy`"]
  Browser --> Endpoint
  Worker --> Endpoint
  Vault <--> Endpoint
  Endpoint <--> Portainer
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.portainer
```
