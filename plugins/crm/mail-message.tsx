import { Button, Stack } from "@earendil-works/elanor-react";
import type { Static } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import type { MailBody, MailFile, MailFilesPage, MailHeader } from "./mail-browse-contract.ts";
import { isPdfMime, RASTER_PIXELS, RASTER_SIDE } from "./mail-browse-contract.ts";
import { MailPager } from "./mail-pager.tsx";
import { type ArchiveRead, useMailRequest } from "./mail-request.ts";
import { messages } from "./messages.ts";
import styles from "./web.module.css";

type Body = Static<typeof MailBody>;
type Header = Static<typeof MailHeader>;
type FilePage = Static<typeof MailFilesPage>;
type FileEntry = FilePage["items"][number];
type Preview = Exclude<Static<typeof MailFile>, { kind: "download" }>;

// Only the server's structural allowlist fragment follows this fixed document head.
const RICH_HEAD = `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>html{color-scheme:light dark}body{font:1rem/1.5 system-ui,sans-serif;overflow-wrap:anywhere;margin:.75rem}pre{white-space:pre-wrap}table{max-width:100%;border-collapse:collapse}th,td{border:1px solid GrayText;padding:.25rem}</style>`;

export function MailMessage({ read, header }: { readonly read: ArchiveRead; readonly header: Header }) {
	const { t } = useMessages(messages);
	const plain = useMailRequest(read);
	const rich = useMailRequest(read);
	const [body, setBody] = useState<Body>();
	const [html, setHtml] = useState<Body>();
	const [showRich, setShowRich] = useState(false);
	const [showFiles, setShowFiles] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed by message revision.
	useEffect(() => {
		void plain.run((ctx) => read.browseBody({ ref: header.ref, format: "plain" }, ctx), setBody);
	}, []);
	return (
		<Stack gap="small" align="stretch">
			<LoadingStatus
				label={plain.status === "pending" || rich.status === "pending" ? t("mailLoading") : undefined}
			/>
			<ErrorLine text={plain.status === "failed" ? t("mailFailed") : undefined} />
			{!(showRich && html?.kind === "rich") && body?.kind === "plain" && (
				<>
					<pre
						className={`${styles.selectable} ${styles.mailText}`}
						data-selectable=""
						data-crm-plain=""
						dir="auto"
					>
						{body.text || t("mailEmptyBody")}
					</pre>
					{body.truncated && <output>{t("mailBodyTruncated")}</output>}
				</>
			)}
			<div className={styles.mailActions}>
				<Button
					hierarchy="secondary"
					aria-expanded={showRich}
					onClick={() => {
						if (showRich) {
							rich.cancel();
							setShowRich(false);
							setHtml(undefined);
							return;
						}
						setShowRich(true);
						void rich.run((ctx) => read.browseBody({ ref: header.ref, format: "rich" }, ctx), setHtml);
					}}
				>
					{t(showRich ? "mailHideRich" : "mailShowRich")}
				</Button>
				{header.hasAttachments && (
					<Button hierarchy="secondary" aria-expanded={showFiles} onClick={() => setShowFiles(!showFiles)}>
						{t(showFiles ? "mailHideFiles" : "mailShowFiles")}
					</Button>
				)}
			</div>
			{showRich && (html?.kind === "unavailable" || rich.status === "failed") && (
				<output>{t("mailRichUnavailable")}</output>
			)}
			{showRich && html?.kind === "rich" && (
				<iframe
					className={styles.mailFrame}
					data-crm-rich=""
					sandbox=""
					title={t("mailRichTitle")}
					referrerPolicy="no-referrer"
					srcDoc={RICH_HEAD + html.html}
				/>
			)}
			{showFiles && <MailAttachments read={read} header={header} />}
		</Stack>
	);
}

function MailAttachments({ read, header }: { readonly read: ArchiveRead; readonly header: Header }) {
	const { t } = useMessages(messages);
	const list = useMailRequest(read);
	const preview = useMailRequest(read);
	const download = useMailRequest(read);
	const [page, setPage] = useState<FilePage>();
	const [previous, setPrevious] = useState<(number | undefined)[]>([]);
	const [after, setAfter] = useState<number>();
	const [selected, setSelected] = useState<FileEntry>();
	const [answer, setAnswer] = useState<Preview>();
	const [downloadFailed, setDownloadFailed] = useState(false);
	const urls = useRef(new Map<string, ReturnType<typeof setTimeout>>());
	const focusTrigger = useRef<HTMLButtonElement>(null);
	const previewHeading = useRef<HTMLHeadingElement>(null);
	useLayoutEffect(() => {
		if (selected) {
			previewHeading.current?.focus({ preventScroll: true });
			previewHeading.current?.scrollIntoView({ block: "start" });
		}
	}, [selected]);
	useLayoutEffect(() => {
		const openUrls = urls.current;
		return () => {
			for (const [url, timer] of openUrls) {
				clearTimeout(timer);
				URL.revokeObjectURL(url);
			}
			openUrls.clear();
		};
	}, []);

	function closePreview() {
		preview.cancel();
		setSelected(undefined);
		setAnswer(undefined);
	}
	function load(next: number | undefined, history: (number | undefined)[]) {
		closePreview();
		download.cancel();
		setDownloadFailed(false);
		void list.run(
			(ctx) => read.browseAttachments({ ref: header.ref, after: next }, ctx),
			(result) => {
				setPage(result);
				setPrevious(history);
				setAfter(next);
			},
		);
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: explicit mount by List attachments, keyed by message.
	useEffect(() => load(undefined, []), []);

	function open(entry: FileEntry, trigger: HTMLButtonElement) {
		focusTrigger.current = trigger;
		setSelected(entry);
		setAnswer(undefined);
		void preview.run(
			(ctx) =>
				read.browseAttachment(
					{ ref: header.ref, index: entry.index, sha256: entry.sha256, purpose: "preview" },
					ctx,
				),
			(value) => {
				if (value.kind !== "download") setAnswer(value);
			},
		);
	}

	function save(entry: FileEntry) {
		setDownloadFailed(false);
		void download.run(
			(ctx) =>
				read.browseAttachment(
					{ ref: header.ref, index: entry.index, sha256: entry.sha256, purpose: "download" },
					ctx,
				),
			(value) => {
				if (value.kind !== "download") {
					setDownloadFailed(true);
					return;
				}
				const url = URL.createObjectURL(
					new Blob([new Uint8Array(value.data)], { type: "application/octet-stream" }),
				);
				const timer = setTimeout(() => {
					urls.current.delete(url);
					URL.revokeObjectURL(url);
				}, 1000);
				urls.current.set(url, timer);
				const link = document.createElement("a");
				link.href = url;
				link.download = value.name;
				link.rel = "noopener noreferrer";
				link.click();
			},
		);
	}

	return (
		<section className={styles.mailSection} data-crm-attachments="" aria-label={t("mailAttachments")}>
			<h4 className={styles.mailHeading}>{t("mailAttachments")}</h4>
			<LoadingStatus
				label={list.status === "pending" || download.status === "pending" ? t("mailLoading") : undefined}
			/>
			<ErrorLine
				text={list.status === "failed" || download.status === "failed" ? t("mailFilesFailed") : undefined}
			/>
			<ErrorLine text={downloadFailed ? t("mailDownloadSize") : undefined} />
			{page?.total === 0 && <output>{t("mailFilesEmpty")}</output>}
			{page && (
				<>
					<ul className={styles.mailList}>
						{page.items.map((entry) => (
							<li className={styles.mailRow} key={entry.index}>
								<bdi>{entry.name}</bdi>
								<span className={styles.mailMeta}>{t("mailFileMeta", entry.mimeType, entry.bytes)}</span>
								<div className={styles.mailActions}>
									{isPdfMime(entry.mimeType) ? (
										<span className={styles.mailMeta}>{t("mailPdfDownloadOnly")}</span>
									) : (
										<Button
											hierarchy="secondary"
											density="compact"
											aria-label={t("mailPreviewNamed", entry.name)}
											aria-expanded={selected?.index === entry.index}
											onClick={(event) => open(entry, event.currentTarget)}
										>
											{t("mailPreview")}
										</Button>
									)}
									<Button
										hierarchy="secondary"
										density="compact"
										disabled={download.status === "pending"}
										focusableWhenDisabled
										aria-label={t("mailDownloadNamed", entry.name)}
										onClick={() => save(entry)}
									>
										{t("mailDownload")}
									</Button>
								</div>
							</li>
						))}
					</ul>
					<MailPager
						page={previous.length + 1}
						pending={list.status === "pending"}
						previous={previous.length ? () => load(previous.at(-1), previous.slice(0, -1)) : undefined}
						next={page.next !== undefined ? () => load(page.next, [...previous, after]) : undefined}
					/>
				</>
			)}
			{selected && (
				<div className={styles.mailSection} data-crm-file-preview="">
					<h5 className={styles.mailHeading} ref={previewHeading} tabIndex={-1}>
						<bdi>{selected.name}</bdi>
					</h5>
					<Button
						hierarchy="secondary"
						onClick={() => {
							closePreview();
							focusTrigger.current?.focus();
						}}
					>
						{t("mailClosePreview")}
					</Button>
					<LoadingStatus label={preview.status === "pending" ? t("mailLoading") : undefined} />
					<ErrorLine text={preview.status === "failed" ? t("mailFilesFailed") : undefined} />
					{answer?.kind === "unavailable" && (
						<output>
							{t(
								answer.reason === "pdf"
									? "mailPdfDownloadOnly"
									: answer.reason === "size"
										? "mailPreviewSize"
										: "mailPreviewUnsupported",
							)}
						</output>
					)}
					{answer?.kind === "text" && (
						<pre className={`${styles.selectable} ${styles.mailText}`} data-selectable="" dir="auto">
							{answer.text}
						</pre>
					)}
					{answer?.kind === "image" && <RasterPreview key={selected.index} file={answer} name={selected.name} />}
				</div>
			)}
		</section>
	);
}

function RasterPreview({ file, name }: { readonly file: Extract<Preview, { kind: "image" }>; readonly name: string }) {
	const { t } = useMessages(messages);
	const [source, setSource] = useState<string>();
	const [failed, setFailed] = useState(false);
	useLayoutEffect(() => {
		let active = true;
		let url: string | undefined;
		const blob = new Blob([new Uint8Array(file.data)], { type: file.mimeType });
		void createImageBitmap(blob)
			.then((bitmap) => {
				const { width, height } = bitmap;
				bitmap.close();
				if (!active) return;
				if (
					!(
						width > 0 &&
						height > 0 &&
						width <= RASTER_SIDE &&
						height <= RASTER_SIDE &&
						width * height <= RASTER_PIXELS
					)
				) {
					setFailed(true);
					return;
				}
				url = URL.createObjectURL(blob);
				setSource(url);
			})
			.catch(() => {
				if (active) setFailed(true);
			});
		return () => {
			active = false;
			if (url) URL.revokeObjectURL(url);
		};
	}, [file]);
	if (failed) return <output>{t("mailPreviewUnsupported")}</output>;
	if (!source) return <LoadingStatus label={t("mailLoading")} />;
	return (
		<img
			className={styles.mailRaster}
			src={source}
			alt={name}
			onError={() => {
				URL.revokeObjectURL(source);
				setFailed(true);
			}}
		/>
	);
}
