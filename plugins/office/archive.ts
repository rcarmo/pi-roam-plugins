import { unzipSync } from "fflate";

// Check the central directory before allocating output. Callers using a third-party
// renderer ask for no entries; metadata readers only need the two property files.
export function readPackage(bytes: Uint8Array, mode: "all" | "metadata" | "check") {
	let remaining = 128 * 1024 * 1024;
	let entries = 0;
	return unzipSync(bytes, {
		filter({ name, originalSize, size, compression }) {
			if (++entries > 4096) throw new Error("Office archive exceeds 4096 entries.");
			if (!Number.isSafeInteger(originalSize) || originalSize < 0 || (compression === 0 && size !== originalSize)) {
				throw new Error("Invalid Office archive entry size.");
			}
			remaining -= originalSize;
			if (originalSize > 32 * 1024 * 1024 || remaining < 0) {
				throw new Error("Office archive exceeds the expanded size limit (32 MiB per file, 128 MiB total).");
			}
			return (
				mode === "all" || (mode === "metadata" && (name === "docProps/core.xml" || name === "docProps/app.xml"))
			);
		},
	});
}
