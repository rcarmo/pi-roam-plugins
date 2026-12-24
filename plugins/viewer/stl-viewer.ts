// Single-VBO WebGL2 CAD viewport (with 2D `<canvas>` painter's-algorithm fallback)
// for STL, STEP/IGES, glTF/GLB, OBJ, and PLY models. Supports smooth surface normals,
// per-part CAD RGB colours, barycentric wireframe, post-paint self-clocked turntable
// rotation, and live Pi Roam theme palette sync.

import type { ParsedCadMesh } from "./cad-parsers.ts";

export interface CadViewportHandle {
	setVisible(visible: boolean): void;
	setWireframe(wireframe: boolean): void;
	setAutoSpin(spin: boolean): void;
	resetCamera(): void;
	dispose(): void;
}

const SPIN_REST_MS = 45;
const SPIN_RAD_PER_SEC = 0.3;

export function formatCadDimension(n: number): string {
	if (!Number.isFinite(n)) return "0";
	const abs = Math.abs(n);
	if (abs >= 100) return Math.round(n).toString();
	if (abs >= 10) return n.toFixed(1).replace(/\.0$/, "");
	return n.toFixed(2).replace(/\.?0+$/, "");
}

export function formatCadCount(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 10_000) return `${Math.round(n / 1000)}k`;
	return String(n);
}

export function formatCadSummary(mesh: ParsedCadMesh): string {
	const solidPart =
		mesh.solids && mesh.solids > 0 ? `${mesh.solids} ${mesh.solids === 1 ? "solid" : "solids"} · ` : "";
	const [dx, dy, dz] = mesh.size;
	return `${solidPart}${formatCadCount(mesh.triangles)} tris · ${formatCadDimension(dx)}×${formatCadDimension(dy)}×${formatCadDimension(dz)}`;
}

function parseCssRgb(raw: string, fallback: readonly [number, number, number]): [number, number, number] {
	const s = raw.trim();
	if (s.startsWith("#")) {
		const hex = s.slice(1);
		if (hex.length === 3) {
			return [
				Number.parseInt(hex[0]! + hex[0]!, 16) / 255,
				Number.parseInt(hex[1]! + hex[1]!, 16) / 255,
				Number.parseInt(hex[2]! + hex[2]!, 16) / 255,
			];
		}
		if (hex.length >= 6) {
			return [
				Number.parseInt(hex.slice(0, 2), 16) / 255,
				Number.parseInt(hex.slice(2, 4), 16) / 255,
				Number.parseInt(hex.slice(4, 6), 16) / 255,
			];
		}
	}
	const rgbMatch = s.match(/rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/i);
	if (rgbMatch) {
		return [Number(rgbMatch[1]) / 255, Number(rgbMatch[2]) / 255, Number(rgbMatch[3]) / 255];
	}
	return [fallback[0], fallback[1], fallback[2]];
}

function resolveProbeRgb(
	hostEl: HTMLElement,
	cssExpr: string,
	fallbackHex: string,
	fallbackRgb: readonly [number, number, number],
): { readonly css: string; readonly rgb: [number, number, number] } {
	const doc = hostEl.ownerDocument;
	if (!doc?.body || typeof getComputedStyle !== "function") {
		return { css: fallbackHex, rgb: [fallbackRgb[0], fallbackRgb[1], fallbackRgb[2]] };
	}
	const probe = doc.createElement("span");
	probe.style.position = "absolute";
	probe.style.visibility = "hidden";
	probe.style.pointerEvents = "none";
	probe.style.color = cssExpr;
	hostEl.appendChild(probe);
	const resolved = getComputedStyle(probe).color.trim();
	probe.remove();
	if (!resolved || resolved === cssExpr) {
		return { css: fallbackHex, rgb: [fallbackRgb[0], fallbackRgb[1], fallbackRgb[2]] };
	}
	return { css: resolved, rgb: parseCssRgb(resolved, fallbackRgb) };
}

function readCadPalette(stage: HTMLElement) {
	const isDark =
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-color-scheme: dark)").matches;
	const bg = resolveProbeRgb(
		stage,
		"var(--semantic-color-background-primary, var(--semantic-color-background-surface))",
		isDark ? "#16181F" : "#F7F7F5",
		isDark ? [0.086, 0.094, 0.122] : [0.969, 0.969, 0.961],
	);
	const accent = resolveProbeRgb(
		stage,
		"var(--semantic-color-accent-primary, var(--semantic-color-text-link))",
		isDark ? "#4D9ABF" : "#3683AA",
		isDark ? [0.302, 0.604, 0.749] : [0.212, 0.514, 0.667],
	);
	const grid = resolveProbeRgb(
		stage,
		"var(--semantic-color-border-primary, var(--semantic-color-border-secondary))",
		isDark ? "#2B3240" : "#D4D7DF",
		isDark ? [0.169, 0.196, 0.251] : [0.831, 0.843, 0.875],
	);
	return {
		bgCss: bg.css,
		accentCss: accent.css,
		bg: bg.rgb,
		accent: accent.rgb,
		grid: grid.rgb,
	};
}

function buildGridVertices(): Float32Array {
	const divisions = 16;
	const half = 2.0;
	const step = (half * 2) / divisions;
	const lines = new Float32Array((divisions + 1) * 4 * 3);
	let p = 0;
	for (let i = 0; i <= divisions; i++) {
		const k = -half + i * step;
		lines[p++] = k;
		lines[p++] = 0;
		lines[p++] = -half;
		lines[p++] = k;
		lines[p++] = 0;
		lines[p++] = half;

		lines[p++] = -half;
		lines[p++] = 0;
		lines[p++] = k;
		lines[p++] = half;
		lines[p++] = 0;
		lines[p++] = k;
	}
	return lines;
}

function setPerspective(out: Float32Array, fovRad: number, aspect: number, near: number, far: number): void {
	const f = 1.0 / Math.tan(fovRad * 0.5);
	const nf = 1.0 / (near - far);
	out.fill(0);
	out[0] = f / aspect;
	out[5] = f;
	out[10] = (far + near) * nf;
	out[11] = -1;
	out[14] = 2 * far * near * nf;
}

function setLookAt(out: Float32Array, ex: number, ey: number, ez: number, tx: number, ty: number, tz: number): void {
	let zx = ex - tx;
	let zy = ey - ty;
	let zz = ez - tz;
	const len = 1 / (Math.hypot(zx, zy, zz) || 1);
	zx *= len;
	zy *= len;
	zz *= len;

	let xx = zz;
	const xy = 0;
	let xz = -zx;
	const xMag = Math.hypot(xx, xy, xz);
	if (xMag < 1e-5) {
		xx = 1;
		xz = 0;
	} else {
		xx /= xMag;
		xz /= xMag;
	}

	const yx = zy * xz - zz * xy;
	const yy = zz * xx - zx * xz;
	const yz = zx * xy - zy * xx;

	out[0] = xx;
	out[1] = yx;
	out[2] = zx;
	out[3] = 0;
	out[4] = xy;
	out[5] = yy;
	out[6] = zy;
	out[7] = 0;
	out[8] = xz;
	out[9] = yz;
	out[10] = zz;
	out[11] = 0;
	out[12] = -(xx * ex + xy * ey + xz * ez);
	out[13] = -(yx * ex + yy * ey + yz * ez);
	out[14] = -(zx * ex + zy * ey + zz * ez);
	out[15] = 1;
}

function multiplyMat4(out: Float32Array, a: Float32Array, b: Float32Array): void {
	for (let col = 0; col < 4; col++) {
		const c = col * 4;
		const b0 = b[c]!;
		const b1 = b[c + 1]!;
		const b2 = b[c + 2]!;
		const b3 = b[c + 3]!;
		out[c] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3;
		out[c + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3;
		out[c + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3;
		out[c + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3;
	}
}

function compileProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
	const vs = gl.createShader(gl.VERTEX_SHADER);
	const fs = gl.createShader(gl.FRAGMENT_SHADER);
	if (!vs || !fs) return null;
	gl.shaderSource(vs, vsSrc);
	gl.compileShader(vs);
	gl.shaderSource(fs, fsSrc);
	gl.compileShader(fs);
	if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS) || !gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
		gl.deleteShader(vs);
		gl.deleteShader(fs);
		return null;
	}
	const prog = gl.createProgram();
	if (!prog) return null;
	gl.attachShader(prog, vs);
	gl.attachShader(prog, fs);
	gl.linkProgram(prog);
	gl.deleteShader(vs);
	gl.deleteShader(fs);
	if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
		gl.deleteProgram(prog);
		return null;
	}
	return prog;
}

export function mountCadViewport(stage: HTMLElement, parsed: ParsedCadMesh): CadViewportHandle {
	return tryMountWebGL(stage, parsed) ?? mountCanvas2DFallback(stage, parsed);
}

function tryMountWebGL(stage: HTMLElement, parsed: ParsedCadMesh): CadViewportHandle | null {
	const doc = stage.ownerDocument;
	const canvas = doc.createElement("canvas");
	canvas.className = "rcarmo-viewer-cad-canvas";
	const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
	const isFirefox = /Firefox\//i.test(ua);
	let gl: WebGL2RenderingContext | null = null;
	try {
		gl = canvas.getContext("webgl2", {
			alpha: false,
			depth: true,
			stencil: false,
			antialias: !isFirefox,
			powerPreference: "low-power",
			preserveDrawingBuffer: false,
		});
	} catch {
		gl = null;
	}
	if (!gl) return null;

	const dbg = gl.getExtension("WEBGL_debug_renderer_info");
	const rendererName = String(
		(dbg && gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || "",
	);
	const softwareGL = isFirefox || /llvmpipe|SwiftShader|Software|Basic Render/i.test(rendererName);

	const solidProg = compileProgram(
		gl,
		`#version 300 es
		layout(location = 0) in vec3 aPos;
		layout(location = 1) in vec3 aNorm;
		layout(location = 2) in vec4 aColor;
		uniform mat4 uMVP;
		uniform vec3 uColor;
		out vec3 vPos;
		out vec3 vNorm;
		out vec3 vBaseColor;
		void main() {
			gl_Position = uMVP * vec4(aPos, 1.0);
			vPos = aPos;
			vNorm = aNorm;
			vBaseColor = mix(uColor, aColor.rgb, aColor.a);
		}`,
		`#version 300 es
		precision mediump float;
		in vec3 vPos;
		in vec3 vNorm;
		in vec3 vBaseColor;
		uniform vec3 uEyePos;
		out vec4 outColor;
		void main() {
			vec3 viewDir = normalize(uEyePos - vPos);
			float nLen = length(vNorm);
			vec3 n = nLen > 1e-5 ? (vNorm / nLen) : vec3(0.0, 1.0, 0.0);
			if (dot(n, viewDir) < 0.0) n = -n;
			float hemi = 0.5 + 0.5 * n.y;
			vec3 keyDir = vec3(0.557, 0.729, 0.398);
			vec3 rimDir = vec3(-0.621, 0.351, -0.701);
			float key = max(dot(n, keyDir), 0.0);
			float rim = max(dot(n, rimDir), 0.0);
			vec3 halfV = normalize(viewDir + keyDir);
			float spec = pow(max(dot(n, halfV), 0.0), 24.0) * 0.2;
			float lit = 0.24 + 0.24 * hemi + 0.52 * key + 0.18 * rim;
			outColor = vec4(vBaseColor * lit + vec3(spec), 1.0);
		}`,
	);

	const wireProg = compileProgram(
		gl,
		`#version 300 es
		layout(location = 0) in vec3 aPos;
		uniform mat4 uMVP;
		out vec3 vBary;
		void main() {
			gl_Position = uMVP * vec4(aPos, 1.0);
			int m = gl_VertexID % 3;
			vBary = vec3(m == 0 ? 1.0 : 0.0, m == 1 ? 1.0 : 0.0, m == 2 ? 1.0 : 0.0);
		}`,
		`#version 300 es
		precision mediump float;
		in vec3 vBary;
		uniform vec3 uColor;
		out vec4 outColor;
		void main() {
			vec3 d = fwidth(vBary);
			vec3 a3 = smoothstep(vec3(0.0), d * 1.35, vBary);
			float edge = 1.0 - min(min(a3.x, a3.y), a3.z);
			if (edge < 0.12) discard;
			outColor = vec4(uColor * (0.65 + 0.35 * edge), 1.0);
		}`,
	);

	const gridProg = compileProgram(
		gl,
		`#version 300 es
		layout(location = 0) in vec3 aPos;
		uniform mat4 uMVP;
		void main() { gl_Position = uMVP * vec4(aPos, 1.0); }`,
		`#version 300 es
		precision mediump float;
		uniform vec3 uColor;
		out vec4 outColor;
		void main() { outColor = vec4(uColor, 1.0); }`,
	);

	if (!solidProg || !wireProg || !gridProg) {
		if (solidProg) gl.deleteProgram(solidProg);
		if (wireProg) gl.deleteProgram(wireProg);
		if (gridProg) gl.deleteProgram(gridProg);
		return null;
	}

	stage.dataset.renderer = "webgl2";
	stage.prepend(canvas);

	const meshVao = gl.createVertexArray()!;
	const meshVbo = gl.createBuffer()!;
	let colorVbo: WebGLBuffer | undefined;
	gl.bindVertexArray(meshVao);
	gl.bindBuffer(gl.ARRAY_BUFFER, meshVbo);
	gl.bufferData(gl.ARRAY_BUFFER, parsed.vertices, gl.STATIC_DRAW);
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
	gl.enableVertexAttribArray(1);
	gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
	if (parsed.colors) {
		colorVbo = gl.createBuffer()!;
		gl.bindBuffer(gl.ARRAY_BUFFER, colorVbo);
		gl.bufferData(gl.ARRAY_BUFFER, parsed.colors, gl.STATIC_DRAW);
		gl.enableVertexAttribArray(2);
		gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 4, 0);
	} else {
		gl.disableVertexAttribArray(2);
		gl.vertexAttrib4f(2, 0, 0, 0, 0);
	}

	const gridVerts = buildGridVertices();
	const gridVao = gl.createVertexArray()!;
	const gridVbo = gl.createBuffer()!;
	gl.bindVertexArray(gridVao);
	gl.bindBuffer(gl.ARRAY_BUFFER, gridVbo);
	gl.bufferData(gl.ARRAY_BUFFER, gridVerts, gl.STATIC_DRAW);
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
	gl.bindVertexArray(null);

	const uSolidMVP = gl.getUniformLocation(solidProg, "uMVP");
	const uSolidColor = gl.getUniformLocation(solidProg, "uColor");
	const uSolidEye = gl.getUniformLocation(solidProg, "uEyePos");
	const uWireMVP = gl.getUniformLocation(wireProg, "uMVP");
	const uWireColor = gl.getUniformLocation(wireProg, "uColor");
	const uGridMVP = gl.getUniformLocation(gridProg, "uMVP");
	const uGridColor = gl.getUniformLocation(gridProg, "uColor");

	gl.enable(gl.DEPTH_TEST);
	gl.depthFunc(gl.LEQUAL);

	const homeTargetY = Math.max(0.15, parsed.normHeight * 0.5);
	let yaw = 0.72;
	let pitch = 0.42;
	let radius = 3.7;
	let targetX = 0;
	let targetY = homeTargetY;
	let targetZ = 0;
	let wireframe = false;
	let autoSpin = false;
	let paneVisible = true;
	let interacting = false;

	const proj = new Float32Array(16);
	const viewMat = new Float32Array(16);
	const mvp = new Float32Array(16);

	let rafId: number | undefined;
	let spinTimer: ReturnType<typeof setTimeout> | undefined;
	let settleTimer: ReturnType<typeof setTimeout> | undefined;
	let lastSpinTime = 0;
	let palette = readCadPalette(stage);

	const stopSpinTimer = () => {
		if (spinTimer !== undefined) {
			clearTimeout(spinTimer);
			spinTimer = undefined;
		}
	};

	const renderNow = () => {
		rafId = undefined;
		if (!paneVisible || doc.hidden) return;
		const rect = stage.getBoundingClientRect();
		const cssW = Math.max(1, Math.floor(rect.width) || 320);
		const cssH = Math.max(1, Math.floor(rect.height) || 240);

		const moving = interacting || autoSpin;
		const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
		let scale = softwareGL ? 1 : Math.min(dpr, 1.5);
		if (moving && softwareGL) {
			scale = Math.min(1, 640 / Math.max(cssW, cssH, 1));
		} else if (moving) {
			scale = 1;
		}
		const w = Math.max(1, Math.floor(cssW * scale));
		const h = Math.max(1, Math.floor(cssH * scale));
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
		}

		gl.viewport(0, 0, w, h);
		gl.clearColor(palette.bg[0], palette.bg[1], palette.bg[2], 1);
		gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

		const cosP = Math.cos(pitch);
		const sinP = Math.sin(pitch);
		const ex = targetX + Math.sin(yaw) * cosP * radius;
		const ey = targetY + sinP * radius;
		const ez = targetZ + Math.cos(yaw) * cosP * radius;

		setPerspective(proj, (42 * Math.PI) / 180, cssW / cssH, 0.02, 100);
		setLookAt(viewMat, ex, ey, ez, targetX, targetY, targetZ);
		multiplyMat4(mvp, proj, viewMat);

		const activateShader = gl.useProgram.bind(gl);
		activateShader(gridProg);
		gl.uniformMatrix4fv(uGridMVP, false, mvp);
		gl.uniform3fv(uGridColor, palette.grid);
		gl.bindVertexArray(gridVao);
		gl.drawArrays(gl.LINES, 0, gridVerts.length / 3);

		if (parsed.triangles > 0) {
			if (wireframe) {
				activateShader(wireProg);
				gl.uniformMatrix4fv(uWireMVP, false, mvp);
				gl.uniform3fv(uWireColor, palette.accent);
			} else {
				activateShader(solidProg);
				gl.uniformMatrix4fv(uSolidMVP, false, mvp);
				gl.uniform3fv(uSolidColor, palette.accent);
				gl.uniform3f(uSolidEye, ex, ey, ez);
			}
			gl.bindVertexArray(meshVao);
			gl.drawArrays(gl.TRIANGLES, 0, parsed.triangles * 3);
		}
		gl.bindVertexArray(null);

		stage.dataset.renderedFrames = String(Number(stage.dataset.renderedFrames ?? "0") + 1);

		if (autoSpin && paneVisible && !doc.hidden && spinTimer === undefined) {
			spinTimer = setTimeout(() => {
				spinTimer = undefined;
				if (!autoSpin || !paneVisible || doc.hidden) return;
				const now = performance.now();
				const dt = Math.min(0.08, Math.max(0, (now - lastSpinTime) / 1000));
				lastSpinTime = now;
				if (!interacting) yaw += dt * SPIN_RAD_PER_SEC;
				requestFrame();
			}, SPIN_REST_MS);
		}
	};

	const requestFrame = () => {
		if (rafId === undefined && paneVisible && !doc.hidden) {
			rafId = requestAnimationFrame(renderNow);
		}
	};

	const bumpInteraction = () => {
		interacting = true;
		if (settleTimer !== undefined) clearTimeout(settleTimer);
		settleTimer = setTimeout(() => {
			interacting = false;
			requestFrame();
		}, 140);
	};

	let activePointer: number | undefined;
	let panGesture = false;
	let lastX = 0;
	let lastY = 0;

	canvas.addEventListener("contextmenu", (e) => e.preventDefault());
	canvas.addEventListener("pointerdown", (e) => {
		if (activePointer !== undefined) return;
		activePointer = e.pointerId;
		panGesture = e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey;
		lastX = e.clientX;
		lastY = e.clientY;
		bumpInteraction();
		canvas.setPointerCapture?.(e.pointerId);
	});
	canvas.addEventListener("pointermove", (e) => {
		if (e.pointerId !== activePointer) return;
		const mx = e.clientX - lastX;
		const my = e.clientY - lastY;
		lastX = e.clientX;
		lastY = e.clientY;
		bumpInteraction();
		if (panGesture) {
			const panScale = radius * 0.0018;
			const rightX = Math.cos(yaw);
			const rightZ = -Math.sin(yaw);
			targetX -= mx * rightX * panScale;
			targetZ -= mx * rightZ * panScale;
			targetY += my * panScale;
		} else {
			yaw -= mx * 0.008;
			pitch = Math.max(-1.48, Math.min(1.48, pitch + my * 0.008));
		}
		requestFrame();
	});
	const endPointer = (e: PointerEvent) => {
		if (e.pointerId !== activePointer) return;
		activePointer = undefined;
	};
	canvas.addEventListener("pointerup", endPointer);
	canvas.addEventListener("pointercancel", endPointer);
	canvas.addEventListener(
		"wheel",
		(e) => {
			e.preventDefault();
			bumpInteraction();
			const factor = e.deltaY > 0 ? 1.09 : 0.91;
			radius = Math.max(0.4, Math.min(25, radius * factor));
			requestFrame();
		},
		{ passive: false },
	);

	const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(requestFrame) : undefined;
	resizeObserver?.observe(stage);

	const themeObserver =
		typeof MutationObserver !== "undefined"
			? new MutationObserver(() => {
					palette = readCadPalette(stage);
					requestFrame();
				})
			: undefined;
	if (doc.documentElement) {
		themeObserver?.observe(doc.documentElement, {
			attributes: true,
			attributeFilter: ["data-theme", "class", "style"],
		});
	}

	const onVisibility = () => {
		if (doc.hidden) {
			stopSpinTimer();
		} else if (paneVisible) {
			if (autoSpin) lastSpinTime = performance.now();
			requestFrame();
		}
	};
	doc.addEventListener("visibilitychange", onVisibility);

	requestFrame();

	return {
		setVisible(next: boolean) {
			paneVisible = next;
			if (!next) {
				stopSpinTimer();
				if (rafId !== undefined) {
					cancelAnimationFrame(rafId);
					rafId = undefined;
				}
			} else {
				if (autoSpin) lastSpinTime = performance.now();
				requestFrame();
			}
		},
		setWireframe(next: boolean) {
			wireframe = next;
			requestFrame();
		},
		setAutoSpin(next: boolean) {
			autoSpin = next;
			stopSpinTimer();
			if (autoSpin) lastSpinTime = performance.now();
			requestFrame();
		},
		resetCamera() {
			yaw = 0.72;
			pitch = 0.42;
			radius = 3.7;
			targetX = 0;
			targetY = homeTargetY;
			targetZ = 0;
			requestFrame();
		},
		dispose() {
			stopSpinTimer();
			if (settleTimer !== undefined) clearTimeout(settleTimer);
			if (rafId !== undefined) cancelAnimationFrame(rafId);
			doc.removeEventListener("visibilitychange", onVisibility);
			resizeObserver?.disconnect();
			themeObserver?.disconnect();
			gl.deleteBuffer(meshVbo);
			if (colorVbo) gl.deleteBuffer(colorVbo);
			gl.deleteVertexArray(meshVao);
			gl.deleteBuffer(gridVbo);
			gl.deleteVertexArray(gridVao);
			gl.deleteProgram(solidProg);
			gl.deleteProgram(wireProg);
			gl.deleteProgram(gridProg);
			canvas.remove();
		},
	};
}

function mountCanvas2DFallback(stage: HTMLElement, parsed: ParsedCadMesh): CadViewportHandle {
	const doc = stage.ownerDocument;
	stage.dataset.renderer = "canvas2d";
	const canvas = doc.createElement("canvas");
	canvas.className = "rcarmo-viewer-cad-canvas";
	stage.prepend(canvas);
	let ctx: CanvasRenderingContext2D | null = null;
	try {
		ctx = canvas.getContext("2d");
	} catch {
		ctx = null;
	}

	const homeTargetY = parsed.normHeight * 0.5;
	let yaw = 0.72;
	let pitch = 0.42;
	let zoom = 1.0;
	let wireframe = false;
	let autoSpin = false;
	let paneVisible = true;
	let rafId: number | undefined;
	let spinTimer: ReturnType<typeof setTimeout> | undefined;
	let lastSpinTime = 0;

	const stride = Math.max(1, Math.ceil(parsed.triangles / 1800));
	const sampledCount = Math.max(1, Math.ceil(parsed.triangles / stride));
	const order = new Int32Array(sampledCount);
	const depths = new Float32Array(sampledCount);
	const screenCoords = new Float32Array(sampledCount * 6);
	const shades = new Uint8Array(sampledCount);
	const triIndices = new Int32Array(sampledCount);

	const stopSpin = () => {
		if (spinTimer !== undefined) {
			clearTimeout(spinTimer);
			spinTimer = undefined;
		}
	};

	const draw = () => {
		rafId = undefined;
		if (!paneVisible || doc.hidden) return;
		const rect = stage.getBoundingClientRect();
		const w = Math.max(1, Math.floor(rect.width) || 320);
		const h = Math.max(1, Math.floor(rect.height) || 240);
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
		}
		if (ctx) {
			const palette = readCadPalette(stage);
			ctx.fillStyle = palette.bgCss;
			ctx.fillRect(0, 0, w, h);

			const cosY = Math.cos(yaw);
			const sinY = Math.sin(yaw);
			const cosP = Math.cos(pitch);
			const sinP = Math.sin(pitch);
			const scalePx = Math.min(w, h) * 0.34 * zoom;
			const verts = parsed.vertices;

			let count = 0;
			for (let t = 0; t < parsed.triangles; t += stride) {
				const base = t * 18;
				let zSum = 0;
				for (let v = 0; v < 3; v++) {
					const x = verts[base + v * 6]!;
					const y = verts[base + v * 6 + 1]! - homeTargetY;
					const z = verts[base + v * 6 + 2]!;
					const rx = x * cosY + z * sinY;
					const rz = -x * sinY + z * cosY;
					const ry = y * cosP - rz * sinP;
					const rz2 = y * sinP + rz * cosP;
					const persp = 4.2 / Math.max(0.6, 4.2 - rz2);
					screenCoords[count * 6 + v * 2] = w * 0.5 + rx * scalePx * persp;
					screenCoords[count * 6 + v * 2 + 1] = h * 0.5 - ry * scalePx * persp;
					zSum += rz2;
				}
				const nx = verts[base + 3]!;
				const ny = verts[base + 4]!;
				const nz = verts[base + 5]!;
				const shade = Math.max(0.28, Math.min(1, 0.36 + 0.64 * Math.abs(nx * 0.5 + ny * 0.7 + nz * 0.5)));
				depths[count] = zSum;
				shades[count] = Math.round(shade * 255);
				triIndices[count] = t;
				order[count] = count;
				count++;
			}

			const activeOrder = order.subarray(0, count);
			activeOrder.sort((a, b) => depths[a]! - depths[b]!);
			const colors = parsed.colors;

			ctx.lineJoin = "round";
			ctx.lineWidth = wireframe ? 1 : 0.5;
			for (let i = 0; i < count; i++) {
				const idx = activeOrder[i]!;
				const c = idx * 6;
				const s = shades[idx]! / 255;
				const cOff = triIndices[idx]! * 12;
				const custom = colors && colors[cOff + 3]! > 0;
				const baseR = custom ? colors[cOff]! : palette.accent[0] * 255;
				const baseG = custom ? colors[cOff + 1]! : palette.accent[1] * 255;
				const baseB = custom ? colors[cOff + 2]! : palette.accent[2] * 255;
				const r = Math.round(baseR * s);
				const g = Math.round(baseG * s);
				const b = Math.round(baseB * s);
				const color = `rgb(${r},${g},${b})`;
				ctx.beginPath();
				ctx.moveTo(screenCoords[c]!, screenCoords[c + 1]!);
				ctx.lineTo(screenCoords[c + 2]!, screenCoords[c + 3]!);
				ctx.lineTo(screenCoords[c + 4]!, screenCoords[c + 5]!);
				ctx.closePath();
				if (!wireframe) {
					ctx.fillStyle = color;
					ctx.fill();
				}
				ctx.strokeStyle = wireframe ? palette.accentCss : color;
				ctx.stroke();
			}
		}

		stage.dataset.renderedFrames = String(Number(stage.dataset.renderedFrames ?? "0") + 1);

		if (autoSpin && paneVisible && !doc.hidden && spinTimer === undefined) {
			spinTimer = setTimeout(() => {
				spinTimer = undefined;
				if (!autoSpin || !paneVisible || doc.hidden) return;
				const now = performance.now();
				const dt = Math.min(0.08, Math.max(0, (now - lastSpinTime) / 1000));
				lastSpinTime = now;
				yaw += dt * SPIN_RAD_PER_SEC;
				requestFrame();
			}, SPIN_REST_MS);
		}
	};

	const requestFrame = () => {
		if (rafId === undefined && paneVisible && !doc.hidden) {
			if (typeof requestAnimationFrame === "function") {
				rafId = requestAnimationFrame(draw);
			} else {
				draw();
			}
		}
	};

	let dragPointer: number | undefined;
	let lastX = 0;
	let lastY = 0;
	canvas.addEventListener("pointerdown", (e) => {
		dragPointer = e.pointerId;
		lastX = e.clientX;
		lastY = e.clientY;
		canvas.setPointerCapture?.(e.pointerId);
	});
	canvas.addEventListener("pointermove", (e) => {
		if (e.pointerId !== dragPointer) return;
		yaw -= (e.clientX - lastX) * 0.008;
		pitch = Math.max(-1.4, Math.min(1.4, pitch + (e.clientY - lastY) * 0.008));
		lastX = e.clientX;
		lastY = e.clientY;
		requestFrame();
	});
	const endDrag = () => {
		dragPointer = undefined;
	};
	canvas.addEventListener("pointerup", endDrag);
	canvas.addEventListener("pointercancel", endDrag);
	canvas.addEventListener(
		"wheel",
		(e) => {
			e.preventDefault();
			zoom = Math.max(0.25, Math.min(5, zoom * (e.deltaY < 0 ? 1.09 : 0.91)));
			requestFrame();
		},
		{ passive: false },
	);

	const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(requestFrame) : undefined;
	resizeObserver?.observe(stage);
	const themeObserver = typeof MutationObserver !== "undefined" ? new MutationObserver(requestFrame) : undefined;
	if (doc.documentElement) {
		themeObserver?.observe(doc.documentElement, {
			attributes: true,
			attributeFilter: ["data-theme", "class", "style"],
		});
	}
	draw();

	return {
		setVisible(next: boolean) {
			paneVisible = next;
			if (!next) {
				stopSpin();
				if (rafId !== undefined && typeof cancelAnimationFrame === "function") {
					cancelAnimationFrame(rafId);
					rafId = undefined;
				}
			} else {
				if (autoSpin) lastSpinTime = performance.now();
				requestFrame();
			}
		},
		setWireframe(next: boolean) {
			wireframe = next;
			requestFrame();
		},
		setAutoSpin(next: boolean) {
			autoSpin = next;
			stopSpin();
			if (autoSpin) lastSpinTime = performance.now();
			requestFrame();
		},
		resetCamera() {
			yaw = 0.72;
			pitch = 0.42;
			zoom = 1.0;
			requestFrame();
		},
		dispose() {
			stopSpin();
			if (rafId !== undefined && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
			resizeObserver?.disconnect();
			themeObserver?.disconnect();
			canvas.remove();
		},
	};
}
