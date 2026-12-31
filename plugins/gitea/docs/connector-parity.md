# Gitea connector parity

The Tracker now brings recent private code changes into the owner pane. The phases below track the rest of the [oddship Gitea connector](https://github.com/oddship/pi-roam-plugins/tree/9b14139aee3cf1dee2bec2205ea8aca42a196f1c/plugins/oddship.gitea) workflow under [issue #293](https://github.com/rcarmo/pi-roam-plugins/issues/293).

| Original capability | Owner pane work | Follow-up |
| --- | --- | --- |
| `summary`: repository identity, privacy, default branch, archived status and open issue count | **Browse older items** shows the tracked repository's visibility, archived status, default branch, open issue count, stars and description with each page. | Phase 2 remainder: the scoped agent read surface. |
| `issues` and `pull-requests`: paginated lists and a single item | Repository-grouped recent rows plus explicit owner browsing of older items in bounded pages (25 per page, up to page 100, filtered by kind and state), with details and pull request diffs for items just browsed. Refresh never polls older pages. | Phase 2 remainder: the same reads for an agent under a scoped grant. |
| `comments`, `reviews` and `pull-files` | On-demand conversation comments, review state and code comment counts, and changed filenames, status and line counts. Add pull request base, head and merge base when supplied. Excerpts are bounded. | Phase 2: paginated inspection where the Gitea route supports it. Keep a response cap for unpaged comments. |
| `comment`: request a conversation comment | A session agent can propose a comment. A Pi owner with Read and Send access in that session reviews the literal text and approves one post. | Standing comment permissions remain out of scope. |
| Session access to selected operations | No private agent reads. The existing public URL-only sharing check is unchanged. | Phase 2: owner opt-in for read operations for chosen repositories in a particular session. |
| `push` through the optional Connector access plugin | No push route. Recorded branch pushes are read-only activity. | Phase 4: a separately reviewed Git push workflow. |

Tracker additions beyond the original connector include the refresh schedule, 30-day charts, default-branch commits, published releases, on-demand text diffs, and the existing reviewed create, fork and metadata edit actions.

## Phase 2: browse and scope private reads

Owner UI browsing for past issues and pull requests is implemented (issue #369, first half): explicit bounded pages from a tracked repository, repository metadata with the page, and inspection of items just browsed, without polling older pages, caching them or widening **Send to Agent**. The scoped private agent grant remains open in [issue #369](https://github.com/rcarmo/pi-roam-plugins/issues/369). Pi Roam provides live access checks and sharing APIs. It does not expose a comprehensive disclosure check that determines who can read a private tool result through the session transcript and bridge replies.

A future read-only agent service needs an explicit owner grant that identifies the Gitea connection, tracked repositories, allowed reads and exact session. Default to no grant. Recheck session admission, owner consent, connection binding and repository selection before reading and before returning a result. Use bounded pages, a short expiry and owner revocation. A grant must neither travel with a pane nor survive a connection change. Describe which session participants can prompt the agent and read its transcript; refuse access in shared or public contexts until the owner can review a separate private sharing rule.

The original connector also supports shared service accounts, saved personal accounts, policy narrowing and an owner activity log. Keep account binding and least privilege; do not make a secondary account or inherited workspace grant a substitute for session consent. Record grant changes and requests without their inputs or returned content. Widening a policy requires another owner review. Keep the public **Send to Agent** action separate from any private read grant.

## Phase 3: review each comment

The owner pane previews the exact comment, requesting session agent, connection account, repository and item. Each proposal is a separate, single-use request that expires after ten minutes. Approval rechecks the connection, target, item and session access; Gitea's POST enforces the token’s issue write permission. The tracker does not retry an uncertain POST. Private read grants and standing comment permissions cannot authorise posting.

## Phase 4: review each Git push separately

Design the workflow before adding an execution route. A proposal must name the session, trusted checkout and machine, destination repository, full branch, reviewed source commit, expected remote tip and outgoing commit range. Refuse changed tips, credentials in arguments, arbitrary refspecs, tags, deletion, force pushes and unattended pushes. Inspecting a diff or approving a comment does not authorise a push. The original connector’s optional direct push branch is outside this owner-reviewed workflow.
