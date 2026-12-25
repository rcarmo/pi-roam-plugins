import { imageSize } from "image-size";

// Check the signature before asking image-size to parse an untrusted header. Never
// pass HTML, SVG or arbitrary content to a browser as an image.
export const rasterTypes = new Map([
	["image/jpeg", "jpg"],
	["image/png", "png"],
	["image/webp", "webp"],
]);
export function rasterInfo(bytes: Uint8Array) {
	const header = String.fromCharCode(...bytes.subarray(0, 12));
	const mime = header.startsWith("\x89PNG\r\n\x1a\n")
		? "image/png"
		: header.startsWith("\xff\xd8\xff")
			? "image/jpeg"
			: header.startsWith("RIFF") && header.endsWith("WEBP")
				? "image/webp"
				: undefined;
	if (!mime) return;
	try {
		const { type, width, height, orientation } = imageSize(bytes);
		if (
			type !== rasterTypes.get(mime) ||
			width <= 0 ||
			height <= 0 ||
			width > 8192 ||
			height > 8192 ||
			width * height > 12_000_000
		)
			return;
		if (type === "png" || type === "webp") {
			const marker = type === "png" ? "acTL" : "ANIM";
			for (let i = bytes.indexOf(marker.charCodeAt(0)); i !== -1; i = bytes.indexOf(marker.charCodeAt(0), i + 1)) {
				if (
					bytes[i + 1] === marker.charCodeAt(1) &&
					bytes[i + 2] === marker.charCodeAt(2) &&
					bytes[i + 3] === marker.charCodeAt(3)
				)
					return;
			}
		}
		return { mime, orientation };
	} catch {
		return;
	}
}

export function rasterMime(bytes: Uint8Array) {
	return rasterInfo(bytes)?.mime;
}
