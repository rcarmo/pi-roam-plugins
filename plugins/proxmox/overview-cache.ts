const OVERVIEW_CACHE_LIMIT = 128;

/** Retain only recent successful publications. Reads do not extend their lifetime. */
export function retainOverview<Key, Entry extends { readonly expiresAt: number }>(
	cache: Map<Key, Entry>,
	key: Key,
	entry: Entry,
	now: number,
): void {
	for (const [other, cached] of cache) {
		if (cached.expiresAt <= now) cache.delete(other);
	}
	// Replacing a key is a new publication; a plain Map.set would keep its old position.
	cache.delete(key);
	cache.set(key, entry);
	while (cache.size > OVERVIEW_CACHE_LIMIT) {
		const first = cache.keys().next();
		if (first.done) break;
		cache.delete(first.value);
	}
}
