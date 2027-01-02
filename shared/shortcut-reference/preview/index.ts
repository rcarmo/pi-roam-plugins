export default {
	group: "collaborate",
	summary: "List active command bindings, remapped chords and read-only navigation inside an editor pane.",
	entry: "Web: [`ShortcutReference`, `useCommandBinding`, `commandDefaultLabels`, `commandShortcutRow`](shortcut-reference.tsx).",
	caption: "Command rows reflect live remappings and list other built-in defaults.",
	html: `<table class="shortcut-demo-table">
		<thead><tr><th scope="col">Action</th><th scope="col">Shortcut</th></tr></thead>
		<tbody>
			<tr><th scope="row">Keyboard shortcuts</th><td><kbd>?</kbd></td></tr>
			<tr><th scope="row">Edit card</th><td><kbd>G E</kbd><div class="shortcut-demo-defaults">Other defaults: <kbd>E</kbd>, <kbd>F2</kbd></div></td></tr>
			<tr><th scope="row">Move card right</th><td><kbd>Alt+Right</kbd></td></tr>
		</tbody>
	</table>`,
};
