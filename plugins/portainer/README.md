# Portainer

Check what is running on your Docker hosts and what is filling their disks without leaving Pi Roam. The dashboard only reads; agents can change a host only when its settings allow it.

[![Portainer pane showing two Docker hosts, the selected host’s Compose stacks and disk usage, and a Docker stats snapshot for the Prometheus container.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/portainer-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/portainer-pane.png)

## Inspect a Docker host

If no endpoint is available yet, start with [Connect a Portainer server](#connect-a-portainer-server).

Choose **+ → Portainer** in a session. If several servers are available, select a **Portainer endpoint**. Choose **View host** under **Docker hosts** or select a host from **Docker environment**. Each card shows the Docker version, capacity and time of Portainer’s last host snapshot when available.

Filter **Docker hosts**, **Compose stacks**, **Containers** and **Disk usage** independently. **All**, **Running** and **Standalone** apply only to containers. Disk usage covers images, volumes, writable container layers and the build cache.

Open **Details** on a running container to see its **Docker stats snapshot**. CPU usage of 100% represents one core, so a container can exceed 100%. RAM uses decimal MB, GB or TB. Network and disk I/O use binary byte units (KiB, MiB, GiB and larger) and show totals since the container started, not rates. Disk usage uses the same binary units. Choose **Refresh sample** for another reading. This view has no history.

Use the pin button on a Docker host or container card to move it to the top of its matching list. Use **Unpin** to return it to its original order. Pins obey search and container filters and do not select a host. Pi Roam saves your pins and collapsed sections for each endpoint, with separate **Compose stacks**, **Containers** and **Disk usage** choices per Docker environment. Closing the pane or reloading keeps these choices, including on read-only dashboards. Search text, page number and open container details are not saved.

Pi Roam keeps the most recent 24 pins per list and 64 changed sections across your endpoints and environments. These choices do not affect other people. If you edit the layout from two browser tabs, the last saved Portainer layout wins.

## Connect a Portainer server

1. In **This Pi**, a project or a session, open **Settings → Things → + New → Portainer endpoint**. Sessions below that workspace can inherit the connection.
2. Enter a hostname, IP address or full URL. A bare hostname uses HTTPS on port 9443. Paste a Portainer access token (`ptr_…`) into **API key**. Use an account with access only to the environments and actions you want to share.
3. Select **Stage API key**, then **Make**. Pi saves the connection without contacting the server.
4. Open the saved Thing’s **Connection preferences**, or choose it under **Your preferences → Portainer → Connections**. Select **Test connection**. Pi checks the Portainer version and counts the Docker environments the key can see. You need **Edit** in the connection’s home workspace, including for inherited connections.

Pi verifies HTTPS certificates by default. **Skip certificate verification** appears only for saved HTTPS URLs. Use it only on trusted local networks. Portainer Machine routes still require certificate verification. Ordinary connections still support explicit HTTP. HTTP sends credentials without encryption. Changing the full API destination resets the certificate setting and requires re-entering the API key.

## Share a resource with the agent

On a resource dashboard or in the session pane, choose **Send to Agent** on a Docker host, stack, container or disk usage card. The preview identifies the Portainer endpoint by its Pi Roam Thing ID and includes the Docker host number. It also shows the host name, stack name and ID, container name and short ID, or disk category, depending on the card. You can reference another host without switching to it.

On a standalone dashboard, choose a session and conversation before reviewing the snapshot. In a session pane, the preview goes to that pane’s conversation.

To share counts instead, use **Send to Agent** in the header. This previews the selected host number, status and known container counts, without resource names.

Check the preview, add an optional note and choose **Send**. Everyone who can read the conversation can see the message. Neither action includes connection URLs, API keys, logs or the rest of the inventory.

## Refresh the inventory

The session pane and the standalone dashboard share matching inventory reads. Their host selections and expanded cards are independent.

The header shows when Pi Roam last fetched the inventory. **Refresh** updates it and the open container’s stats. If the refresh fails, the last successful inventory for that host stays on screen. Offline hosts and refused requests can leave counts unavailable.

In **Your preferences → Portainer**, choose the initial container filter (default **All**), hide the pane from session menus or turn off **Auto-refresh while visible**. **Refresh scale** controls how often Pi Roam checks the host. With **Refresh minutes per hour of scale** set to the default of 5, **Hour** refreshes every five minutes, **Day** every two hours and **Week** every 14 hours.

## Control what agents can change

People with **Edit** manage the connection, key and **Workflow guardrails**. Changes apply to everyone with **Use**, including agents and people who inherit access. Portainer also checks the account’s permissions.

- New endpoints have **Read-only mode** on and **Allow destructive workflows** off. Agents can inspect the host and make raw `GET` requests.
- Turning off **Read-only mode** allows actions such as redeploying a stack.
- Deleting a container, pruning images, running commands inside a container (`container.exec`) and sending raw requests other than `GET` also require **Allow destructive workflows**.
- Clearing or replacing the API key, or changing the safety settings, stops further local requests and discards stale results. Inspect the service before retrying: it may already have accepted the last request.

## Run a workflow in Code Mode

Under `rcarmo__portainer__endpoint`, use `discover` to find available connections and `overview` to inspect environments, stacks, containers and disk usage. `open_pane` opens the dashboard beside the conversation. `close_pane` asks connected browsers to close Portainer tabs in that session.

Use `capabilities` to browse 42 workflows by family (`container`, `endpoint`, `image`, `network`, `stack`, `volume`) or `recommend` to search by task. Check the arguments and restrictions with `workflow_help` before calling `workflow`.

- For a Compose stack, `stack.pull_and_update` pulls images and redeploys the stack.
- For a standalone container, `container.upgrade` pulls the image before stopping the original. It copies the inspected container settings, including the command, variables, labels, user and health check, and verifies the pulled image ID and the exact set of existing mounts before starting the replacement. If the original was stopped, both containers stay stopped. For a running original, the workflow removes the stopped backup only after a passing health check or five seconds of verified unpaused uptime without a check, followed by a final recheck. It attempts rollback only after verifying a replacement failure. It never forces removal or deletes volumes.
- An uncertain response or an unverified health check pauses automatic recovery. If the result is `needs_review`, inspect both exact IDs, where available, and check the intended backup name before retrying. A lost connection or permission can prevent the result from reaching you. Restarting the original does not undo changes to shared data.

For other operations, see `request_help`. Use `request` for raw `/api` or Docker Engine proxy calls, individually or in sequential batches. Batch retries apply only to `GET` requests, and batches are bounded overall (32 MiB of retained response bodies, five minutes overall, at most 30 seconds per retry wait, and per-request query and body limits).

## Native container execution

[Enrol a dedicated Linux container as a Machine](https://github.com/rcarmo/pi-roam-plugins/blob/main/plugins/portainer/docs/container-machines.md) to use it with Pi Roam Files and agent execution. This requires a separate Portainer deployment pinned to HTTP/1.1 for verified direct Docker connections. An endpoint Thing or a container inspection alone grants no native Machine access.

Or [create a sandbox Machine](https://github.com/rcarmo/pi-roam-plugins/blob/main/plugins/portainer/docs/sandbox-machines.md): pick a source, Docker environment and either a stock template or an image already on the host. Pi Roam provisions a restricted container with CPU, RAM, PID and storage caps and no network by default. The Machine does not expire. Generic **Delete** only detaches Pi Roam. In Machine Settings, **Remove Portainer Machine** also defaults to keeping the container. A person with workspace Move, Machine Use and Edit on the original Portainer connection can separately review and confirm stopping and deleting the container. This can interrupt other connections and discard container data; it does not remove volumes. Check **Recent Machine removals** under Your preferences → Portainer for the outcome. Egress is an explicit opt-in. Privileged Docker-in-Docker requires a prepared local image; the sandbox Machine workflow is people-only. Separate endpoint **Use** with destructive workflows enabled can let an agent manage the underlying container.

When you have **Edit** on the endpoint and **Make** in the workspace, use **Create sandbox** on a Docker host card or **Enrol as Machine** on a running container card. Both open native Add Thing with the card’s exact target. Use **Change target** to see the pickers or enter details manually. Review and make an enrolment or a sandbox from a prepared local image. You can also start in Settings → Things, pick targets by name or enter the full IDs manually. If the source is ineligible, the form explains why and links to endpoint Settings. Save image references under **Your preferences → Portainer → Sandbox image templates**. Choose **Use a template** to stage a reference without contacting a registry. For a supported stock reference, **Make** confirms the digest pull and on-demand sandbox setup. Pi Roam downloads the approved Linux pi-env release and installs it through the sandbox console before enrolment. No image is built or published. Pi Roam leaves pulled image layers on the Docker host.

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

## Inspect environment settings safely

Stack and container inspection, including raw JSON responses, shows environment variable names but not their values. **Stack file** withholds the authored Compose file. A generated **Container compose** preview omits the environment and is not deployable. Use Portainer itself to review an authored file or change its variables.

**Pull and update** still uses the original file and environment stored by Portainer. Logs, command output and arbitrary raw response text are not a general secret filter; review them before sharing.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.portainer
```
