import { buildRoundedOrthogonalPath, type SystemMapRect } from "./layout.ts";

type Size = { width: number; height: number };
const margin = 8;
const gap = 30;

function overlap(a: SystemMapRect, b: SystemMapRect) {
	return (
		Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + 5) *
		Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + 5)
	);
}

/** Work in screen pixels: notes and their pins stay legible independently of map zoom. */
export function placeNote(
	card: SystemMapRect,
	size: Size,
	view: Size,
	obstacles: SystemMapRect[],
	notes: SystemMapRect[],
	pair = false,
) {
	const { width: w, height: h } = size;
	const cx = card.x + card.w / 2;
	const cy = card.y + card.h / 2;
	const clamp = (x: number, max: number) => Math.max(margin, Math.min(x, max - margin));
	const obstruction = (box: SystemMapRect) =>
		notes.reduce((s, n) => s + overlap(box, n) * 100, 0) + obstacles.reduce((s, r) => s + overlap(box, r), 0);
	// Keep space for the second note even when the first consumes its entire half.
	const centre = view.width / 2;
	const preferred = !pair
		? cx - w / 2
		: cx < centre
			? Math.min(cx - w / 2, centre - margin / 2 - w)
			: Math.max(cx - w / 2, centre + margin / 2);
	const candidates = [];
	for (const vertical of [true, false]) {
		for (const sign of [1, -1]) {
			// If the preferred slot is occupied, try either side of the neighbouring note.
			const offsets = vertical
				? [preferred, ...notes.flatMap((n) => [n.x - w - margin, n.x + n.w + margin])]
				: [cy - h / 2, ...notes.flatMap((n) => [n.y - h - margin, n.y + n.h + margin])];
			for (const offset of offsets) {
				const x = clamp(vertical ? offset : cx + sign * (card.w / 2 + gap) - (sign === 1 ? 0 : w), view.width - w);
				const y = clamp(
					!vertical ? offset : cy + sign * (card.h / 2 + gap) - (sign === 1 ? 0 : h),
					view.height - h,
				);
				const pin = { x: vertical ? cx : cx + (sign * card.w) / 2, y: vertical ? cy + (sign * card.h) / 2 : cy };
				const tip = {
					x: vertical ? x + clamp(cx - x, w) : x + (sign === 1 ? 0 : w),
					y: vertical ? y + (sign === 1 ? 0 : h) : y + clamp(cy - y, h),
				};
				const distance = sign * (vertical ? tip.y - pin.y : tip.x - pin.x);
				const box = { x, y, w, h };
				const score =
					(distance < 12 ? 1e6 : Math.max(0, gap - distance) * 2) +
					obstruction(box) +
					Math.hypot(x + w / 2 - cx, y + h / 2 - cy);
				candidates.push({ score, box, vertical, pin, tip });
			}
		}
	}
	const { box, vertical, pin, tip } = candidates.sort((a, b) => a.score - b.score)[0]!;
	// In a narrow column a note above a middle card can hide the row before it.
	// Use a free outer margin instead, but only with a clear route to the card.
	if (obstruction(box) > 0) {
		const left = cx < view.width / 2;
		const gutter = left ? margin : view.width - margin;
		const start = { x: left ? card.x : card.x + card.w, y: cy };
		const rail = { x: Math.min(gutter, start.x), y: cy, w: Math.abs(start.x - gutter), h: 0 };
		if (
			rail.w >= 20 &&
			!obstacles.some((r) => overlap(rail, r) > 0 && (left ? r.x < card.x - 1 : r.x + r.w > card.x + card.w + 1))
		) {
			for (const top of [cy < view.height / 2, cy >= view.height / 2]) {
				const dock = {
					x: left ? margin + 16 : view.width - w - margin - 16,
					y: top ? margin : view.height - h - margin,
					w,
					h,
				};
				const end = { x: left ? dock.x : dock.x + w, y: dock.y + h / 2 };
				const lane = { x: gutter, y: Math.min(start.y, end.y), w: 0, h: Math.abs(start.y - end.y) };
				if (
					dock.x < margin ||
					dock.x + w > view.width - margin ||
					lane.h < 20 ||
					obstruction(dock) ||
					obstruction(lane)
				)
					continue;
				return {
					box: dock,
					pin: start,
					path: buildRoundedOrthogonalPath([start, { x: gutter, y: cy }, { x: gutter, y: end.y }, end], 6),
				};
			}
		}
	}
	const mx = (pin.x + tip.x) / 2,
		my = (pin.y + tip.y) / 2;
	const elbows = vertical
		? [
				{ x: pin.x, y: my },
				{ x: tip.x, y: my },
			]
		: [
				{ x: mx, y: pin.y },
				{ x: mx, y: tip.y },
			];
	return { box, pin, path: buildRoundedOrthogonalPath([pin, ...elbows, tip], 5) };
}
