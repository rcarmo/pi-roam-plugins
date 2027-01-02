import { Button } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { messages } from "./messages.ts";
import styles from "./web.module.css";

export function MailPager({
	page,
	previous,
	next,
	pending,
	more,
}: {
	readonly page: number;
	readonly previous?: () => void;
	readonly next?: () => void;
	readonly pending: boolean;
	readonly more?: string;
}) {
	const { t } = useMessages(messages);
	const [used, setUsed] = useState(false);
	if (!used && !previous && !next) return null;

	function turn(action: (() => void) | undefined) {
		if (pending || !action) return;
		setUsed(true);
		action();
	}

	return (
		<div className={styles.mailActions} data-crm-mail-pager="">
			<Button
				hierarchy="secondary"
				data-crm-mail-page="previous"
				disabled={pending || !previous}
				focusableWhenDisabled
				onClick={() => turn(previous)}
			>
				{t("mailPrevious")}
			</Button>
			<output data-crm-mail-page-status="">{t("mailPage", page)}</output>
			<Button
				hierarchy="secondary"
				data-crm-mail-page="next"
				disabled={pending || !next}
				focusableWhenDisabled
				onClick={() => turn(next)}
			>
				{more ?? t("mailNext")}
			</Button>
		</div>
	);
}
