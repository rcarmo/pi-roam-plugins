export default {
	group: "integrate",
	summary: "Prototype panes and Thing views with Elanor OKLCH tokens and reusable Elyx controls.",
	entry: "Elyx project: [`elyx.json`](elyx.json), [`tokens/colors.elyx`](tokens/colors.elyx), [`components/controls.elyx`](components/controls.elyx), [`blueprints/pane-ux-overview.elyx`](blueprints/pane-ux-overview.elyx).",
	caption: "Dashboard utility actions follow Send → Refresh → Settings, keeping Refresh mounted during updates.",
	html: `<div style="display:grid;gap:8px;padding:10px;border:1px solid var(--border);border-radius:8px;background:var(--card);font-size:0.8125rem">
		<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
			<span style="padding:3px 8px;border:1px solid var(--border);border-radius:6px;background:var(--surface)">homelab-docker · This Pi ▾</span>
			<span style="display:inline-flex;align-items:center;gap:4px">
				<span style="padding:3px 7px;border-radius:6px;background:var(--surface)">Send</span>
				<span style="padding:3px 7px;border-radius:6px;border:1px solid var(--border-strong);background:var(--surface)">↻</span>
				<span style="padding:3px 7px;border-radius:6px;background:var(--surface)">⚙</span>
			</span>
		</div>
		<div style="color:var(--muted);font-size:0.75rem">Checked 2m ago · 390px and 640px blueprints in light and dark</div>
	</div>`,
};
