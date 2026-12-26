# Send to Agent

Let a person review a snapshot from a session pane and add a note before sending it. The same preview can post to the main conversation’s chat without starting a turn. Chat is visible to the agent in the next digest.

## Choose the destination

Use the `session` and `conversation` from the side part. A dashboard can inspect a different conversation. That does not change the recipient. A file path, selected record or active browser tab cannot identify the destination. Omit the control when the host does not supply one. For a session-local Thing, verify its placement and resolve the main conversation first, as in [Sample counter](../../plugins/sample/web.tsx).

The web component holds `AgentConversation` without reading the transcript. It needs the current person’s `send` permission. It never uses an agent’s credentials. Your plugin must separately check access to the source and decide what the person may share. When losing access, remove the control or set `disabled`. Changing the target, disabling the control or losing send access discards the preview. Key the component by item ID if switching items should also discard it.

## Add the control

1. Check the manifest’s host dependencies, including `pi.sessions`. Spread `sendLabels` from [`messages.ts`](messages.ts) into the plugin’s English catalogue. Keep this import separate from React: server and worker tests can load the same catalogue.
2. Import `SendToAgent` from [`send-to-agent.tsx`](send-to-agent.tsx) in the web view. Pass the plugin’s `t` from `useMessages(messages)`. Use `compact` for an icon button in a narrow toolbar.
3. Build the snapshot from a short list of permitted fields. Prefer a reference, visible totals or a selection. Do not serialise a whole record or scrape the document. For a browser selection, pass a synchronous function: focusing the button can clear the range before the click. Return `null` for an invalid selection. Do not fetch or mutate in this function; the pointer gesture may be cancelled.

```tsx
<SendToAgent
    target={{ session, conversation }}
    source={t("paneTitle")}
    context={() => selected ? t("shareCount", selected.count) : null}
    t={t}
/>
```

The preview freezes at most 4,000 UTF-16 code units and marks a truncated excerpt. The optional note has its own 4,000-unit limit. **Send** or Cmd/Ctrl+Enter submits a follow-up to the agent. **Post to chat** appears only in the main conversation. Both send plain text. The message labels the source and context as data, quotes them as JSON and appends the note separately. This encoding does not remove secrets or make instructions inside the snapshot trustworthy.

For repeated buttons, call `const send = usePaneSend(target)` once in the parent and render `send({ source, t, context, compact: true, triggerLabel })` inside each keyed card. The buttons share one conversation permission check. Give each a translated `triggerLabel` that identifies the item. See [Resource dashboard](../resource-dashboard/README.md).

For structured submissions, retain the plugin’s own permission checks, revision checks and retry protocol. [Plan](../../plugins/plan/) and [System Map](../../plugins/systemmap/) need more than a text snapshot.

## Test the boundary

Use [`sendStandIn(session, onSend, canSend)`](test/stand-in.ts) in the `serve` array of `pageStandIns`. Put that session in the test tree. Use a real pointer click for DOM selections. Verify the exact submitted text, recipient and omitted fields, not just the presence of the icon. See the [control tests](../../plugins/usage/test/send-control.test.tsx) and [Viewer browser test](../../plugins/viewer/test/finder-browser.test.ts).

Test refusal, a changed target, the same request ID on retry and a late reply after reopening. Change the theme with the note focused. Test both narrow and wide layouts. Use fictional data and a stand-in for every submission.
