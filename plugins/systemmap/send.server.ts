import {
	type Ctx,
	forbidden,
	type Host,
	invalid,
	type KindName,
	type PiRoamPrincipal,
	sessionOf,
	type Watchable,
	type WorkspaceId,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { MapId, Snapshot } from "./contract.ts";
import { messages } from "./messages.ts";
import { MapSend, type MapSendData, type SendArgs } from "./send.contract.ts";
import { validateSelection } from "./validate.ts";

type SendTarget = {
	readonly host: Pick<Host<PiRoamPrincipal>, "root">;
	readonly workspace: WorkspaceId;
	readonly map: MapId;
	readonly given: Watchable<Readonly<Record<string, { readonly depth: number; readonly name: string }>>>;
	readonly place: Watchable<KindName | null>;
	readonly snapshot: () => Promise<Snapshot>;
};

function noSession() {
	return invalid("args", "systemmap: map must live in this session", { message: messages.message("sendNoSession") });
}

function denied() {
	return forbidden("systemmap: only people with Send can message this agent", {
		message: messages.message("sendDenied"),
	});
}

// Keep the payload valid JSON without letting names, ids or notes introduce harness markup.
function selectionText(data: MapSendData): string {
	const json = JSON.stringify(data).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
	return `<system-map-send>\n${json}\n</system-map-send>`;
}

/** Read on a map is not permission to start a turn in its session. Hold both grants through worker startup. */
export async function sent(
	{ host, workspace, map, given, place, snapshot }: SendTarget,
	args: SendArgs,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<null> {
	const sender = ctx.principal;
	if (sender?.kind !== "person") throw denied();
	const { context, cancel } = withCancel(ctx);
	// Watch from the initial check itself, so there is no gap between checking and following a grant.
	async function requireWhileSending<T>(source: Watchable<T>, allowed: (value: T) => boolean, refuse: () => Error) {
		const watch = await source.watch(context);
		if (!allowed(watch.value)) throw refuse();
		watch.start(async (change) => {
			if (change.kind === "failed" || !allowed(change.value)) cancel(refuse());
		});
		void watch.closed.then(() => {
			if (!context.abortSignal?.aborted) cancel(refuse());
		});
		return watch.value;
	}

	try {
		await requireWhileSending(place, (kind) => kind === SessionWorkspace.name, noSession);
		const local = await requireWhileSending(
			given,
			(rows) => Object.hasOwn(rows, map) && rows[map]?.depth === 0,
			noSession,
		);
		const session = sessionOf(workspace);
		const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(sender) });
		try {
			await requireWhileSending(access.answer, (answer) => answer?.ticks.includes("send") === true, denied);
			const current = await snapshot();
			validateSelection(current, args);
			const data: MapSendData = {
				map,
				name: local[map]!.name,
				revision: current.revision,
				focus: args.focus,
				highlights: args.highlights,
				point: args.point,
				note: args.note ?? null,
			};
			await host.root(async (root) => {
				const control = await root.get(SessionControl, { session });
				await control.send(
					{
						requestId: `${map}:${args.requestId}`,
						author: { kind: "person", person: sender.person, name: sender.name },
						text: selectionText(data),
						entry: { kind: MapSend.kind, data },
						whenBusy: "followUp",
					},
					root,
				);
			}, context);
			return null;
		} finally {
			access.release();
		}
	} catch (error) {
		context.abortSignal?.throwIfAborted();
		throw error;
	} finally {
		cancel();
	}
}
