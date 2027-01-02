// The session's Webhooks side pane: the webhooks living in this session that the reader is let in on, each with its
// state and last invocation, linking to the webhook; and New webhook where the reader may make one.

import { Button, ButtonLink } from "@earendil-works/elanor-react";
import { compareNames, formatTime, mayMake, type ThingListRow, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ErrorLine,
	NotAvailable,
	RowNote,
	useAction,
	useLinks,
	useMakeIn,
	useMessages,
	useThing,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { memo, useMemo } from "react";
import { LoadingStatus } from "../../shared/loading-status/loading-status.tsx";
import { type WebhookId, WebhookKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { statusClass, statusText } from "./webhook-view.tsx";
import styles from "./webhooks.module.css";

const MAKES = ["makes"] as const;
const ROW_READ = ["settings", "history"] as const;

export function WebhooksSidePane({ session }: SidePartProps<ConversationKey | undefined>) {
	const { t } = useMessages(messages);
	const workspace = session as unknown as WorkspaceId;
	const list = useThings(workspace, { kind: WebhookKind, from: "here" });
	const rows = useMemo(() => (list.kind === "ready" ? [...list.rows].sort(compareNames) : []), [list]);
	return (
		<section aria-label={t("paneTitle")} className={styles.view} data-webhooks-pane={list.kind}>
			<NewWebhook workspace={workspace} />
			<div className={styles.scrollBody}>
				<p className={styles.summary}>{t("paneLead")}</p>
				{list.kind === "loading" ? (
					<LoadingStatus label={t("loading")} />
				) : list.kind === "failed" ? (
					<ErrorLine text={list.error} />
				) : list.kind === "unavailable" ? (
					<NotAvailable />
				) : rows.length === 0 ? (
					<RowNote>{t("paneEmpty")}</RowNote>
				) : (
					<ul className={styles.list} data-webhooks-items="">
						{rows.map((row) => (
							<WebhookRow key={row.thing} row={row} workspace={workspace} />
						))}
					</ul>
				)}
			</div>
		</section>
	);
}

function NewWebhook({ workspace }: { readonly workspace: WorkspaceId }) {
	const { t } = useMessages(messages);
	const hold = useWorkspace(workspace, MAKES);
	const makeIn = useMakeIn();
	const links = useLinks();
	const action = useAction();
	if (hold.kind !== "ready" || !mayMake(hold.held.data.makes, WebhookKind)) return null;
	return (
		<header className={styles.bar}>
			<Button
				data-webhooks-new=""
				density="compact"
				hierarchy="primary"
				onClick={async () => {
					const made = await action.run((ctx) =>
						makeIn(workspace, WebhookKind, { name: t("newWebhookName"), input: {} }, ctx),
					);
					if (made.kind === "done") links.open({ kind: "thing", workspace, thing: made.value.thing });
				}}
				pending={action.pending}
				type="button"
			>
				{t("newWebhookButton")}
			</Button>
		</header>
	);
}

const WebhookRow = memo(function WebhookRow({
	row,
	workspace,
}: {
	readonly row: ThingListRow;
	readonly workspace: WorkspaceId;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const hold = useThing(WebhookKind, workspace, row.thing as WebhookId, ROW_READ);
	const last = hold.kind === "ready" ? hold.held.data.history.rows[0] : undefined;
	const enabled = hold.kind === "ready" ? hold.held.data.settings.enabled : undefined;
	return (
		<li className={styles.webhook} data-webhooks-item={row.thing}>
			<div className={styles.webhookHead}>
				<ButtonLink href={links.href({ kind: "thing", workspace, thing: row.thing })} hierarchy="tertiary">
					{row.name}
				</ButtonLink>
				{enabled === undefined ? null : (
					<span className={enabled ? styles.statusOk : styles.statusWarn}>
						{enabled ? t("enabledBadge") : t("disabledBadge")}
					</span>
				)}
			</div>
			{hold.kind === "ready" ? (
				<span className={styles.meta}>
					{last === undefined
						? t("neverInvoked")
						: t(
								"lastInvocation",
								statusText(t, last.status),
								formatTime(last.timestampMs, { dateStyle: "medium", timeStyle: "short" }),
							)}
					{last === undefined ? null : (
						<span className={statusClass(last.status)} aria-hidden="true">
							{" "}
							●
						</span>
					)}
				</span>
			) : null}
		</li>
	);
});
