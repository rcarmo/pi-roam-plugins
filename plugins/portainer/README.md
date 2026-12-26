# Portainer

The **Portainer** session pane shows running containers, Compose stacks and Docker disk usage by host. The dashboard is read-only. Agents need permission to change a host through Code Mode.

[![Portainer pane showing two Docker hosts, the selected host’s Compose stacks and disk usage, and a Docker stats snapshot for the Prometheus container.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/portainer-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/portainer-pane.png)

## Connect a Portainer server

1. In **This Pi**, a project or a session, open **Settings → Things → + New → Portainer endpoint**. Sessions below that workspace can inherit the connection.
2. Enter a hostname, IP address or full URL. A bare hostname uses HTTPS on port 9443. Paste a Portainer access token (`ptr_…`) into **API key**. Use an account with access only to the environments and actions you want to share.
3. Select **Test connection** to count the Docker environments the key can see. Pi Roam also checks the Portainer version and stack count where available. If the test succeeds but shows no Docker environments, check the account’s access. After a failed test, **Save anyway** lets you add an offline server.

Pi Roam verifies TLS certificates by default. Use **Allow self-signed TLS** only on a trusted network. Prefer HTTPS: an `http://` proxy URL sends `X-API-Key` to the proxy in clear text. If you change the API URL, enter the key again.

## Inspect a Docker host

Choose **+ → Portainer** in a session. If several servers are available, select a **Portainer endpoint**. Choose **View host** under **Docker hosts** or select a host from **Docker environment**. Each card shows the Docker version, capacity and time of Portainer’s last host snapshot when available.

Filter **Docker hosts**, **Compose stacks**, **Containers** and **Disk usage** independently. **All**, **Running** and **Standalone** apply only to containers. Disk usage covers images, volumes, writable container layers and the build cache.

Open **Details** on a running container to see its **Docker stats snapshot**. CPU usage of 100% represents one core, so a container can exceed 100%. Network and disk I/O counters show totals since the container started. Choose **Refresh sample** for another reading. This view has no history.

## Share a resource with the agent

In the session pane, choose **Send to Agent** on a Docker host, stack, container or disk usage card. The preview identifies the Portainer endpoint by its Pi Roam Thing ID and includes the Docker host number. It also shows the host name, stack name and ID, container name and short ID, or disk category, depending on the card. You can reference another host without switching to it.

To share counts instead, use **Send to Agent** in the header. This previews the selected host number, status and known container counts, without resource names.

Check the preview, add an optional note and choose **Send**. Everyone who can read the conversation can see the message. Neither action includes connection URLs, API keys, logs or the rest of the inventory.

## Refresh the inventory

The header shows when Pi Roam last fetched the inventory. **Refresh** updates it and the open container’s stats. If the refresh fails, the last successful inventory for that host stays on screen. Offline hosts and refused requests can leave counts unavailable.

In **Your preferences → Portainer**, choose the initial container filter (default **All**), hide the pane from session menus or turn off **Auto-refresh while visible**. **Refresh scale** controls how often Pi Roam checks the host. With **Refresh minutes per hour of scale** set to the default of 5, **Hour** refreshes every five minutes, **Day** every two hours and **Week** every 14 hours.

## Control what agents can change

People with **Edit** manage the connection, key and **Workflow guardrails**. Changes apply to everyone with **Use**, including agents and people who inherit access. Portainer also checks the account’s permissions.

- New endpoints have **Read-only mode** on and **Allow destructive workflows** off. Agents can inspect the host and make raw `GET` requests.
- Turning off **Read-only mode** allows actions such as redeploying a stack or running commands inside a container (`container.exec`).
- Deleting a container, pruning images and sending raw requests other than `GET` also require **Allow destructive workflows**.

## Run a workflow in Code Mode

Under `rcarmo__portainer__endpoint`, use `discover` to find available connections and `overview` to inspect environments, stacks, containers and disk usage. `open_pane` opens the dashboard beside the conversation. `close_pane` asks connected browsers to close Portainer tabs in that session.

Use `capabilities` to browse 42 workflows by family (`container`, `endpoint`, `image`, `network`, `stack`, `volume`) or `recommend` to search by task. Check the arguments and restrictions with `workflow_help` before calling `workflow`.

- For a Compose stack, `stack.pull_and_update` pulls images and redeploys the stack.
- For a standalone container, `container.upgrade` pulls the image before stopping the original. If the original was stopped, the replacement stays stopped. If the replacement fails to start, the workflow attempts to restore the original. After a lost connection or an incomplete rollback, inspect the containers before retrying.

For other operations, see `request_help`. Use `request` for raw `/api` or Docker Engine proxy calls, individually or in sequential batches. Batch retries apply only to `GET` requests.

## Where the API key goes

The browser sends the key to Pi Roam when you enter it. The server stores it in the active vault, checks the workflow rules and authenticates requests to Portainer. It clears the temporary key buffer after each operation. Dashboard reads and session tools never receive the stored key.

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
Apply workflow rules`"]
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
