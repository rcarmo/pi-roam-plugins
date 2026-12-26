export default {
	group: "collaborate",
	summary: "Review a bounded pane snapshot and optional note before sending to the agent or posting to main chat.",
	entry: "Web: [`SendToAgent` and `usePaneSend`](send-to-agent.tsx). Catalogue: [`sendLabels`](messages.ts). Tests: [`sendStandIn`](test/stand-in.ts).",
	caption: "Review one reference. This example has no conversation and cannot send.",
	html: `
		<div class="demo-line"><b>Harbour</b><button aria-expanded="false" aria-controls="review-sample">Send to Agent</button></div>
		<div id="review-sample" hidden><b>Proxmox</b><p>Proxmox cluster: demo<br>Node: Harbour</p><label>Optional note<textarea rows="2" maxlength="4000"></textarea></label>
		<div class="demo-row"><button>Cancel</button><button disabled>Send</button></div></div>`,
};
