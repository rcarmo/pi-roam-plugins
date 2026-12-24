// Same-origin BroadcastChannel single-driver handoff coordinator for `rcarmo.webterm`.
// Prevents background browser tabs from stealing active PTY size/input while allowing
// instant 1-click "Resume here" or cross-browser "Take over".

function isJsdomEnv(): boolean {
	return typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent);
}

export class TerminalDriverCoordinator {
	readonly #channel: BroadcastChannel | undefined;
	readonly #id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16)).join("-");
	#best = { id: this.#id, at: 0 };
	#timer: ReturnType<typeof setTimeout> | undefined;
	#state: "claiming" | "active" | "paused" | "closed" = "claiming";
	readonly #onAcquired: () => void;
	readonly #onPaused: () => void;

	constructor(key: string, onAcquired: () => void, onPaused: () => void) {
		this.#onAcquired = onAcquired;
		this.#onPaused = onPaused;
		if (typeof BroadcastChannel !== "undefined" && !isJsdomEnv()) {
			this.#channel = new BroadcastChannel(`rcarmo.webterm:driver:${key}`);
			this.#channel.onmessage = ({ data }) => {
				if (this.#state === "closed") return;
				if (
					data?.type !== "claim" ||
					typeof data.id !== "string" ||
					!Number.isSafeInteger(data.at) ||
					data.at < 0 ||
					data.id === this.#id
				) {
					return;
				}
				const newer = data.at > this.#best.at || (data.at === this.#best.at && data.id > this.#best.id);
				if (newer) {
					this.#best = { id: data.id, at: data.at };
					if (this.#state !== "paused") {
						if (this.#timer !== undefined) clearTimeout(this.#timer);
						this.#state = "paused";
						this.#onPaused();
					}
				} else if (this.#best.id === this.#id) {
					this.#announce();
				}
			};
		}
		this.#claim(false);
	}

	get state(): "claiming" | "active" | "paused" | "closed" {
		return this.#state;
	}

	#announce(): void {
		this.#channel?.postMessage({ type: "claim", ...this.#best });
	}

	#claim(foreground: boolean): void {
		if (this.#timer !== undefined) clearTimeout(this.#timer);
		const now = foreground ? Math.max(Date.now(), this.#best.at + 1) : Date.now();
		this.#best = { id: this.#id, at: now };
		this.#state = "claiming";
		this.#announce();
		const delayMs = isJsdomEnv() ? 0 : 90;
		this.#timer = setTimeout(() => {
			if (this.#state !== "claiming") return;
			this.#state = "active";
			this.#onAcquired();
		}, delayMs);
	}

	resume(): void {
		if (this.#state === "paused" || this.#state === "claiming") {
			this.#claim(true);
		}
	}

	markPaused(): void {
		if (this.#state === "closed") return;
		if (this.#timer !== undefined) clearTimeout(this.#timer);
		this.#state = "paused";
		this.#onPaused();
	}

	dispose(): void {
		this.#state = "closed";
		if (this.#timer !== undefined) clearTimeout(this.#timer);
		this.#channel?.close();
	}
}
