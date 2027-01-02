import { arr, bool, int, lit, nul, num, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { FONT_FAMILIES, FONT_ID, FONT_WEIGHTS, fontSelection } from "./codec/font-types.ts";
import {
	formats,
	MAX_EDGE,
	MAX_FRAMES,
	MAX_INPUT,
	MAX_JPEG_PIXELS,
	MAX_OUTPUT,
	MAX_PIXELS,
	MAX_SVG,
} from "./codec/limits.ts";
import { FontDeclarations } from "./workspace-fonts.ts";

export const HELP_TOOL = "rcarmo__images__tools__help";
export const PROCESS_TOOL = "rcarmo__images__tools__process";
export const imageActions = [
	"info",
	"metadata",
	"resize",
	"crop",
	"convert",
	"optimize",
	"trim",
	"rotate",
	"flip",
	"blur",
	"sharpen",
	"composite",
	"greyscale",
	"modulate",
	"contrast",
	"gamma",
	"tint",
	"normalize",
	"negate",
	"clahe",
	"threshold",
	"median",
	"extend",
	"extract_channel",
	"remove_alpha",
	"unflatten",
	"text",
	"svg_render",
	"affine",
	"frames",
	"spritesheet_to_gif",
] as const;
export type ImageAction = (typeof imageActions)[number];
const aliases = ["grayscale", "normalise"] as const;
const path = str({ min: 1, max: 4096 });
const edge = int({ min: 1, max: MAX_EDGE });
const offset = int({ min: 0, max: MAX_EDGE - 1 });
const delay = int({ min: 10, max: 655_350 });
const colour = str({ pattern: "^#[0-9A-Fa-f]{6}$(?![\\s\\S])" });
export const ProcessInput = obj({
	action: oneOf(...imageActions, ...aliases),
	input: path,
	fonts: FontDeclarations,
	output: opt(path),
	format: opt(oneOf(...formats)),
	overwrite: opt(bool()),
	quality: opt(int({ min: 1, max: 100 })),
	width: opt(edge),
	height: opt(edge),
	fit: opt(oneOf("cover", "contain", "fill", "inside", "outside")),
	left: opt(offset),
	top: opt(offset),
	angle: opt(int({ min: -360, max: 360 })),
	sigma: opt(num({ min: 0.1, max: 20 })),
	overlay: opt(path),
	gravity: opt(oneOf("center", "north", "south", "east", "west", "northeast", "northwest", "southeast", "southwest")),
	preserve_transparency: opt(bool()),
	animated: opt(bool()),
	delay: opt(union([delay, arr(delay, { min: 1, max: MAX_FRAMES })])),
	loop: opt(int({ min: 0, max: 65534 })),
	frame_count: opt(int({ min: 2, max: MAX_FRAMES })),
	direction: opt(oneOf("horizontal", "vertical")),
	brightness: opt(num({ min: 0, max: 10 })),
	saturation: opt(num({ min: 0, max: 10 })),
	hue: opt(int({ min: -360, max: 360 })),
	gamma: opt(num({ min: 1, max: 3 })),
	contrast: opt(num({ min: 0, max: 10 })),
	tint_color: opt(colour),
	clahe_width: opt(int({ min: 1, max: 32 })),
	clahe_height: opt(int({ min: 1, max: 32 })),
	threshold_value: opt(int({ min: 0, max: 255 })),
	median_size: opt(int({ min: 1, max: 99 })),
	extend_top: opt(offset),
	extend_bottom: opt(offset),
	extend_left: opt(offset),
	extend_right: opt(offset),
	extend_background: opt(str({ pattern: "^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$(?![\\s\\S])" })),
	channel: opt(int({ min: 0, max: 3 })),
	text: opt(str({ min: 1, max: 512 })),
	text_color: opt(colour),
	text_family: opt(oneOf(...FONT_FAMILIES)),
	text_weight: opt(oneOf(...FONT_WEIGHTS)),
	text_font_id: opt(str({ min: 1, max: 32, pattern: FONT_ID })),
	text_size: opt(int({ min: 8, max: 200 })),
	density: opt(int({ min: 1, max: 1200 })),
	affine_matrix: opt(arr(num({ min: -16, max: 16 }), { min: 4, max: 4 })),
	strip_metadata: opt(bool()),
});
export type ImageProcessParams = Static<typeof ProcessInput>;
type Field = Exclude<keyof ImageProcessParams, "action" | "input" | "fonts">;
type Descriptor = { group: string; fields?: readonly Field[]; required?: readonly Field[]; note: string };
const descriptors = {
	info: {
		group: "Inspect",
		note: "Inspect dimensions, pages, colour, density, alpha and profile presence without writing.",
	},
	metadata: {
		group: "Inspect",
		note: "Inspect first-page metadata and page count. Raw profile bytes are never returned.",
	},
	resize: {
		group: "Geometry",
		fields: ["width", "height", "fit"],
		note: "Specify one or both edges. Inside fits without enlargement; cover crops, contain pads black, fill stretches, outside retains aspect.",
	},
	crop: {
		group: "Geometry",
		fields: ["left", "top"],
		required: ["width", "height"],
		note: "Crop a rectangle within the source. Left and top default to zero.",
	},
	rotate: {
		group: "Geometry",
		fields: ["angle"],
		note: "Rotate in degrees with a transparent background. Default: 90.",
	},
	flip: { group: "Geometry", note: "Flip both axes." },
	trim: { group: "Geometry", note: "Trim the background border." },
	extend: {
		group: "Geometry",
		fields: ["extend_top", "extend_bottom", "extend_left", "extend_right", "extend_background"],
		note: "Add padding to the requested sides; the border defaults to transparent.",
	},
	affine: {
		group: "Geometry",
		required: ["affine_matrix"],
		note: "Transform with an invertible four-value matrix, using its tight viewport.",
	},
	convert: { group: "Output", note: "Re-encode in the chosen format." },
	optimize: { group: "Output", note: "Re-encode with the chosen quality. The result may be larger." },
	svg_render: {
		group: "Output",
		fields: ["width", "height", "density"],
		note: "Rasterise a supported SVG using Inter. Fit preserves aspect ratio; nominal density defaults to 72 DPI.",
	},
	composite: {
		group: "Layers",
		fields: ["gravity"],
		required: ["overlay"],
		note: "Composite the first overlay frame. It must fit the source. Default gravity: southeast.",
	},
	text: {
		group: "Layers",
		fields: ["text_size", "text_color", "gravity", "text_family", "text_weight", "text_font_id"],
		required: ["text"],
		note: "Place an Inter text label using resvg. Set text_family/text_weight for a bundled face, or text_font_id for one declared workspace face. Default: Inter Regular, 24 px, white, southeast.",
	},
	extract_channel: {
		group: "Layers",
		fields: ["channel"],
		note: "Extract channel 0 red, 1 green, 2 blue or 3 alpha to a still file. Default: red.",
	},
	remove_alpha: { group: "Layers", note: "Disable alpha." },
	unflatten: { group: "Layers", note: "Make white transparent." },
	greyscale: { group: "Colour", note: "Convert to grey using linear luminance." },
	modulate: {
		group: "Colour",
		fields: ["brightness", "saturation", "hue"],
		note: "Adjust Lab brightness, saturation and hue. Defaults: 1, 1 and 0 degrees.",
	},
	contrast: { group: "Colour", fields: ["contrast"], note: "Apply linear RGB contrast. Default: 1.5." },
	gamma: { group: "Colour", fields: ["gamma"], note: "Apply PiClaw’s two-pass RGB gamma correction. Default: 2.2." },
	tint: { group: "Colour", fields: ["tint_color"], note: "Tint in Lab. Default: #FF8800." },
	normalize: { group: "Colour", note: "Normalise luminance by percentile." },
	negate: { group: "Colour", note: "Negate colour values." },
	clahe: {
		group: "Colour",
		fields: ["clahe_width", "clahe_height"],
		note: "Apply adaptive histogram equalisation. Default tile size: 3 × 3.",
	},
	threshold: {
		group: "Colour",
		fields: ["threshold_value"],
		note: "Apply a threshold to luminance and alpha. Default: 128.",
	},
	blur: { group: "Filters", fields: ["sigma"], note: "Apply Gaussian blur. Default sigma: 3." },
	sharpen: { group: "Filters", fields: ["sigma"], note: "Apply unsharp masking. Default sigma: 1." },
	median: {
		group: "Filters",
		fields: ["median_size"],
		note: "Apply the full odd-sized median window, 1–99. Cost grows with image pixels × window area and can hit the shared native time limit. Default: 3; resize or crop the image or use a smaller window before retrying.",
	},
	frames: {
		group: "Animation",
		fields: ["output", "strip_metadata"],
		note: "Write coalesced PNG frames into a new directory. Still input reports one frame without writing.",
	},
	spritesheet_to_gif: {
		group: "Animation",
		fields: ["output", "overwrite", "direction", "frame_count", "width", "height", "delay", "loop"],
		note: "Split the first page into 2–64 frames. Specify a count or the strip-axis frame edge; defaults to horizontal, 100 ms delay and infinite looping.",
	},
} satisfies Record<ImageAction, Descriptor>;
const outputFields = [
	"output",
	"format",
	"overwrite",
	"quality",
	"preserve_transparency",
	"animated",
	"strip_metadata",
] as const;
export function actionFields(action: ImageAction) {
	const { group, fields = [], required = [], note }: Descriptor = descriptors[action];
	const common = group === "Inspect" || group === "Animation" ? [] : outputFields;
	return { group, note, required, fields: [...common, ...fields, ...required] };
}
export function normaliseOperation(input: ImageProcessParams): ImageProcessParams & { action: ImageAction } {
	const action =
		input.action === "grayscale" ? "greyscale" : input.action === "normalise" ? "normalize" : input.action;
	const { fields, required } = actionFields(action);
	const allowed = new Set<string>(["action", "input", "fonts", ...fields]);
	for (const key of Object.keys(input)) if (!allowed.has(key)) throw Error(`${action} does not accept ${key}.`);
	for (const key of required) if (input[key] === undefined) throw Error(`${action} requires ${key}.`);
	if (input.overwrite && !input.output) throw Error("Replacing a file requires an explicit output path.");
	if (action === "resize" && !input.width && !input.height) throw Error("Resize requires width or height.");
	if (action === "median" && input.median_size !== undefined && input.median_size % 2 !== 1)
		throw Error("Median size must be odd.");
	if (action === "text") {
		if (!input.text?.trim()) throw Error("Text must contain visible characters.");
		fontSelection({ family: input.text_family, weight: input.text_weight, fontId: input.text_font_id });
	}
	if (action === "affine") {
		const [a, b, c, d] = input.affine_matrix!;
		if (a! * d! === b! * c!) throw Error("Affine matrix must be invertible.");
	}
	if (action === "spritesheet_to_gif") {
		const vertical = input.direction === "vertical";
		if (vertical ? input.width : input.height)
			throw Error(`Use ${vertical ? "height" : "width"} for the frame edge in this direction.`);
		if (!input.frame_count && !(vertical ? input.height : input.width))
			throw Error("Specify a frame count or frame edge.");
	}
	return { ...input, action };
}
const summary = obj({
	width: edge,
	height: edge,
	channels: int({ min: 0, max: 64 }),
	hasAlpha: bool(),
	space: str({ max: 40 }),
	density: int({ min: 0, max: 2147483647 }),
	orientation: int({ min: 0, max: 32 }),
	depth: int({ min: 0, max: 128 }),
	hasProfile: bool(),
	isProgressive: bool(),
	icc: union([str({ max: 64 }), nul()]),
	exif: union([str({ max: 64 }), nul()]),
	xmp: union([str({ max: 64 }), nul()]),
	chromaSubsampling: opt(str({ max: 64 })),
});
export const ProcessResult = union([
	obj({
		kind: lit("inspection"),
		action: oneOf("info", "metadata"),
		input: path,
		format: oneOf(...formats, "svg"),
		pages: int({ min: 1, max: MAX_FRAMES }),
		bytes: int({ min: 1, max: MAX_INPUT }),
		metadata: summary,
	}),
	obj({
		kind: lit("image"),
		action: oneOf(...imageActions),
		input: path,
		output: path,
		format: oneOf(...formats),
		mimeType: str({ max: 32 }),
		width: edge,
		height: edge,
		frames: int({ min: 1, max: MAX_FRAMES }),
		bytes: int({ min: 1, max: MAX_OUTPUT }),
		originalSize: int({ min: 1, max: MAX_INPUT }),
		savings: int({ min: 0, max: MAX_INPUT }),
		delay: opt(arr(delay, { max: MAX_FRAMES })),
		loop: opt(int({ min: 0, max: 65534 })),
	}),
	obj({
		kind: lit("frames"),
		action: lit("frames"),
		input: path,
		outputDir: opt(path),
		frameCount: int({ min: 1, max: MAX_FRAMES }),
	}),
]);
export type ImageProcessResult = Static<typeof ProcessResult>;
export const limits = {
	maxInputBytes: MAX_INPUT,
	maxSvgBytes: MAX_SVG,
	maxOutputBytes: MAX_OUTPUT,
	maxEdge: MAX_EDGE,
	maxPixels: MAX_PIXELS,
	maxPrimaryJpegPixels: MAX_JPEG_PIXELS,
	maxFrames: MAX_FRAMES,
};
