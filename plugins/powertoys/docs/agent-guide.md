# Diagnose slow turns and host load

When a turn feels slow, compare its timing with nearby turns. Check Pi host metrics separately to see whether resource pressure coincides with the delay.

## Locate the turn

Inspect `api("rcarmo__powertoys")` in Code Mode. Use `rcarmo__powertoys__timing__read({ limit: 5 })` for recent main conversation turns. For a subagent, take a `key` from `conversations` and pass it as `conversation` in another read. Stay within this session.

Compare `durationMs`, `status`, `modelCalls`, `toolCalls` and `subagentRuns`. A missing duration is unknown. Omit prompts from shared reports. `rcarmo__powertoys__timing__open({ conversation })` shows the waterfall for closer inspection. **Send to Agent** targets the pane’s conversation even if the chart shows a different one. `rcarmo__powertoys__timing__close({})` requests closure.

## Check the Pi host

Call `rcarmo__powertoys__system_metrics({})` for a live sample. Compare CPU, memory pressure, I/O, primary network interface traffic (Linux) and event loop delay over the affected period when possible. A later sample cannot establish what caused a past delay. The host can differ from the project’s machine.

The System sidebar is for owners. Personal preview options, model filters, horizontal terminal tabs and the composer location icon have no agent controls. Only a person can turn on **Show the machine icon in the compose box** in **Your preferences → PowerToys**. It is off by default and changes only the icon in the location button for a machine the person can read.

The seeded **Settings → PowerToys** Global item is for people and shows the same preference controls as **Your preferences → PowerToys**. It has no agent tool; agents must not create, delete or edit its settings.

## Choose a model for a subagent

`pi__providers__model_provider__models` lists the offered choices for the current tool turn, including inside children started with `pi__subagents__tools__spawn` or reached through `pi__subagents__tools__send`. A model must match every verified initiator’s enabled, nonempty selection. Disabled and empty selections leave the offers unchanged.

`pi__subagents__tools__spawn`, `pi__subagents__tools__update` and a child's `pi__sessions__session__configure` check explicit and inherited choices. An update without a `model` leaves it alone. A top-level send to an existing subagent checks its current pair before queuing the send, including when restoring an archived subagent.

Initiators are recorded with the delegated work. Overlapping sends intersect their selections, and a later send to an idle child starts a new scope. An authenticated message sent directly to the child also contributes to the turn it joins. Automatic answer reports and explicit replies to main carry their verified scope across worker restarts and main-conversation changes. Older deliveries and reports missing this evidence may still be refused. Ask the person to start a new delegation to an idle child; do not retry with a guessed person or bypass a refusal.

Only people edit the selection in PowerToys preferences. The filter leaves model permissions, direct configuration RPC, native sibling-send admission and dispatch of later requests unchanged.

## Active agents in the sidebar

Only the person can turn on **Show active agents in the sidebar footer** in **Your preferences → PowerToys**. The footer links to working chats the person can read through Pi’s session list. The person can select the machine icon beside a chat to see its reported working location, if readable. The compact meter beside the name shows the last confirmed context for the current model. The worker publishes only the token count, capacity, model identity, timestamp and commit revision. A model change, reset or compaction clears the measurement. The browser does not read transcripts or start session workers for these details. The indicator has no agent tool.

## Question reminder

Only the person can turn on **Remind me of questions waiting in this chat** in **Your preferences → PowerToys**. It is off by default. The note under the composer is for people: PowerToys reads the signed-in person's own Pi request Inbox, keeps Question requests that name the composer's exact session and conversation, and links to the committed transcript entry through the host. An agent cannot read, answer or change it, and the reminder has no agent tool. Agents ask people with Pi's Question tool and the person answers in the conversation. The note shows no draft and no answer text. If more than five pages of 100 rows are needed, the note gives a lower bound. It shows nothing after a disconnect, a new Inbox revision until re-read, or loss of transcript Read.

## Handoff requests

Only the person can enable **Show a handoff request in the compose box** in **Your preferences → PowerToys**. The **Draft handoff request** icon sits beside **Send** or **Stop** in the writable main composer in Coding. It may appear in **More** on a phone. It appends ordinary text to the draft. It does not send the draft, schedule a handoff, or change compaction. Wait for an explicit request from the person, then use the native handoff tool if available. PowerToys adds no agent tool for this action.

## Composer dictation

Only a person can turn on **Enable voice dictation** in **Your preferences → PowerToys** and press **Dictate** in their composer. It is off by default. There is no agent tool or Pi-hosted recognition service. The browser may send audio to its speech service; only final text enters the draft, and the person still has to send it. When the person stops listening, the browser can still return final words. Pressing again while **Finishing dictation** is shown, editing or sending the draft, or hiding the composer discards pending words. The recognition adapter is internal to the web facet.

Only a person can turn on **Use the iPad Scribble workaround** in **Your preferences → PowerToys**. It is off by default and separate from voice dictation. It leaves native handwriting edits in the focused plain-text composer draft. It does not collect draft text or send messages.
