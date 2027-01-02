// A response can complete even after its transport received an abort. A visit must still own the
// exact request before it may render mail or create a browser download/preview resource.
export class MailRequestSlot {
	#mounted = false;
	#current: AbortController | undefined;

	mount() {
		this.#mounted = true;
	}
	unmount() {
		this.#mounted = false;
		this.cancel();
	}
	cancel() {
		this.#current?.abort();
		this.#current = undefined;
	}

	begin() {
		if (!this.#mounted) return undefined;
		this.cancel();
		const request = new AbortController();
		this.#current = request;
		return {
			signal: request.signal,
			apply: (commit: () => void) => {
				if (!this.#mounted || this.#current !== request || request.signal.aborted) return;
				this.#current = undefined;
				commit();
			},
		};
	}
}
