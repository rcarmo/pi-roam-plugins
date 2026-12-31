# Use a Hydra machine

When a person wants to work on a paired Linux host, check the machine and workspace before running anything. Hydra supplies a remote environment to Pi Roam’s usual file and terminal tools.

## Check the target

Inspect `api("pi__things__workspace")` in Code Mode. Use `pi__things__workspace__things({ kind: "rcarmo__hydra__machine" })` to match the machine’s name, ID, home and permissions. You need Work on that machine. If it is hidden, disconnected or inaccessible, stop and ask the owner. Never substitute This device.

Check the selected machine and working folder in the tool you intend to use. Commands run as `pi-hydra` by default, or as the selected existing Linux account bound at installation or by an explicit host migration. Confirm the host and scope before making changes. If Hydra reports too many targets or channels, let existing work finish before retrying.

On [rooted Android with Termux](https://github.com/rcarmo/pi-roam-plugins/blob/main/tools/hydra/ANDROID.md), use the fixed ADB handoff. The link and all work share the Termux app account. There is no account migration on Android.

Changing the account on a paired Linux machine is root maintenance on that host. It is not a provisioning request. Check who inherits Work and Use, let active sessions finish, and follow [the execution account migration](https://github.com/rcarmo/pi-roam-plugins/blob/main/tools/hydra/installation.md#change-a-paired-hosts-execution-account) from a verified bundle. Do not revoke the existing pairing or change account metadata by hand.

## Inspect the link in this session

- `rcarmo__hydra__pane__open({})` opens the Hydra dashboard beside this conversation and returns `{ "opened": true }`.
- `rcarmo__hydra__pane__close({})` requests closure of matching dashboard tabs in this session and returns `{ "requested": true }`. It does not confirm that a viewer closed a tab.

A person can make a **Hydra dashboard** Thing in a folder and open it to see readable machines that live there or below it. This includes machines in descendant sessions that the person can read. The dashboard does not grant machine access. The dashboard follows its home folder when moved. Agents cannot make or open it for the person. The pane shows link status and Iroh history for machines the viewer can read. A person can refresh a card’s current window or open its native machine settings with edit access. Hydra paces repeat requests for the same pane action in the session. If a repeat request is refused, wait before retrying. The pane tools do not return chart data, grant access, navigate to settings, or start or stop a remote process.

## Request owner-approved provisioning

1. Read `rcarmo.hydra:hydra-provision` in Pi Docs. Find the intended unpaired Hydra Machine or use the normal workspace request to make it. The agent needs **Work** on the slot; the owner needs **Pair**.
2. Choose a trusted native root Machine with **Work** or call `rcarmo__hydra__provision__handoffs({})` to list the profiles in this session. Submit `rcarmo__hydra__provision__request({ machine, transport, execution_user })` for a native Machine, or `{ machine, handoff, execution_user }` for a profile. Omit `execution_user` for `pi-hydra` on a fresh install or the retained account. This is separate from the root account that installs the units.
3. The owner verifies the destination, account and any payload retention, then approves once in **Inbox**. Hydra gives the pinned setup to the authorised transport privately and pairs the intended slot. A changed route needs a new review. The response is an operation ID only. No shell command, pairing record, password or installer output reaches the agent.
4. Check `rcarmo__hydra__provision__status({ operation })` in the same session. For `paired`, check the link and verify ordinary Work under the reviewed account. For `failed`, `unknown` or an unavailable operation after a restart, inspect the host and the link before a new request. An in-flight operation is never replayed.

Use the agent path by default, including ordinary SSH, Proxmox guest exec, Portainer or cloud-init through a configured handoff. If no route fits, identify the missing authorisation or profile and consult `rcarmo.hydra:hydra-handoffs`; do not ask the owner to run SSH or relay the command. Do not write a handoff runner without explicit operator authorisation. An authorised operator sets up transport credentials privately. Private commands and records in Machine Settings remain available for owner-driven recovery and offline installs. An Inbox-approved install cannot take over a pending private invitation.

The owner can revoke pairing without removing the machine or changing its workspace permissions, including when a damaged local pin shows the link as unavailable. If Pi says the pairing changed, ask the owner to check the machine again before confirming. Removing the machine also revokes pairing. Both leave the remote service and files in place.
