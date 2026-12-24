// Pure VT byte-stream ring buffer, OSC 0/2/7/133/7501 & BEL metadata scanner,
// tmux key-name encoder, shell-path quoter, and offline-safe text/HTML/VT exporter
// for `rcarmo.webterm`.

export const WEBTERM_RING_MAX_BYTES = 512 * 1024;
export const WEBTERM_EXPORT_MAX_BYTES = 4 * 1024 * 1024;
export const WEBTERM_UPLOAD_MAX_FILES = 8;
export const WEBTERM_UPLOAD_MAX_BYTES = 16 * 1024 * 1024;

export const EXPORT_HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

export interface VtMetadataState {
	title: string;
	reportedCwd: string;
	programStatus: string;
	progressPercent: number | null;
	bellCount: number;
	promptCount: number;
	promptLineOffsets: number[];
}

export class RetainedByteRing {
	#chunks: Uint8Array[] = [];
	#byteLength = 0;
	#startOffset = 0;
	#endOffset = 0;
	readonly #maxBytes: number;

	constructor(maxBytes = WEBTERM_RING_MAX_BYTES) {
		this.#maxBytes = maxBytes;
	}

	get startOffset(): number {
		return this.#startOffset;
	}

	get endOffset(): number {
		return this.#endOffset;
	}

	get byteLength(): number {
		return this.#byteLength;
	}

	append(bytes: Uint8Array): void {
		if (bytes.byteLength === 0) return;
		const copy = bytes.slice();
		this.#chunks.push(copy);
		this.#byteLength += copy.byteLength;
		this.#endOffset += copy.byteLength;

		while (this.#byteLength > this.#maxBytes && this.#chunks.length > 0) {
			const head = this.#chunks[0]!;
			const excess = this.#byteLength - this.#maxBytes;
			if (head.byteLength <= excess) {
				this.#chunks.shift();
				this.#byteLength -= head.byteLength;
				this.#startOffset += head.byteLength;
			} else {
				this.#chunks[0] = head.subarray(excess);
				this.#byteLength -= excess;
				this.#startOffset += excess;
			}
		}
	}

	snapshotFrom(fromOffset = 0): { readonly offset: number; readonly bytes: Uint8Array } {
		const effectiveFrom = Math.max(this.#startOffset, Math.min(this.#endOffset, fromOffset));
		const skip = effectiveFrom - this.#startOffset;
		const total = this.#endOffset - effectiveFrom;
		if (total <= 0) {
			return { offset: effectiveFrom, bytes: new Uint8Array(0) };
		}
		const out = new Uint8Array(total);
		let skipped = 0;
		let ptr = 0;
		for (const chunk of this.#chunks) {
			if (skipped + chunk.byteLength <= skip) {
				skipped += chunk.byteLength;
				continue;
			}
			const localStart = Math.max(0, skip - skipped);
			skipped += chunk.byteLength;
			const slice = chunk.subarray(localStart);
			out.set(slice, ptr);
			ptr += slice.byteLength;
		}
		return { offset: effectiveFrom, bytes: out };
	}
}

/**
 * Streaming scanner for `BEL` (excluding OSC terminators), `OSC 0/2` window titles,
 * `OSC 7` working-directory URLs, `OSC 133` shell prompt marks, and `OSC 7501` / `OSC 9;4`
 * program status & progress reports.
 */
export class VtMetadataScanner {
	readonly state: VtMetadataState = {
		title: "",
		reportedCwd: "",
		programStatus: "",
		progressPercent: null,
		bellCount: 0,
		promptCount: 0,
		promptLineOffsets: [],
	};

	#mode: "ground" | "esc" | "osc" | "osc_esc" | "apc" | "apc_esc" = "ground";
	#oscBuf: number[] = [];
	#lineIndex = 0;
	readonly #decoder = new TextDecoder("utf-8", { fatal: false });

	feed(bytes: Uint8Array): boolean {
		let changed = false;
		for (let i = 0; i < bytes.length; i += 1) {
			const b = bytes[i]!;
			switch (this.#mode) {
				case "ground": {
					if (b === 0x1b) {
						this.#mode = "esc";
					} else if (b === 0x07) {
						// Standalone BEL outside OSC increments bellCount!
						this.state.bellCount += 1;
						changed = true;
					} else if (b === 0x0a) {
						this.#lineIndex += 1;
					}
					break;
				}
				case "esc": {
					if (b === 0x5d) {
						// ESC ] -> OSC
						this.#mode = "osc";
						this.#oscBuf = [];
					} else if (b === 0x5f || b === 0x50) {
						// ESC _ (APC / Kitty graphics) or ESC P (DCS)
						this.#mode = "apc";
					} else {
						this.#mode = "ground";
					}
					break;
				}
				case "osc": {
					if (b === 0x07) {
						// BEL terminates OSC without incrementing bellCount!
						if (this.#handleOscPayload()) changed = true;
						this.#mode = "ground";
					} else if (b === 0x1b) {
						this.#mode = "osc_esc";
					} else if (this.#oscBuf.length < 4096) {
						this.#oscBuf.push(b);
					}
					break;
				}
				case "osc_esc": {
					if (b === 0x5c) {
						// ESC \ (ST) terminates OSC
						if (this.#handleOscPayload()) changed = true;
					}
					this.#mode = "ground";
					break;
				}
				case "apc": {
					if (b === 0x1b) {
						this.#mode = "apc_esc";
					} else if (b === 0x07) {
						this.#mode = "ground";
					}
					break;
				}
				case "apc_esc": {
					this.#mode = b === 0x5c ? "ground" : "apc";
					break;
				}
			}
		}
		return changed;
	}

	#handleOscPayload(): boolean {
		const text = this.#decoder.decode(Uint8Array.from(this.#oscBuf));
		this.#oscBuf = [];
		const semi = text.indexOf(";");
		if (semi <= 0) return false;
		const code = text.slice(0, semi).trim();
		const rest = text.slice(semi + 1);

		if (code === "0" || code === "2") {
			const cleanTitle = stripControlChars(rest).slice(0, 160);
			if (cleanTitle !== this.state.title) {
				this.state.title = cleanTitle;
				return true;
			}
			return false;
		}

		if (code === "7") {
			const parsedCwd = parseOsc7Path(rest);
			if (parsedCwd && parsedCwd !== this.state.reportedCwd) {
				this.state.reportedCwd = parsedCwd;
				return true;
			}
			return false;
		}

		if (code === "133") {
			const kind = rest.split(";")[0]?.trim();
			if (kind === "A") {
				this.state.promptCount += 1;
				this.state.promptLineOffsets.push(this.#lineIndex);
				if (this.state.promptLineOffsets.length > 500) {
					this.state.promptLineOffsets.shift();
				}
				return true;
			}
			return false;
		}

		if (code === "7501") {
			const parts = rest.split(";");
			const statusText = stripControlChars(parts[0] ?? "").slice(0, 80);
			const rawPct = parts[1] !== undefined ? Number(parts[1]) : Number.NaN;
			const pct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, Math.round(rawPct))) : null;
			if (statusText !== this.state.programStatus || pct !== this.state.progressPercent) {
				this.state.programStatus = statusText;
				this.state.progressPercent = pct;
				return true;
			}
			return false;
		}

		if (code === "9") {
			// ConEmu / Ghostty OSC 9;4;<state>;<progress>
			const parts = rest.split(";");
			if (parts[0] === "4") {
				const st = parts[1];
				if (st === "0") {
					this.state.programStatus = "";
					this.state.progressPercent = null;
					return true;
				}
				const rawPct = parts[2] !== undefined ? Number(parts[2]) : Number.NaN;
				const pct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, Math.round(rawPct))) : null;
				this.state.programStatus = st === "2" ? "error" : "running";
				this.state.progressPercent = pct;
				return true;
			}
		}

		return false;
	}
}

function stripControlChars(input: string): string {
	let out = "";
	for (const ch of input) {
		const code = ch.charCodeAt(0);
		if (code >= 32 && code !== 127) out += ch;
	}
	return out.trim();
}

function parseOsc7Path(raw: string): string | null {
	const trimmed = raw.trim();
	if (trimmed.startsWith("file://")) {
		try {
			const u = new URL(trimmed);
			return decodeURIComponent(u.pathname) || null;
		} catch {
			return null;
		}
	}
	return trimmed.startsWith("/") ? stripControlChars(trimmed) : null;
}

/**
 * Strips ANSI CSI, OSC, DCS, and APC (Kitty graphics) sequences to plain UTF-8 text.
 */
export function stripVtToPlainText(bytes: Uint8Array): string {
	const raw = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
	const out: string[] = [];
	let i = 0;
	const n = raw.length;
	while (i < n) {
		const code = raw.charCodeAt(i);
		if (code === 0x1b) {
			const next = raw[i + 1];
			if (next === "[") {
				// CSI ... final byte 0x40..0x7e
				i += 2;
				while (i < n) {
					const c = raw.charCodeAt(i);
					i += 1;
					if (c >= 0x40 && c <= 0x7e) break;
				}
				continue;
			}
			if (next === "]" || next === "_" || next === "P" || next === "^") {
				// OSC / APC / DCS / PM -> terminated by BEL or ESC \
				i += 2;
				while (i < n) {
					const c = raw.charCodeAt(i);
					if (c === 0x07) {
						i += 1;
						break;
					}
					if (c === 0x1b && raw[i + 1] === "\\") {
						i += 2;
						break;
					}
					i += 1;
				}
				continue;
			}
			i += 2;
			continue;
		}
		if (code === 0x0d) {
			if (raw.charCodeAt(i + 1) === 0x0a) {
				i += 1;
				continue;
			}
			out.push("\n");
			i += 1;
			continue;
		}
		if (code === 0x0a || code === 0x09 || (code >= 0x20 && code !== 0x7f)) {
			out.push(raw[i]!);
		}
		i += 1;
	}
	return out.join("");
}

function escapeHtmlText(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

const ANSI_16_HEX: Readonly<Record<number, string>> = {
	30: "#1d2330",
	31: "#e26b63",
	32: "#469b6e",
	33: "#dc9d26",
	34: "#3683aa",
	35: "#8471be",
	36: "#45a3ae",
	37: "#d4d7df",
	90: "#6e7686",
	91: "#f08f88",
	92: "#6ab98e",
	93: "#f1be58",
	94: "#4d9abf",
	95: "#a798d6",
	96: "#83ccd2",
	97: "#f7f7f5",
};

/**
 * Formats retained VT bytes as plain text, self-contained offline HTML (with strict `EXPORT_HTML_CSP`
 * and zero scripts/external assets), or raw VT bytes.
 */
export function formatTerminalExport(
	bytes: Uint8Array,
	format: "text" | "html" | "vt",
	title = "Webterm capture",
): { readonly mime: string; readonly ext: string; readonly content: string } {
	const capped =
		bytes.byteLength > WEBTERM_EXPORT_MAX_BYTES ? bytes.subarray(bytes.byteLength - WEBTERM_EXPORT_MAX_BYTES) : bytes;

	if (format === "vt") {
		return {
			mime: "application/octet-stream",
			ext: "vt",
			content: new TextDecoder("utf-8", { fatal: false }).decode(capped),
		};
	}

	if (format === "text") {
		return {
			mime: "text/plain; charset=utf-8",
			ext: "txt",
			content: stripVtToPlainText(capped),
		};
	}

	// Render safe offline HTML with ANSI SGR colour/bold/italic/underline spans.
	const raw = new TextDecoder("utf-8", { fatal: false }).decode(capped);
	let fg = "";
	let bold = false;
	let italic = false;
	let underline = false;
	let spanOpen = false;
	const htmlParts: string[] = [];

	const closeSpan = () => {
		if (spanOpen) {
			htmlParts.push("</span>");
			spanOpen = false;
		}
	};

	const openSpanIfStyled = () => {
		const rules: string[] = [];
		if (fg) rules.push(`color:${fg}`);
		if (bold) rules.push("font-weight:700");
		if (italic) rules.push("font-style:italic");
		if (underline) rules.push("text-decoration:underline");
		if (rules.length > 0) {
			htmlParts.push(`<span style="${rules.join(";")}">`);
			spanOpen = true;
		}
	};

	let i = 0;
	const n = raw.length;
	while (i < n) {
		const code = raw.charCodeAt(i);
		if (code === 0x1b) {
			const next = raw[i + 1];
			if (next === "[") {
				let end = i + 2;
				while (end < n) {
					const c = raw.charCodeAt(end);
					if (c >= 0x40 && c <= 0x7e) break;
					end += 1;
				}
				const finalChar = raw[end];
				const params = raw.slice(i + 2, end);
				if (finalChar === "m") {
					closeSpan();
					const nums = params === "" ? [0] : params.split(";").map((s) => Number.parseInt(s || "0", 10));
					for (let k = 0; k < nums.length; k += 1) {
						const p = nums[k] ?? 0;
						if (p === 0) {
							fg = "";
							bold = false;
							italic = false;
							underline = false;
						} else if (p === 1) bold = true;
						else if (p === 3) italic = true;
						else if (p === 4) underline = true;
						else if (p === 22) bold = false;
						else if (p === 23) italic = false;
						else if (p === 24) underline = false;
						else if (p === 39) fg = "";
						else if (ANSI_16_HEX[p]) fg = ANSI_16_HEX[p]!;
						else if (p === 38 && nums[k + 1] === 2 && k + 4 < nums.length) {
							const r = Math.max(0, Math.min(255, nums[k + 2] ?? 0));
							const g = Math.max(0, Math.min(255, nums[k + 3] ?? 0));
							const b = Math.max(0, Math.min(255, nums[k + 4] ?? 0));
							fg = `rgb(${r},${g},${b})`;
							k += 4;
						}
					}
					openSpanIfStyled();
				}
				i = end + 1;
				continue;
			}
			if (next === "]" || next === "_" || next === "P" || next === "^") {
				i += 2;
				while (i < n) {
					const c = raw.charCodeAt(i);
					if (c === 0x07) {
						i += 1;
						break;
					}
					if (c === 0x1b && raw[i + 1] === "\\") {
						i += 2;
						break;
					}
					i += 1;
				}
				continue;
			}
			i += 2;
			continue;
		}
		if (code === 0x0d) {
			if (raw.charCodeAt(i + 1) === 0x0a) {
				i += 1;
				continue;
			}
			htmlParts.push("\n");
			i += 1;
			continue;
		}
		if (code === 0x0a || code === 0x09 || (code >= 0x20 && code !== 0x7f)) {
			htmlParts.push(escapeHtmlText(raw[i]!));
		}
		i += 1;
	}
	closeSpan();

	const safeTitle = escapeHtmlText(stripControlChars(title) || "Webterm capture");
	const html = [
		"<!doctype html>",
		'<html lang="en">',
		"<head>",
		'<meta charset="utf-8">',
		`<meta http-equiv="Content-Security-Policy" content="${EXPORT_HTML_CSP}">`,
		`<title>${safeTitle}</title>`,
		"<style>",
		":root{color-scheme:light dark;--bg:#f7f7f5;--fg:#1d2330}@media(prefers-color-scheme:dark){:root{--bg:#16181f;--fg:#e6edf3}}",
		"body{margin:0;padding:20px;background:var(--bg);color:var(--fg);font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}",
		"pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}",
		"</style>",
		"</head>",
		`<body><pre>${htmlParts.join("")}</pre></body>`,
		"</html>",
		"",
	].join("\n");

	return {
		mime: "text/html; charset=utf-8",
		ext: "html",
		content: html,
	};
}

const TMUX_KEYS: Readonly<Record<string, string>> = {
	Enter: "\r",
	Escape: "\x1b",
	Esc: "\x1b",
	Tab: "\t",
	BTab: "\x1b[Z",
	BSpace: "\x7f",
	Space: " ",
	Up: "\x1b[A",
	Down: "\x1b[B",
	Right: "\x1b[C",
	Left: "\x1b[D",
	Home: "\x1b[H",
	End: "\x1b[F",
	PageUp: "\x1b[5~",
	PageDown: "\x1b[6~",
	"C-c": "\x03",
	"C-d": "\x04",
	"C-z": "\x1a",
	"C-l": "\x0c",
	"C-u": "\x15",
	"C-w": "\x17",
	"C-a": "\x01",
	"C-e": "\x05",
};

export function encodeWebtermKeys(keys: readonly string[]): Uint8Array {
	const parts: string[] = [];
	for (const k of keys) {
		const mapped = TMUX_KEYS[k];
		if (mapped !== undefined) {
			parts.push(mapped);
		} else if (/^C-[a-z]$/i.test(k)) {
			const ch = k[2]!.toUpperCase().charCodeAt(0) - 64;
			parts.push(String.fromCharCode(ch));
		} else if (/^M-.$/s.test(k)) {
			parts.push(`\x1b${k.slice(2)}`);
		} else {
			parts.push(k);
		}
	}
	return new TextEncoder().encode(parts.join(""));
}

export function sanitizeWebtermUploadName(rawName: string, fallbackExt = "png"): string {
	let buf = "";
	for (const ch of rawName) {
		const code = ch.charCodeAt(0);
		if (ch === "/" || ch === "\\" || ch === ":" || code === 0) {
			if (!buf.endsWith("_")) buf += "_";
		} else if (code >= 32 && code !== 127) {
			buf += ch;
		}
	}
	const cleaned = buf.trim();
	if (!cleaned || cleaned === "." || cleaned === "..") {
		return `clipboard.${fallbackExt.replace(/^\./, "") || "bin"}`;
	}
	return cleaned.slice(0, 120);
}

export function quoteWebtermUploadPaths(paths: readonly string[], platform: "posix" | "windows"): string {
	return paths
		.map((p) => {
			if (platform === "windows") {
				return /^[A-Za-z0-9_./\\:-]+$/.test(p) ? p : `"${p.replace(/"/g, '""')}"`;
			}
			return /^[A-Za-z0-9_./:@+-]+$/.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`;
		})
		.join(" ");
}

export function buildWebtermSpawnEnv(scheme: "light" | "dark", ghosttyResourcesDir: string): Record<string, string> {
	return {
		TERM: "xterm-256color",
		COLORTERM: "truecolor",
		TERM_PROGRAM: "ghostty",
		PI_IMAGE_PROTOCOL: "kitty",
		GHOSTTY_RESOURCES_DIR: ghosttyResourcesDir,
		COLORFGBG: scheme === "dark" ? "15;0" : "0;15",
	};
}
