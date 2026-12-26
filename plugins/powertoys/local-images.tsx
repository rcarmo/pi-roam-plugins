// Use Pi's conversation path resolver and the reader's own Files permissions. Never
// guess a machine from a path, search for a similar file, or expose a download URL.
import { BACKGROUND_CONTEXT, type JsonValue, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { type ConversationKey, inputMentions } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, type ChatData, ChatEntry } from "@earendil-works/pi-roam/v1/sessions";
import { type EntryRecord, useHeld, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { MentionTypes, type PathReaderProps, type PathReading } from "@earendil-works/pi-roam/v1/web/mentions";
import { useEffect, useState } from "react";
import type { PreviewImageMetadata } from "./contract.ts";
import styles from "./link-previews.module.css";
import { rasterInfo, rasterMetadata } from "./preview-raster.ts";
import { PreviewTooltip } from "./preview-tooltip.tsx";

const MAX = 5 * 1024 * 1024;
const EMPTY = [] as const;
function label(button: HTMLButtonElement) {
	return button.querySelector('[data-file-chip="name"]')?.textContent?.trim() ?? "";
}
export function localPaths(row: Element) {
	const answer = row.hasAttribute("data-transcript-answer");
	if (row.hasAttribute("data-pending") || (answer && !row.querySelector("[data-transcript-answer-foot]"))) return [];
	const files = new Map<string, HTMLButtonElement>();
	const selector = answer
		? '[data-transcript-markdown] button[data-mention-open="pi.files.file"]:not([data-mention-look])'
		: 'p button[data-mention-open="pi.files.file"]';
	for (const button of row.querySelectorAll<HTMLButtonElement>(selector)) {
		const path = label(button);
		if (
			!button.closest(
				"blockquote,pre,[data-transcript-quoted],[data-transcript-drawn],[data-transcript-agent-output]",
			) &&
			!button.querySelector("[data-mention-unavailable]") &&
			/\.(png|jpe?g|webp)$/i.test(path)
		)
			files.set(said(button), button);
		if (files.size === 3) break;
	}
	return [...files.values()];
}
function said(button: HTMLButtonElement) {
	return button.querySelector('[data-file-chip="said"]')?.textContent?.slice(1) ?? label(button);
}

export function LocalFiles({ row, files }: { row: Element; files: HTMLButtonElement[] }) {
	const reader = useRegistry(MentionTypes)?.get("pi.files.file")?.value.page.pathReader;
	const session = row.closest<HTMLElement>("[data-coding-session],[data-transcript-session]");
	const id = session?.dataset.codingSession ?? session?.dataset.transcriptSession;
	const conversation = row.closest<HTMLElement>("[data-transcript]")?.dataset.transcript;
	if (!id || conversation === undefined) return null;
	if (row.hasAttribute("data-transcript-user")) {
		const key = row.closest("[data-row-key]")?.getAttribute("data-row-key");
		if (!key || !/^e:[1-9]\d*$/.test(key)) return null;
		return (
			<SentFiles
				key={`${id}:${conversation}:${key}`}
				session={id as SessionId}
				conversation={conversation as ConversationKey}
				entry={Number(key.slice(2)) as EntryRecord["id"]}
				files={files}
			/>
		);
	}
	if (!reader) return null;
	return (
		<ResolvedFiles
			key={`${id}:${conversation}`}
			Reader={reader}
			session={id as SessionId}
			conversation={conversation as ConversationKey}
			files={files}
		/>
	);
}
type RowFiles = { session: SessionId; conversation: ConversationKey; files: HTMLButtonElement[] };
// An upload can be on a different machine. Read just this committed message as
// the reader, and use its stored subjects, never a guess based on a short label.
function SentFiles({ session, conversation, entry, files }: RowFiles & { entry: EntryRecord["id"] }) {
	const hold = useHeld(AgentConversation, { session, conversation }, EMPTY);
	const reader = hold.kind === "ready" ? hold.held.can.read : undefined;
	const [subjects, setSubjects] = useState<Map<string, unknown>>();
	useEffect(() => {
		if (!reader) return;
		const controller = new AbortController();
		const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
		void reader
			.entries({ minEntry: entry, maxEntry: entry, limit: 1 }, ctx)
			.then(({ items }) => {
				const saved = items[0] as EntryRecord | undefined;
				if (controller.signal.aborted || saved?.id !== entry) return;
				const mentions = saved.kind === ChatEntry.kind ? (saved.data as ChatData).mentions : inputMentions(saved);
				const found = new Map<string, unknown>();
				for (const { type, label, subject } of mentions) {
					if (type === "pi.files.file") found.set(label, found.has(label) ? null : subject);
				}
				setSubjects(found);
			})
			.catch(() => {});
		return () => controller.abort();
	}, [entry, reader]);
	return reader && subjects ? (
		<FileList session={session} files={files} resolve={(button) => subjects.get(said(button))} />
	) : null;
}
function ResolvedFiles({
	Reader,
	session,
	conversation,
	files,
}: RowFiles & { Reader: React.ComponentType<PathReaderProps<JsonValue>> }) {
	const [reading, report] = useState<PathReading<JsonValue>>();
	return (
		<>
			<Reader where={{ workspace: session, session, conversation }} report={report} />
			<FileList session={session} files={files} resolve={(button) => reading?.place(label(button))?.subject} />
		</>
	);
}
function FileList({
	session,
	files,
	resolve,
}: {
	session: SessionId;
	files: HTMLButtonElement[];
	resolve: (button: HTMLButtonElement) => unknown;
}) {
	return (
		<>
			{files.map((button) => {
				const path = said(button);
				const file = resolve(button);
				if (
					!file ||
					typeof file !== "object" ||
					!("path" in file) ||
					typeof file.path !== "string" ||
					!/\.(png|jpe?g|webp)$/i.test(file.path) ||
					!("machine" in file) ||
					typeof file.machine !== "string"
				)
					return null;
				return (
					<LocalImage
						key={JSON.stringify([file.machine, file.path, path])}
						session={session}
						machine={file.machine as MachineId}
						path={file.path}
						button={button}
					/>
				);
			})}
		</>
	);
}

function LocalImage({
	session,
	machine,
	path,
	button,
}: {
	session: SessionId;
	machine: MachineId;
	path: string;
	button: HTMLButtonElement;
}) {
	const hold = useHeld(Files, { workspace: session, machine }, EMPTY);
	const files = hold.kind === "ready" ? hold.held.plain : undefined;
	const [preview, setPreview] = useState<{ src: string; metadata: PreviewImageMetadata }>();
	useEffect(() => {
		if (!files) return;
		const controller = new AbortController();
		const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
		const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT);
		let objectUrl: string | undefined;
		async function load() {
			if (!files) return;
			const info = await files.info({ path }, ctx);
			if (info.kind !== "file" || !info.size || info.size > MAX) return;
			const { url } = await files.download({ path, lasts: "once" }, ctx);
			const target = new URL(url, window.location.origin);
			if (target.origin !== window.location.origin) return;
			const response = await fetch(target, {
				signal,
				mode: "same-origin",
				credentials: "omit",
				cache: "no-store",
				redirect: "error",
				referrerPolicy: "no-referrer",
			});
			if (!response.ok || !response.body) return;
			const reader = response.body.getReader();
			const bytes = new Uint8Array(info.size);
			let offset = 0;
			try {
				while (true) {
					const { value, done } = await reader.read();
					if (done) break;
					if (offset + value.length > bytes.length) return;
					bytes.set(value, offset);
					offset += value.length;
				}
			} finally {
				void reader.cancel().catch(() => {});
			}
			if (signal.aborted || offset !== bytes.length) return;
			const raster = rasterInfo(bytes);
			if (!raster) return;
			objectUrl = URL.createObjectURL(new Blob([bytes], { type: raster.mime }));
			setPreview({ src: objectUrl, metadata: rasterMetadata(raster, bytes.length) });
		}
		void load().catch(() => {});
		return () => {
			controller.abort();
			if (objectUrl) URL.revokeObjectURL(objectUrl);
			setPreview(undefined);
		};
	}, [files, path]);
	return preview && files ? (
		<PreviewTooltip
			image={preview.metadata}
			title={path.split(/[\\/]/).at(-1) || label(button)}
			trigger={
				<button type="button" className={styles.local} onClick={() => button.click()}>
					<img src={preview.src} alt={label(button)} onError={() => setPreview(undefined)} />
				</button>
			}
		/>
	) : null;
}
