# Check Docker hosts in Portainer

When someone asks about container status, stack ownership or disk usage, identify the Portainer connection and Docker environment separately. Start with a read-only inventory.

## Identify the host

Inspect `api("rcarmo__portainer__endpoint")` in Code Mode. Call `rcarmo__portainer__endpoint__discover({})`. Match the endpoint name and workspace, check `may` for `use` and review the connection’s guardrails. Ask if the target is ambiguous.

1. Pass the Thing ID as `endpoint` to `rcarmo__portainer__endpoint__overview({ endpoint })`. To narrow the result, add the numeric Docker host ID as `environment_id`. Offline or inaccessible hosts can have missing counts.
2. Check `rcarmo__portainer__endpoint__workflow_help({ workflow: "container.list" })`. In workflows, the Docker host number goes in `endpoint_id`. Call `rcarmo__portainer__endpoint__workflow({ endpoint, endpoint_id, workflow: "container.list" })` to check Compose ownership.
3. For visual review, `rcarmo__portainer__endpoint__open_pane({})` shows the read-only dashboard. A container’s CPU percentage counts one core as 100%. I/O counters are cumulative.

## Respect the connection policy

New connections are read-only. People with Edit manage keys and guardrails. Running commands inside a container (`container.exec`) also requires destructive opt-in. Portainer also checks account permissions. Never request a key or use a raw request to bypass a refusal.

Confirm the exact target, impact and recovery plan before any change, especially a redeployment or deletion. After an interrupted operation, inspect the current state before retrying. Keep logs, environment values and credentials out of chat.

For standalone upgrades, review the inspected settings and mount ownership before acting. `container.upgrade` keeps the stopped original until it verifies a ready replacement. For `needs_review`, an interrupted call or a permission refusal, ask an authorised person to inspect the original and replacement by exact ID where known, and check the intended backup name before retrying. Do not infer whether a request took effect or bypass a refusal. Restarting the original does not undo changes to shared data.

## Inspect stacks without exposing values

`stack.list`, `stack.resolve`, `container.inspect` and structured raw responses show environment variable names, not values. `stack.file` does not return the authored Compose file. `container.compose` is a diagnostic preview with the environment omitted; do not use it as deployment input. For an authored file or variable edit, ask the person to use Portainer directly.

To refresh images for an existing stack, `stack.pull_and_update` uses the original file and variables internally. Do not copy a tool result into `stack.update` or a raw write. Logs, command output and unrelated raw response fields can still contain secrets.

People with **Edit** in the connection’s home workspace can test a saved connection in **Your preferences → Portainer → Connections**. They can open that exact connection with **Connection preferences** in its Settings. New stages the credential without a probe; only the person starts the saved test. The certificate option is for HTTPS only and applies to that saved destination. After a credential or guardrail change, inspect the service before retrying: it may already have acted on a dispatched request.

People with **Use** can pin hosts and containers and save collapsed sections per endpoint and Docker environment from the dashboard. These are personal preferences. Agent tools and Send to Agent previews never include them.

A person can share resource cards from the standalone dashboard or session pane using **Send to Agent**. The standalone dashboard asks for a session and conversation; the session pane uses its own conversation. The person reviews the reference before sending.

## Native container access

[Container Machines](container-machines.md) require a dedicated verified Portainer-to-Docker connection pinned to HTTP/1.1. Portainer endpoint Use, `container.exec` and raw proxy requests do not enrol a Machine or grant native Work. A person with Edit on the source and Make in the destination must select and review the exact target in the native Add Thing form. They can open that form from a host or container card, or from Settings → Things. Card starts show the selected target; **Change target** opens the pickers and manual entry. A missing target is never replaced automatically. There is no Code Mode enrolment, transport, or override tool. Do not retry an unsupported upgrade with a different route, an insecure connection or a console.

[Sandbox Machines](sandbox-machines.md) use restricted containers Pi Roam provisions from a supported stock template or an image already on the host, with CPU, RAM, PID and storage caps, and no network by default. They do not expire. Generic Machine removal detaches Pi Roam but leaves the container in Docker. Only a person can use **Remove Portainer Machine** in Machine Settings to review and confirm deleting the container after detach. It is off by default, requires workspace Move, Machine Use and original source Edit, and has no agent tool. A person can check their result in Your preferences → Portainer → Recent Machine removals. Separate endpoint **Use** with destructive workflows enabled can grant raw management access, including removal of the underlying container. If a task needs a sandbox, ask the person to make one and grant Work on the resulting Machine. If setup reports an uncertain outcome, ask the person to inspect the reviewed Docker host in Portainer before retrying. Never infer that a missing Machine, a container name, or a label authorises deletion. A sandbox with Docker support is privileged: treat Work access to it as host-level trust.

When your task is blocked on a native Machine, use the native Question tool (`pi__things__workspace__ask`) or ask in chat. Name the endpoint, Docker environment, exact container or sandbox template, destination workspace and why Work is needed. Ask an authorised person to review and make it using the native form above. The question does not provision anything. After they reply, verify the Machine and its Work grant with `pi__things__workspace__things` before use. Do not create a substitute through raw Portainer calls.

People can edit their own sandbox image templates in **Your preferences → Portainer**. Choose **Use a template** in the form to stage a reference without contacting a registry or changing Docker. For a supported stock reference, **Make** confirms the digest pull, sandbox creation and fixed console install of the verified public pi-env release. Pi Roam performs these steps after consent and enrols only after verification. This workflow is people-only and requires source Edit and workspace Make. Prepared local images and manual entry retain their separate Review and Make flow.
