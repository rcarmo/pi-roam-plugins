export default {
	group: "collaborate",
	summary:
		"Show where a person or agent is pointing. The pointer follows a curved path and slows down as it reaches the target.",
	entry: "Web: [`PresenceCursor`](presence-cursor.tsx). Motion & walk helpers: [`motion.ts`](motion.ts).",
	caption: "Move the agent pointer along the shared cursor path. Reduced motion skips the animation.",
	html: `
		<div class="pointer-plane" aria-hidden="true"><span>Browser</span><span>Gateway</span><b>Agent</b></div><button>Point to Gateway</button>`,
};
