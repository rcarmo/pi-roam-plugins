import {
	arr,
	Caller,
	callerKeyOf,
	event,
	type FacetHost,
	invalid,
	method,
	obj,
	type PiRoamPrincipal,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Guide, Look, MapId, Motion, Viewer } from "./contract.ts";
import { systemmapPlugin } from "./plugin.ts";

// One relay per map and place. A second link to the same map shares content, never viewers.
const actor = { by: Caller, name: str() };
export const Live = systemmapPlugin.local("live", {
	version: 1,
	params: { workspace: WorkspaceId, map: MapId },
	members: {
		here: arr(Viewer),
		motion: event(Motion),
		look: method(obj({ ...actor, view: Look })),
		leave: method(obj({ by: Caller, tab: str() })),
		move: method(Motion),
		guide: method(obj({ ...actor, guide: Guide })),
	},
});
const GUIDE = "guide";
const TTL = 30_000;
const GUIDE_TTL = 300_000;
/** How many cursor motion events one caller may emit per second on one map (matching Canvas). */
export const MOTION_PER_SECOND = 60;

function motionBudget(): (value: Motion) => boolean {
	const spent = new Map<string, { second: number; sent: number }>();
	return (value) => {
		// Clearing the cursor or updating an edit-checked stage preview always goes through.
		if (value.stage !== undefined || value.at === null || value.at === undefined) return true;
		const now = Math.floor(Date.now() / 1000);
		for (const [key, one] of spent) if (one.second !== now) spent.delete(key);
		const key = callerKeyOf(value.who);
		const one = spent.get(key) ?? { second: now, sent: 0 };
		one.sent++;
		spent.set(key, one);
		return one.sent <= MOTION_PER_SECOND;
	};
}

/** Tab IDs belong to one authenticated caller. A crashed tab loses its lease even if leave never arrives. */
export class Views {
	private readonly rows = new Map<string, { view: Viewer; until: number }>();
	private key(by: Caller, tab: string) {
		return JSON.stringify([callerKeyOf(by), tab]);
	}
	list() {
		return Array.from(this.rows.values(), (row) => row.view);
	}
	nextExpiry() {
		let next = Infinity;
		for (const row of this.rows.values()) next = Math.min(next, row.until);
		return next;
	}
	expire(now: number) {
		let changed = false;
		for (const [key, row] of this.rows)
			if (row.until <= now) {
				this.rows.delete(key);
				changed = true;
			}
		return changed;
	}
	private put(view: Viewer, now: number, ttl = TTL) {
		const key = this.key(view.by, view.tab);
		if (!this.rows.has(key)) {
			this.expire(now);
			if (
				this.rows.size >= 128 ||
				this.list().filter((row) => callerKeyOf(row.by) === callerKeyOf(view.by)).length >= 12
			)
				throw invalid("args", "Close another view before opening this map.");
		}
		this.rows.set(key, { view, until: now + ttl });
	}
	look(view: Viewer, now: number) {
		if (view.tab === GUIDE) throw invalid("args", "Reserved tab.");
		this.put(view, now, TTL);
	}
	leave(by: Caller, tab: string) {
		return this.rows.delete(this.key(by, tab));
	}
	guide(by: Caller, name: string, guide: Guide, now: number) {
		if (guide.clear) {
			this.leave(by, GUIDE);
			return;
		}
		const row = this.rows.get(this.key(by, GUIDE));
		const last = row && row.until > now && row.view.revision === guide.revision ? row.view : undefined;
		const {
			revision,
			point = last?.point ?? null,
			focus = last?.focus ?? null,
			highlights = last?.highlights ?? [],
			callouts = last?.callouts ?? [],
		} = guide;
		if (!point && !focus && !highlights.length && !callouts.length) {
			this.leave(by, GUIDE);
			return;
		}
		// The page displays the most recent active guide last.
		this.leave(by, GUIDE);
		this.put(
			{ by, name, tab: GUIDE, revision, cursor: null, viewport: null, focus, point, highlights, callouts },
			now,
			GUIDE_TTL,
		);
	}
}

export function serveLive(host: FacetHost<PiRoamPrincipal>) {
	host.serve(
		Live,
		(_params, self) => {
			const views = new Views();
			const here = self.writable<Viewer[]>([]);
			const motion = self.events<Motion>();
			const budget = motionBudget();
			// Coalesce updates from simultaneous viewers. No cursor traffic touches the document.
			let flush: ReturnType<typeof setTimeout> | undefined;
			let expiry: ReturnType<typeof setTimeout> | undefined;
			function publish() {
				clearTimeout(flush);
				flush = undefined;
				clearTimeout(expiry);
				const now = Date.now();
				views.expire(now);
				here.set(views.list());
				const next = views.nextExpiry();
				if (Number.isFinite(next)) expiry = setTimeout(publish, Math.max(1, next - now));
			}
			self.open(
				async () => null,
				() => {
					clearTimeout(flush);
					clearTimeout(expiry);
				},
			);
			return {
				here: self.derive([here], ([views]) => [...views]),
				motion,
				look: async ({ by, name, view }) => {
					views.look({ ...view, by, name }, Date.now());
					flush ??= setTimeout(publish, 80);
					return null;
				},
				leave: async ({ by, tab }) => {
					if (views.leave(by, tab)) publish();
					return null;
				},
				move: async (value) => {
					if (budget(value)) motion.emit(value);
					return null;
				},
				guide: async ({ by, name, guide }) => {
					views.guide(by, name, guide, Date.now());
					publish();
					return null;
				},
			};
		},
		{ linger: GUIDE_TTL },
	);
}
