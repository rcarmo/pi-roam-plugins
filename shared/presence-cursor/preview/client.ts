import { sampleCursorArc } from "../motion.ts";
export default function mount(presence: HTMLElement) {
	const pointer = presence.querySelector("b")!;
	const move = presence.querySelector("button")!;
	let right = false;
	move.onclick = () => {
		const [from, to] = right ? [78, 20] : [20, 78];
		const arc = sampleCursorArc({ x: from, y: 0 }, { x: to, y: 0 }, 30);
		for (const animation of pointer.getAnimations()) animation.cancel();
		if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
			pointer.animate(
				arc.map((p) => ({ left: `${p.x}%`, transform: `translateY(${p.y}px)` })),
				{ duration: 540 },
			);
		}
		pointer.style.left = `${to}%`;
		right = !right;
		move.textContent = right ? "Point to Browser" : "Point to Gateway";
	};
}
