# Configure Hydra delivery profiles

A delivery profile lets an agent provision a Hydra machine without an owner shell or a platform plugin dependency. An operator configures a trusted command once on the Pi server. The agent selects the profile, the Pi owner approves the exact destination and runtime account in Inbox, and Hydra sends the verified setup block to the command on private stdin. Hydra returns status and checks the guest’s pairing against its slot.

## Set up a profile

1. Confirm the exact target, root access, and the session where the agent may request this route. Test the transport with harmless input before configuring it. Use existing platform permissions and credentials; never enable a new root login for Hydra. A native Pi Roam root Machine needs no profile.
2. In the Pi’s private Hydra state directory (`PI_HYDRA_DIR` or `hydra` under that Pi’s data directory), create `handoffs` with mode 0700. Write `<id>.json` with mode 0600, owned by the Pi OS user. Use a lowercase ID starting with a letter, followed by up to 47 lowercase letters, digits or hyphens. Hydra rejects symlinks, writable-by-others paths at the profile boundary, oversized files and more than 32 profiles. The runner is Linux-only.
3. Set `workspace` to the exact session ID, `label` to a name the agent can recognise, and `destination` to the stable target the owner should check. Do not include passwords, tokens or private pairing data. Choose `delivery: "private-stdin"` for input the transport does not retain. Use `"retained-payload"` if it can persist the block, such as Docker exec arguments or an instance seed. Inbox warns about this retention.
4. Set `script` to a fixed POSIX shell script. It runs on This device as the Pi OS user, with `/` as its working directory and a clean environment. For the TypeScript helpers use the absolute path to Pi Roam’s Node executable and the reviewed helper file. Use absolute credential references; do not embed credentials or accept an agent’s command or target as input. Keep the approved destination fixed. The script reads exactly one setup block on stdin, sends it once, and exits zero only after a confirmed execution or an accepted first-boot submission. Do not echo it, trace the shell, fork a background job or retry a lost dispatch. Hydra discards output. Updating the profile invalidates a pending approval. Changes to external helpers and credentials remain the operator’s responsibility.

Example for an existing, authorised Docker CLI:

```json
{
  "workspace": "SESSION_ID",
  "label": "Lab container",
  "destination": "Local Docker engine, full reviewed container ID",
  "delivery": "private-stdin",
  "script": "exec /usr/bin/docker exec -i FULL_CONTAINER_ID /bin/sh -s"
}
```

The target in this Docker example must already run systemd and keep its units, binaries and pairing identity. The Docker CLI example requires the configured Pi user to already have access to that engine. Container root does not install on the Docker host. Never set up a profile with a general-purpose root shell on This device. A node shell profile should forward only to its reviewed guest.

## Choose the delivery command

| Route | Profile command and checks |
| --- | --- |
| Rooted Android | Use the [Termux ADB handoff](https://github.com/rcarmo/pi-roam-plugins/blob/main/tools/hydra/ANDROID.md) with an authorised, fixed serial. This route selects `install-android.sh` and runs work as the Termux app user. |
| SSH, including existing sudo | Use the reviewed `tools/hydra/handoff-ssh.ts` helper from this repository. Fix `--host`, `--user` and `--known-hosts` to the verified destination. It checks SSH’s host key before authentication, starts a fixed root shell and waits for readiness before feeding the block. Use `--sudo` for existing sudo, plus `--password-file` and/or `--sudo-password-file` only if needed. These are separate private mode-0600 files, never passed to Hydra as tool arguments. Retire a throwaway credential after the attempt. |
| Shell or console bridge | Use an authorised fixed, non-interactive command that forwards stdin to `/bin/sh -s` on the confirmed target. Test stdin and exit status with harmless input. Do not use a console that records input as `private-stdin`. |
| Proxmox QEMU | From an authorised node runner, `qm guest exec VMID --pass-stdin 1 -- /bin/sh -s` forwards stdin to the running guest agent. Pin the node and VM ID and check the returned guest exit status, not just the client exit. A client using the guest-agent API must send stdin in `input-data` and poll the returned PID. Use `retained-payload` if the management plane may retain the request. |
| Proxmox LXC | From the reviewed node, `pct exec CTID -- /bin/sh -s` forwards to that container. Confirm the CTID and guest systemd instance. Test stdin before approving. Do not run `/bin/sh -s` directly on the node. |
| Portainer | Use the reviewed `tools/hydra/handoff-portainer.ts` helper, with a credential-free HTTPS `--url`, a fixed `--endpoint`, `--container` with the full container ID, and a private `--token-file`. The Docker exec runs as the container’s configured exec user, which must already be root. The helper uses one `/bin/sh -c` argument. Mark the profile `retained-payload` because Docker may retain the temporary bootstrap in exec metadata. The helper starts once, waits for Docker’s exit status, and never resends the command. It rejects payloads over 2,048 bytes rather than splitting them. If the limit or retention is unsuitable, prefer authorised Docker attached stdin or another private route. Preserve the endpoint’s RBAC and exec policy. |
| Cloud-init or bare-metal unattended boot | Wrap the input as a YAML literal scalar in the per-instance `runcmd` command `[/bin/sh, -c, block]`, or the equivalent final-stage command in the target’s unattended installer. Attach it and start only that reviewed instance, through the existing provider or bare-metal orchestration. Use `retained-payload` and generate only when the instance is ready to boot. Do not store it in reusable templates, golden images or shared snippets. A power control by itself cannot deliver the install block. |

Use a wrapper for any transport that reports JSON or an asynchronous job. For a first-boot profile, exit zero after the boot submission is accepted; Hydra then waits for the intended slot to pair within the install window. After a timeout, lost response or non-zero exit, inspect the target and Link status. An exit is not proof of pairing. Reconcile what ran before requesting a fresh invitation.

## Use the profile from an agent

Read `rcarmo.hydra:hydra-provision`. Find or request the intended unpaired Hydra Thing, list `rcarmo__hydra__provision__handoffs({})`, and submit `rcarmo__hydra__provision__request({ machine, handoff, execution_user })`. Omit `execution_user` for the managed or retained account. Check status and verify the link and account after approval. Keep the transport configured only where it is needed; deleting a profile stops new requests and prevents an outstanding review from starting it. It does not erase a paired machine or recall a payload already delivered.
