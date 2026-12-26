# Proxmox

Compare resource use across Proxmox VE nodes, guests and storage pools in the **Proxmox** session pane. The dashboard is read-only. Agents need permission to change the cluster through Code Mode.

[![Proxmox pane comparing one hour of resource usage on two nodes, with a running VM, an LXC container and storage usage for ZFS and NFS.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/proxmox-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/proxmox-pane.png)

## Connect a cluster

1. In **This Pi**, a project or a session, open **Settings → Things → + New → Proxmox cluster**. Sessions below that workspace can inherit the connection.
2. Enter a hostname, IP address or full API URL. A bare hostname uses HTTPS on port 8006. Use a Proxmox API token with access only to the resources and actions you want to share.
3. Enter the **Token ID** (for example, `monitor@pve!piroam`) and **Token secret**. Pasting `PVEAPIToken=user@realm!id=secret` or `user@realm!id=secret` into **Token secret** fills in the ID too.
4. Select **Test connection**. Pi Roam checks the Proxmox VE version and requests cluster status and resource details. The test can succeed even if the token cannot read the full inventory. After a failed test, **Save anyway** lets you add an offline host.

Pi Roam verifies TLS certificates by default. Use **Allow self-signed TLS** only on a trusted network. Prefer HTTPS: an `http://` proxy URL sends the token to the proxy in clear text. If you change the API URL, enter the secret again.

## Find a node, guest or storage pool

Choose **+ → Proxmox** in a session and select a cluster. Each section has its own filter. Enter several terms to match them together, such as a guest tag and a node name. **Escape** clears the active search. Collapsing a section keeps its filter.

- Under **Nodes**, compare CPU, RAM and root filesystem usage for up to six nodes per page. Expand **I/O and network** for I/O wait and network rates.
- Under **Guests**, select **VMs** for QEMU virtual machines or **LXC** for containers. Open **Details** to see CPU, RAM, disk activity and network traffic. Opening another guest closes the first.
- Under **Storage**, check each pool’s node, content types, used space and total capacity.

## Read and refresh the charts

Choose **Hour**, **Day** or **Week** for all charts. Give the token permission to read the resource’s history from the Proxmox round-robin database (RRD). Each point is an interval average. **Peak** is the highest of these averages. Gaps mark missing samples.

Hover over or tap a chart for the reading and UTC timestamp. With the chart in focus, use the arrow keys to step between samples. The sample time can differ from the inventory timestamp in the header.

The pane and cluster page mark the inventory **Stale** after one refresh interval. **Refresh** fetches the inventory and reloads visible charts. If the inventory request fails, the previous snapshot keeps its original timestamp.

In **Your preferences → Proxmox**, choose the initial window (default **Day**), hide the pane from session menus or turn off **Auto-refresh while visible**. With **Refresh minutes per hour of scale** set to the default of 5, **Hour** refreshes every five minutes, **Day** every two hours and **Week** every 14 hours.

## Share a resource with the agent

In the session pane, choose **Send to Agent** on a node, guest or storage card. The preview identifies the cluster by its Pi Roam Thing ID and names the selected resource. A guest reference includes the type, VMID and node. A storage reference includes the node or says the storage is cluster-wide.

To share counts instead, use **Send to Agent** in the header. This previews node, VM and container totals and quorum when available, without resource names.

Check the preview, add an optional note and choose **Send**. Everyone who can read the conversation can see the message. Neither action includes the server URL, credentials, charts or the rest of the inventory.

## Control what agents can change

People with **Edit** manage the connection, token and **Workflow guardrails**. Changes apply to everyone with **Use**, including agents and people who inherit access. Proxmox also checks the token’s permissions.

- New clusters have **Read-only mode** on and **Allow destructive workflows** off. Agents can inspect the cluster and make raw `GET` requests.
- Turning off **Read-only mode** allows actions such as starting a VM (`vm.start`) or running commands through the QEMU guest agent (`vm.agent.exec`).
- Rolling back a snapshot (`vm.snapshot.rollback`), stopping a VM (`vm.stop`) and sending raw requests other than `GET` also require **Allow destructive workflows**.

## Run a workflow in Code Mode

Under `rcarmo__proxmox__cluster`, use `discover` to find available clusters and `overview` to inspect nodes, VMs, LXC containers and storage. `open_pane` opens the dashboard beside the conversation. `close_pane` asks connected browsers to close Proxmox tabs in that session.

Use `capabilities` to browse 59 workflows by family (`cluster`, `node`, `storage`, `backup`, `vm`, `guest-agent`, `lxc`, `task`, `metrics`) or `recommend` to search by task. Check the arguments and restrictions with `workflow_help` before calling `workflow`.

For other operations, see `request_help`. Use `request` for raw `/api2/json` calls, individually or in sequential batches. Batch retries apply only to `GET` requests.

## Where the token goes

The browser sends the secret to Pi Roam when you enter it. The server stores it in the active vault, checks the workflow rules and authenticates requests to Proxmox VE. It clears the temporary secret buffer after each operation. Dashboard reads and session tools never receive the stored secret.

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
    Cluster["`**Proxmox cluster**
Apply workflow rules`"]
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
