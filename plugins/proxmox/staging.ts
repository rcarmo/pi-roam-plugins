// Per-person short-lived staging for Proxmox API token secrets on the server.
// Secrets never pass through `ClusterKind`'s make input or state; they are staged under a one-time
// `SecretHandle`, bound to the staging `PersonId`, and zeroed in memory when consumed, dropped, or expired.

import { randomBytes } from "node:crypto";
import { invalid, type PersonId } from "@earendil-works/pi-roam/v1";
import { maskProxmoxTokenHint, messages, parseProxmoxTokenInput } from "./contract.ts";

export const MAX_STAGED_TOKENS_PER_PERSON = 5;
export const STAGED_TOKEN_TTL_MS = 15 * 60_000;

export interface StagedProxmoxToken {
	readonly person: PersonId;
	readonly tokenId: string;
	readonly tokenHint: string;
	readonly secretBytes: Buffer;
}

interface InternalEntry extends StagedProxmoxToken {
	readonly handle: string;
	readonly timer: ReturnType<typeof setTimeout>;
}

export class ProxmoxSecretStaging {
	readonly #entries = new Map<string, InternalEntry>();
	readonly #byPerson = new Map<PersonId, Set<string>>();
	readonly #ttlMs: number;
	readonly #maxPerPerson: number;

	constructor(options?: { readonly ttlMs?: number; readonly maxPerPerson?: number }) {
		this.#ttlMs = options?.ttlMs ?? STAGED_TOKEN_TTL_MS;
		this.#maxPerPerson = options?.maxPerPerson ?? MAX_STAGED_TOKENS_PER_PERSON;
	}

	stage(
		person: PersonId,
		input: { readonly tokenId?: string; readonly secret: string },
	): { readonly tokenHandle: string; readonly tokenId: string; readonly tokenHint: string } {
		const parsed = parseProxmoxTokenInput(input.tokenId, input.secret);
		const personHandles = this.#byPerson.get(person);
		if ((personHandles?.size ?? 0) >= this.#maxPerPerson) {
			throw invalid("args", "proxmox: too many staged tokens", {
				message: messages.message("tooManyStaged"),
			});
		}

		const handle = randomBytes(24).toString("hex");
		const secretBytes = Buffer.from(parsed.secret, "utf8");
		const tokenHint = maskProxmoxTokenHint(parsed.tokenId, parsed.secret);
		const timer = setTimeout(() => {
			this.#remove(handle);
		}, this.#ttlMs);
		timer.unref();

		this.#entries.set(handle, {
			handle,
			person,
			tokenId: parsed.tokenId,
			tokenHint,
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
			tokenHandle: handle,
			tokenId: parsed.tokenId,
			tokenHint,
		};
	}

	/** Reads a staged token without consuming it (for pre-make Test Connection). */
	peek(
		person: PersonId,
		handle: string,
	): { readonly tokenId: string; readonly tokenHint: string; readonly secret: string } {
		const entry = this.#entries.get(handle);
		if (!entry || entry.person !== person) {
			throw invalid("args", "proxmox: staged token expired or belongs to another person", {
				message: messages.message("staleHandle"),
			});
		}
		return {
			tokenId: entry.tokenId,
			tokenHint: entry.tokenHint,
			secret: entry.secretBytes.toString("utf8"),
		};
	}

	/** Consumes and zeroes a staged token, returning a fresh Uint8Array for immediate `Secrets.put` sealing. */
	take(
		person: PersonId,
		handle: string,
	): { readonly tokenId: string; readonly tokenHint: string; readonly secretBytes: Uint8Array } {
		const entry = this.#entries.get(handle);
		if (!entry || entry.person !== person) {
			throw invalid("args", "proxmox: staged token expired or belongs to another person", {
				message: messages.message("staleHandle"),
			});
		}
		const copy = new Uint8Array(entry.secretBytes.byteLength);
		copy.set(entry.secretBytes);
		const { tokenId, tokenHint } = entry;
		this.#remove(handle);
		return { tokenId, tokenHint, secretBytes: copy };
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
