// Per-person short-lived staging for Portainer API keys on the server.
// Plaintext API keys never pass through `EndpointKind`'s make input or state; they are staged under a
// one-time `SecretHandle`, bound to the staging `PersonId`, and zeroed in memory when consumed, dropped, or expired.

import { randomBytes } from "node:crypto";
import { invalid, type PersonId } from "@earendil-works/pi-roam/v1";
import { maskPortainerKeyHint, messages, parsePortainerApiKeyInput } from "./contract.ts";

export const MAX_STAGED_KEYS_PER_PERSON = 5;
export const STAGED_KEY_TTL_MS = 15 * 60_000;

export interface StagedPortainerKey {
	readonly person: PersonId;
	readonly keyHint: string;
	readonly secretBytes: Buffer;
}

interface InternalEntry extends StagedPortainerKey {
	readonly handle: string;
	readonly timer: ReturnType<typeof setTimeout>;
}

export class PortainerSecretStaging {
	readonly #entries = new Map<string, InternalEntry>();
	readonly #byPerson = new Map<PersonId, Set<string>>();
	readonly #ttlMs: number;
	readonly #maxPerPerson: number;

	constructor(options?: { readonly ttlMs?: number; readonly maxPerPerson?: number }) {
		this.#ttlMs = options?.ttlMs ?? STAGED_KEY_TTL_MS;
		this.#maxPerPerson = options?.maxPerPerson ?? MAX_STAGED_KEYS_PER_PERSON;
	}

	stage(
		person: PersonId,
		input: { readonly secret: string },
	): { readonly keyHandle: string; readonly keyHint: string } {
		const parsed = parsePortainerApiKeyInput(input.secret);
		const personHandles = this.#byPerson.get(person);
		if ((personHandles?.size ?? 0) >= this.#maxPerPerson) {
			throw invalid("args", "portainer: too many staged API keys", {
				message: messages.message("tooManyStaged"),
			});
		}

		const handle = randomBytes(24).toString("hex");
		const secretBytes = Buffer.from(parsed.apiKey, "utf8");
		const keyHint = maskPortainerKeyHint(parsed.apiKey);
		const timer = setTimeout(() => {
			this.#remove(handle);
		}, this.#ttlMs);
		timer.unref();

		this.#entries.set(handle, {
			handle,
			person,
			keyHint,
			secretBytes,
			timer,
		});

		let set = this.#byPerson.get(person);
		if (!set) {
			set = new Set();
			this.#byPerson.set(person, set);
		}
		set.add(handle);

		return {
			keyHandle: handle,
			keyHint,
		};
	}

	/** Reads a staged API key without consuming it (for pre-make Test Connection). */
	peek(person: PersonId, handle: string): { readonly keyHint: string; readonly apiKey: string } {
		const entry = this.#entries.get(handle);
		if (!entry || entry.person !== person) {
			throw invalid("args", "portainer: staged API key expired or belongs to another person", {
				message: messages.message("staleHandle"),
			});
		}
		return {
			keyHint: entry.keyHint,
			apiKey: entry.secretBytes.toString("utf8"),
		};
	}

	/** Consumes and zeroes a staged API key, returning a fresh Uint8Array for immediate `Secrets` sealing. */
	take(person: PersonId, handle: string): { readonly keyHint: string; readonly secretBytes: Uint8Array } {
		const entry = this.#entries.get(handle);
		if (!entry || entry.person !== person) {
			throw invalid("args", "portainer: staged API key expired or belongs to another person", {
				message: messages.message("staleHandle"),
			});
		}
		const copy = new Uint8Array(entry.secretBytes.byteLength);
		copy.set(entry.secretBytes);
		const { keyHint } = entry;
		this.#remove(handle);
		return { keyHint, secretBytes: copy };
	}

	drop(person: PersonId, handle: string): boolean {
		const entry = this.#entries.get(handle);
		if (!entry || entry.person !== person) return false;
		this.#remove(handle);
		return true;
	}

	close(): void {
		for (const handle of [...this.#entries.keys()]) {
			this.#remove(handle);
		}
	}

	#remove(handle: string): void {
		const entry = this.#entries.get(handle);
		if (!entry) return;
		clearTimeout(entry.timer);
		entry.secretBytes.fill(0);
		this.#entries.delete(handle);
		const set = this.#byPerson.get(entry.person);
		if (set) {
			set.delete(handle);
			if (set.size === 0) {
				this.#byPerson.delete(entry.person);
			}
		}
	}
}
