declare module "wawoff2" {
	/** Decode a WOFF2 font to its raw OpenType bytes. */
	export function decompress(bytes: Uint8Array): Promise<Uint8Array>;
}
