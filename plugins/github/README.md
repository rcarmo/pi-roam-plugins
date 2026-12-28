# GitHub Tracker

Choose **+ → GitHub Tracker** in a session to see open issues and pull requests updated in the last 24 hours. Repositories appear in order of latest activity. Each shows up to five changes. Use the button below the list to see the rest. Follow a repository name or an item title to open it on GitHub.

[![Open issues and pull requests with daily stars and activity grouped by repository.](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/github-pane.png)](https://rcarmo.github.io/pi-roam-plugins/assets/screenshots/github-pane.png)

## Choose repositories

Sign in to GitHub.com with `gh auth login` on the Pi, as the account that runs Pi Roam. Run `gh auth status` there to check access. Only Pi owners can use the tracker. They share the GitHub CLI account, selection, schedule and cached data.

Open **Your preferences → GitHub Tracker**. Search **Available repositories** by owner or name. The list includes repositories you own, collaborate on or can access through an organisation. You can track up to 30.

Double-click a repository to move it to **Tracked repositories**. To move several, select them or choose **Select visible**, then use the arrow. Moving a repository back stops tracking it and deletes its cached data.

## Use the tracker with an agent

An agent can use `rcarmo__github__pane__open` and `rcarmo__github__pane__close` to show or close GitHub Tracker tabs for current viewers of its session. The tools do not read tracker data. The pane still requires Pi ownership, even in a shared session.

Hover over an issue or pull request, or move keyboard focus to its row, to find the **Send to Agent** bubble at the right. On touch screens it stays visible. Open it to review the URL and add an optional note. The URL and note go to the pane’s conversation after you confirm. You need permission to send to that conversation.

The bubble is available on visible items from repositories verified public by a successful check on this Pi less than an hour ago. If the check or item expires, the item leaves the visible list, or its repository refresh fails, the action and any open preview disappear. After a server restart, sharing needs a new successful check. Visibility can change between checks. Use **Refresh now** to check it again.

## Set the schedule

The server checks once per hour even with the pane closed. **From** includes the start hour and **Until** excludes the end hour, in the time zone shown in preferences. For example, 22:00 to 06:00 runs overnight. Equal hours run all day, the default. Turn off **Refresh hourly** to pause. **Refresh now** checks all tracked repositories, even outside the schedule. Allow five seconds between manual checks, including failed or cancelled checks.

Opening the pane reads the cache without contacting GitHub. The server checks up to five repositories in one request. If you add repositories after the hourly check, the next scheduled check in that hour reads only the additions.

## Read the charts

The pane hides repositories without a push, an issue or pull request update, a new star or an observed fall in stars in the last 24 hours. A closed issue can make a repository active, but only open work appears in the table. **New** means the item was created in that window. The age beside each title shows how long ago it changed.

Each repository shows its 30-day charts above its issue and pull request list. The charts use UTC days and include today. Hover or tap a chart to see the date, value and scale. With the chart focused, use the arrow keys to move a day at a time, Home and End to jump to either end, and Escape to dismiss the tooltip. Stars show the latest total for each day. Before the first observation, the tracker estimates totals from the dates when current stargazers added their stars. GitHub omits people who later removed their stars. The other charts count issues and pull requests opened each day, including those since closed.

## Local cache

The server keeps up to 30 UTC days of issue and pull request titles, numbers, states, timestamps and daily counts in `github/tracker.json` under Pi’s data directory. It does not store a GitHub token. The first check each UTC day reconciles the full window. Later checks stop paging when they reach the previous successful check. The cache survives restarts and expires even while hourly checks are paused. If the file contains invalid data, the tracker renames it to `tracker.json.corrupt-*` and starts with an empty selection and cache.

The repository picker reuses the list of accessible repositories in memory for one hour. Choose **Reload repositories** to fetch it sooner. Owners share a single request while it runs. For 30 seconds after a manual reload, the button returns the same list.

Each refresh reads up to 1,000 records per series per repository. The pane flags incomplete histories and leaves gaps for missing days. If a refresh fails, the pane marks cached results as stale. When GitHub reports a rate limit, the tracker waits until the specified time before making more requests, or one minute if GitHub gives no time.

## Installation

```sh
pi-roam plugin install git:github.com/rcarmo/pi-roam-plugins --yes
pi-roam plugin on rcarmo.github
```
