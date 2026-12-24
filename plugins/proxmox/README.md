# Proxmox

Connect Proxmox VE clusters as workspace-inheritable things in **Settings → Things**, inspect live nodes, QEMU VMs, LXC containers, and storage in the **Proxmox** session pane, and give agents bounded Code Mode workflows while keeping API tokens sealed on the server.

## Add and configure a cluster

Open **Settings → Things → + New → Proxmox cluster** in **This Pi**, a project, or a session:

- Enter a hostname, IP address, or full API URL and a Proxmox token ID such as `monitor@pve!piroam`. A bare hostname uses HTTPS on port 8006. Use a token scoped to the resources and actions you need. Pasting `PVEAPIToken=user@realm!id=secret` or `user@realm!id=secret` into **Token secret** fills in the ID too.
- Select **Test connection** to check the PVE version, cluster status, and resource inventory. **Save anyway** lets you add an offline host. Tokens live in Pi Roam's active vault. Changing the endpoint requires re-entering the secret.
- New clusters verify TLS certificates and start in **Read-only mode**, with **Allow destructive workflows** off. Use **Allow self-signed TLS** only on a trusted network. An explicit `http://` proxy URL sends the token in cleartext to that proxy; use HTTPS where possible.

People with **Edit** manage the connection, credentials, and guardrails. People and session agents with **Use** can inspect the cluster and perform any actions allowed by both the cluster's guardrails and the Proxmox token. Turning off read-only mode grants those write capabilities to everyone with **Use**, including inherited access in sessions below the cluster's workspace.

## Preferences and session pane

Choose **+ → Proxmox** in a session to switch between inherited clusters, filter QEMU VMs and LXC containers, and inspect node CPU history and current storage usage. CPU history requires the token to have access to node RRD data. Open **Your preferences → Proxmox** (or run **Open Proxmox settings** from the command palette) to control whether the pane appears in the menu, set the initial window for node CPU history (**Hour**, **Day**, or **Week**), or jump to clusters configured in **This Pi**.

## Agent workflows in Code Mode

Agents discover and call Proxmox operations progressively under `rcarmo__proxmox__cluster`:

- `discover` and `overview` find inherited clusters and read live node, VM, LXC, and storage summaries.
- `capabilities`, `recommend`, and `workflow_help` narrow 59 workflows across nine families (`cluster`, `node`, `storage`, `backup`, `vm`, `guest-agent`, `lxc`, `task`, and `metrics`) before calling `workflow`.
- `request` (`request_help`) runs raw `/api2/json` calls or sequential batches when curated workflows do not cover an endpoint. Raw writes require read-only mode to be off and **Allow destructive workflows** to be on. Batch retries apply only to reads.
- `open_pane` opens Proxmox beside the conversation. `close_pane` asks connected browsers to close open Proxmox tabs in that session.

## How it works

The Pi Roam server performs each authenticated request. It reads the token from the active vault for the duration of the operation, checks the cluster guardrails, and clears the mutable secret buffer afterward. The browser sends the secret to the server when a person enters it. Dashboard reads and session tools never receive the stored token.

```mermaid
---
config:
  flowchart:
    curve: step
---
flowchart LR
  Browser["`**Browser**
Cluster view, pane, settings`"]
  Worker["`**Session worker**
Code Mode tools`"]
  subgraph Server["Pi Roam server"]
    Cluster["`**Cluster thing**
Guardrails and HTTP client`"]
    Vault["`**Active vault**
Sealed token secret`"]
  end
  PVE["`**Proxmox VE**
/api2/json`"]
  Browser --> Cluster
  Worker --> Cluster
  Vault <--> Cluster
  Cluster <--> PVE
```

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.proxmox
```
