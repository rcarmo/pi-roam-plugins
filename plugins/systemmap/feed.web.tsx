import { Button, Field, IconButton, Input, TextArea } from "@earendil-works/elanor-react";
import {
	type Access,
	CheckRow,
	CloseIcon,
	ConfirmSheet,
	ErrorLine,
	PickRow,
	RowList,
	RowNote,
	TitleRow,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { MapKind } from "./contract.ts";
import type { FeedAction, ReviewedFeed } from "./feed.ts";
import { messages } from "./messages.ts";
import styles from "./systemmap.module.css";

const empty: ReviewedFeed = {
	name: "",
	version: "",
	url: "",
	path: "",
	code: "",
	folder: "",
	proposed: false,
	seconds: 60,
	enabled: false,
	hasToken: false,
	status: "idle",
	last: 0,
};
export function FeedPanel({ edit, onClose }: { edit: Access<typeof MapKind.contract, "edit">; onClose: () => void }) {
	const { t } = useMessages(messages);
	const { pending, error, run } = useAction(edit);
	const [items, setItems] = useState<ReviewedFeed[]>();
	const [saved, setSaved] = useState(empty);
	const [draft, setDraft] = useState(empty);
	const [token, setToken] = useState("");
	const [forget, setForget] = useState(false);
	const [preview, setPreview] = useState("");
	const [confirm, setConfirm] = useState<"remove" | "enable" | "test" | "close">();
	useEffect(() => {
		let ignore = false;
		void run((ctx) => edit.feeds({ action: "list" }, ctx)).then((result) => {
			if (ignore || result.kind !== "done" || !result.value) return;
			const rows = result.value.items;
			setItems(rows);
			setSaved(rows[0] ?? empty);
			setDraft(rows[0] ?? empty);
		});
		return () => {
			ignore = true;
		};
	}, [edit, run]);
	function select(row = empty) {
		setDraft(row);
		setSaved(row);
		setToken("");
		setForget(false);
		setPreview("");
	}
	const { version, name, url, path, code, seconds } = draft;
	const dirty = saved !== draft || !!token || forget;
	const invalid =
		!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(name) ||
		!code.trim() ||
		!Number.isInteger(seconds) ||
		seconds < 10 ||
		seconds > 86400 ||
		(!url && !!token);
	async function act(action: FeedAction) {
		const result = await run((ctx) => edit.feeds(action, ctx));
		if (result.kind !== "done" || !result.value) return;
		const { items, preview } = result.value;
		setItems(items);
		select(items.find((row) => row.name === name) ?? items[0]);
		setPreview(preview ?? "");
	}
	function close() {
		if (!pending) {
			if (dirty) setConfirm("close");
			else onClose();
		}
	}
	const controls = version && !dirty;
	const review = t("sourceReview", url, path ? `${saved.folder}/${path}` : "", saved.tokenFrom ?? "");
	const confirmation = {
		close: { title: t("discard"), text: t("lose"), act: t("discardScript") },
		test: { title: t("testScript"), text: t("testText") + review, act: t("test") },
		enable: { title: t("enableScript"), text: t("approve", seconds) + review, act: t("enable") },
		remove: { title: t("removeScript"), text: t("removeText"), act: t("remove") },
	};
	return (
		<aside
			className={`${styles.panel} ${styles.scripts}`}
			aria-label={t("scripts")}
			onKeyDown={(event) => {
				if (event.key === "Escape" && !confirm && !event.defaultPrevented) {
					event.preventDefault();
					close();
				}
			}}
		>
			<TitleRow
				level={2}
				name={t("scripts")}
				actions={
					<IconButton autoFocus aria-label={t("close")} disabled={pending} onClick={close}>
						<CloseIcon />
					</IconButton>
				}
			/>
			{items && (
				<div className={styles.fields} inert={pending}>
					<div inert={dirty}>
						<RowList>
							<PickRow
								presentation="dropdown"
								label={t("script")}
								options={[
									...items.map((row) => ({ value: row.name, label: row.name })),
									{ value: "", label: t("newScript") },
								]}
								value={saved.name}
								onPick={(name) => select(items.find((row) => row.name === name))}
							/>
						</RowList>
					</div>
					{version ? (
						<RowNote>
							{saved.enabled ? t("activeScript") : t("offScript")}{" "}
							{saved.status !== "idle" || saved.enabled ? `· ${t(saved.status)}` : ""}{" "}
							{saved.last ? new Date(saved.last).toLocaleString() : ""}
						</RowNote>
					) : (
						<Field.Root>
							<Field.Label>{t("scriptName")}</Field.Label>
							<Input
								data-feed-name=""
								maxLength={48}
								value={name}
								onValueChange={(name) => setDraft({ ...draft, name })}
							/>
						</Field.Root>
					)}
					<Field.Root>
						<Field.Label>{t("interval")}</Field.Label>
						<Input
							inputMode="numeric"
							maxLength={5}
							value={String(seconds || "")}
							onValueChange={(value) => {
								if (/^\d*$/.test(value)) setDraft({ ...draft, seconds: Number(value) });
							}}
						/>
					</Field.Root>
					<Field.Root>
						<Field.Label>{t("javascript")}</Field.Label>
						<TextArea
							data-feed-code=""
							rows={6}
							monospace
							spellCheck={false}
							maxLength={8192}
							value={code}
							onValueChange={(code) => setDraft({ ...draft, code })}
						/>
					</Field.Root>
					<RowNote>{t("inputs")}</RowNote>
					{saved.proposed && <RowNote>{t("proposed")}</RowNote>}
					<Field.Root>
						<Field.Label>{t("url")}</Field.Label>
						<Input
							type="url"
							maxLength={2048}
							value={url}
							onValueChange={(url) => {
								setDraft({ ...draft, url });
								setToken("");
							}}
						/>
					</Field.Root>
					<Field.Root>
						<Field.Label>{t("token")}</Field.Label>
						<Input
							type="password"
							autoComplete="new-password"
							disabled={!url || forget}
							maxLength={4096}
							value={token}
							onValueChange={setToken}
						/>
					</Field.Root>
					{saved.tokenFrom && saved.url === url && !forget && !token && (
						<RowNote>{t("tokenFrom", saved.tokenFrom)}</RowNote>
					)}
					{saved.hasToken &&
						(saved.url === url ? (
							<RowList>
								<CheckRow
									label={saved.tokenFrom ? t("unlink") : t("forget")}
									checked={forget}
									onChange={(next) => {
										setForget(next);
										setToken("");
									}}
								/>
							</RowList>
						) : (
							<RowNote>{t("newUrl")}</RowNote>
						))}
					<Field.Root>
						<Field.Label>{t("file")}</Field.Label>
						<Input
							value={path}
							placeholder="metrics/queue.json"
							maxLength={512}
							onValueChange={(path) => setDraft({ ...draft, path })}
						/>
					</Field.Root>
					{saved.folder && path === saved.path && (
						<RowNote>
							{saved.folder}/{path}
						</RowNote>
					)}
					<RowNote>{t("review")}</RowNote>
				</div>
			)}
			{preview && !dirty && (
				<output className={styles.problem} data-feed-preview="" data-selectable="">
					{preview}
				</output>
			)}
			{error && <ErrorLine text={error} />}
			<div className={styles.actions} inert={pending}>
				{controls ? (
					<>
						<Button density="compact" hierarchy="tertiary" onClick={() => setConfirm("remove")}>
							{t("remove")}
						</Button>
						<Button density="compact" hierarchy="tertiary" onClick={() => void act({ action: "list" })}>
							{t("reload")}
						</Button>
						<Button
							density="compact"
							data-feed-test=""
							onClick={() =>
								saved.proposed && (url || path)
									? setConfirm("test")
									: void act({ action: "test", name, version })
							}
						>
							{t("test")}
						</Button>
						{saved.enabled ? (
							<Button density="compact" onClick={() => void act({ action: "disable", name, version })}>
								{t("disable")}
							</Button>
						) : (
							<Button density="compact" onClick={() => setConfirm("enable")}>
								{t("enable")}
							</Button>
						)}
					</>
				) : (
					<>
						{dirty && (
							<Button density="compact" hierarchy="tertiary" onClick={() => select(saved)}>
								{t("reset")}
							</Button>
						)}
						<Button
							density="compact"
							data-feed-save=""
							disabled={invalid || !dirty}
							onClick={() =>
								void act({
									action: "save",
									name,
									version,
									url,
									path,
									code,
									seconds,
									...(forget ? { token: "" } : token ? { token } : {}),
								})
							}
						>
							{t("saveDisabled")}
						</Button>
					</>
				)}
			</div>
			{confirm && (
				<ConfirmSheet
					{...confirmation[confirm]}
					onConfirm={async () => {
						if (confirm === "close") onClose();
						else await act({ action: confirm, name, version });
					}}
					onClose={() => setConfirm(undefined)}
				/>
			)}
		</aside>
	);
}
