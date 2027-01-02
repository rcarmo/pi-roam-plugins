import { type Args, choice, integer, nil, number, object, type PrimitiveSpec, type Rule } from "./spec.ts";

const radius = integer(1, 5);
const sigma = number(0.3, 2);
const window = { width: integer(3, 9), height: integer(3, 9) };
const percentage = number(0, 100);
const angle = number(-180, 180);
const kernel = { radius, sigma };
const smallKernel = { radius: 2, sigma: 1 };
const light = { azimuth: angle, elevation: number(1, 89) };
const topLeftLight = { azimuth: 30, elevation: 45 };
const workload = "The active frame and filter settings must fit the per-operation work budget.";
const opaque = `${workload} Requires an opaque frame; a redundant alpha channel is removed before filtering.`;
const stochastic = `${workload} This filter is stochastic; no seed or reproducible pixels are promised.`;

function filter(
	name: string,
	description: string,
	properties: Record<string, Rule>,
	example: Args,
	restrictions = workload,
	status: PrimitiveSpec["status"] = "direct",
): PrimitiveSpec {
	return {
		id: `image.${name}`,
		effect: "mutate",
		status,
		args: object(properties),
		result: nil,
		description,
		example,
		restrictions,
	};
}

export const filtersSpecs: readonly PrimitiveSpec[] = [
	filter("adaptiveBlur", "Blur smoothly varying areas more than edges.", kernel, smallKernel, opaque, "adapted"),
	filter("adaptiveSharpen", "Sharpen edges more than smoothly varying areas.", kernel, smallKernel, opaque, "adapted"),
	filter(
		"adaptiveThreshold",
		"Threshold RGB against each pixel's local neighbourhood, with a bias percentage.",
		{ ...window, bias: number(-20, 20) },
		{ width: 5, height: 5, bias: 0 },
	),
	filter(
		"addNoise",
		"Add noise to RGB channels with the given attenuation factor.",
		{ type: choice("Uniform", "Gaussian", "Impulse"), attenuate: number(0.1, 2) },
		{ type: "Gaussian", attenuate: 1 },
		stochastic,
	),
	filter(
		"bilateralBlur",
		"Smooth alike colours within a neighbourhood while retaining edges.",
		{ ...window, intensitySigma: number(0.1, 10), spatialSigma: sigma },
		{ width: 5, height: 5, intensitySigma: 2, spatialSigma: 1 },
	),
	filter("blur", "Apply a separable blur with a fixed radius and sigma.", kernel, smallKernel),
	filter(
		"cannyEdge",
		"Detect edges with Canny thresholds expressed as percentages.",
		{ ...kernel, lower: percentage, upper: percentage },
		{ ...smallKernel, lower: 10, upper: 30 },
		`${workload} Lower threshold must be less than upper threshold.`,
	),
	filter("charcoal", "Render the active frame as a monochrome charcoal drawing.", kernel, smallKernel),
	filter(
		"clahe",
		"Equalise local contrast with bounded tile dimensions, bins and clip limit.",
		{ tileWidth: integer(8, 256), tileHeight: integer(8, 256), bins: integer(16, 128), clipLimit: number(1, 4) },
		{ tileWidth: 16, tileHeight: 16, bins: 64, clipLimit: 2 },
		`${workload} A tile cannot exceed the active frame.`,
	),
	filter("despeckle", "Reduce isolated speckles using the native despeckle filter.", {}, {}),
	filter("edge", "Highlight edges using the given kernel radius.", { radius }, { radius: 2 }, opaque, "adapted"),
	filter("emboss", "Emphasise edges in relief using the given radius and sigma.", kernel, smallKernel),
	filter(
		"gaussianBlur",
		"Apply a two-dimensional Gaussian kernel with the given radius and sigma.",
		kernel,
		smallKernel,
	),
	filter("kuwahara", "Smooth low-variance neighbourhoods while preserving boundaries.", kernel, smallKernel),
	filter(
		"meanShift",
		"Smooth regions by iteratively averaging nearby pixels of similar colour.",
		{ ...window, colorDistance: number(1, 30) },
		{ width: 3, height: 3, colorDistance: 10 },
	),
	filter(
		"medianFilter",
		"Replace samples with the median in a square neighbourhood.",
		{ size: integer(3, 9) },
		{ size: 3 },
		`${workload} Only odd window sizes are accepted. Cost grows with image pixels × window area; resize or crop the image or use a smaller window if the shared native time limit is reached.`,
	),
	filter("motionBlur", "Blur along the given angle in degrees.", { ...kernel, angle }, { ...smallKernel, angle: 45 }),
	filter("oilPaint", "Render an oil-paint effect with a bounded neighbourhood radius.", { radius }, { radius: 2 }),
	filter(
		"reduceNoise",
		"Suppress peaks in a square neighbourhood using the native nonpeak statistic.",
		{ size: integer(3, 9) },
		{ size: 3 },
		`${workload} Only odd window sizes are accepted.`,
	),
	filter(
		"rotationalBlur",
		"Blur around the image centre through the given angle in degrees.",
		{ angle: number(-30, 30) },
		{ angle: 15 },
	),
	filter(
		"selectiveBlur",
		"Blur only neighbourhood samples within the threshold percentage.",
		{ ...kernel, threshold: percentage },
		{ ...smallKernel, threshold: 20 },
	),
	filter("shade", "Shade colours as if lit from the given azimuth and elevation, in degrees.", light, topLeftLight),
	filter(
		"shadeGrayscale",
		"Create a grayscale relief with the given light azimuth and elevation, in degrees.",
		light,
		topLeftLight,
	),
	filter("sharpen", "Sharpen details with the given kernel radius and sigma.", kernel, smallKernel),
	filter(
		"sketch",
		"Render the active frame as a directional pencil sketch.",
		{ ...kernel, angle },
		{ ...smallKernel, angle: 45 },
		stochastic,
	),
	filter(
		"spread",
		"Randomly displace pixels within a radius using nearest-neighbour sampling.",
		{ radius },
		{ radius: 3 },
		stochastic,
	),
	filter(
		"unsharpMask",
		"Sharpen by subtracting a blur with bounded strength and a fractional threshold.",
		{ ...kernel, amount: number(0.1, 3), threshold: number(0, 0.5) },
		{ ...smallKernel, amount: 1, threshold: 0.05 },
	),
	filter(
		"vignette",
		"Soften the active frame's edges using an oval inset by offsets in pixels.",
		{ ...kernel, x: integer(0, 256), y: integer(0, 256) },
		{ ...smallKernel, x: 2, y: 2 },
		`${workload} Insets must leave a non-empty oval; the filter uses the active frame's existing background.`,
	),
	filter(
		"waveletDenoise",
		"Reduce noise in small details using a wavelet threshold percentage and softness fraction.",
		{ threshold: number(0.1, 25), softness: number(0, 1) },
		{ threshold: 5, softness: 0.2 },
	),
];
