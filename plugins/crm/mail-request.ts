import { type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { type ThingViewProps, useAction } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useState } from "react";
import type { ArchiveKind } from "./contract.ts";
import { MailRequestSlot } from "./mail-request-slot.ts";

export type ArchiveRead = NonNullable<ThingViewProps<typeof ArchiveKind, readonly []>["held"]["can"]["read"]>;

/** A latest-only, mount-local archive read. Cancel synchronously on navigation or layout cleanup. */
export function useMailRequest(read: ArchiveRead) {
	const { overlap } = useAction(read);
	const [status, setStatus] = useState<"idle" | "pending" | "failed">("idle");
	const [slot] = useState(() => new MailRequestSlot());
	useLayoutEffect(() => {
		slot.mount();
		return () => slot.unmount();
	}, [slot]);
	function cancel() {
		slot.cancel();
		setStatus("idle");
	}
	async function run<T>(call: (ctx: Context) => Promise<T>, apply: (answer: T) => void) {
		const request = slot.begin();
		if (!request) return;
		setStatus("pending");
		const result = await overlap((ctx) => call(withAbortSignal(request.signal, ctx)));
		request.apply(() => {
			setStatus(result.kind === "done" ? "idle" : "failed");
			if (result.kind === "done") apply(result.value);
		});
	}
	return { status, cancel, run };
}
