import type { Text } from "@codemirror/state";

const MAX_EXCERPT = 1200;

/** Read only an explicit primary range, never a document-wide selection. */
export function selectedExcerpt(doc: Text, from: number, to: number) {
	if (from < 0 || from >= to || to > doc.length || (from === 0 && to === doc.length)) return null;
	const end = Math.min(to, from + MAX_EXCERPT);
	const text = doc.sliceString(from, end).replace(/[\uD800-\uDBFF]$/u, "");
	if (!text.trim()) return null;
	return {
		text,
		firstLine: doc.lineAt(from).number,
		lastLine: doc.lineAt(from + text.length - 1).number,
		truncated: end < to,
	};
}

/** Keep likely credential-bearing files and common credential blocks/assignments out of excerpts. */
export function mayShareExcerpt(path: string, text: string): boolean {
	const name = path.split(/[/\\]/).pop() ?? "";
	return (
		!/^\.?(?:env(?:\.|$)|netrc$|npmrc$|pypirc$|credentials(?:\.|$)|secrets?(?:\.|$)|id_(?:rsa|dsa|ecdsa|ed25519)$)|\.(?:key|pem|p12|pfx)$/i.test(
			name,
		) &&
		!/-----BEGIN [^-\n]*PRIVATE KEY-----|\b(?:password|passwd|secret|api[_-]?key|(?:access[_-]?)?token)\b["']?\s*[:=]/i.test(
			text,
		)
	);
}
