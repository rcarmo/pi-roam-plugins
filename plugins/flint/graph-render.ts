import type { Camera } from "../../shared/viewport/geometry.ts";
import { GROUP_COLOURS, type GraphLayout, type Group, type Scene } from "./graph-scene.ts";

type Colour = readonly [number, number, number, number];
export interface Palette {
	note: Colour;
	file: Colour;
	tag: Colour;
	missing: Colour;
	edge: Colour;
	accent: Colour;
	text: Colour;
	groups: Colour[];
}
export interface Display {
	nodeSize: number;
	linkSize: number;
	fade: number;
	arrows: boolean;
}
export const DEFAULT_DISPLAY: Display = { nodeSize: 1, linkSize: 1, fade: 0.95, arrows: false };
const rgba = ([r, g, b, a]: Colour, multiplier = 1) =>
	`rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a * multiplier})`;
export function graphPalette(host: HTMLElement): Palette {
	const probe = host.ownerDocument.createElement("span");
	probe.hidden = true;
	host.append(probe);
	const canvas = host.ownerDocument.createElement("canvas");
	canvas.width = canvas.height = 1;
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	const read = (name: string, fallback: string): Colour => {
		if (!ctx) return [0.5, 0.5, 0.5, 1];
		ctx.clearRect(0, 0, 1, 1);
		ctx.fillStyle = fallback;
		probe.style.color = `var(--flint-graph-${name}, ${fallback})`;
		ctx.fillStyle = getComputedStyle(probe).color || fallback;
		ctx.fillRect(0, 0, 1, 1);
		const col = ctx.getImageData(0, 0, 1, 1).data;
		return [col[0]! / 255, col[1]! / 255, col[2]! / 255, col[3]! / 255];
	};
	const palette = {
		note: read("note", "#747077"),
		file: read("file", "#9b7c52"),
		tag: read("tag", "#427256"),
		missing: read("missing", "#83838b"),
		edge: read("edge", "#919099"),
		accent: read("accent", "#6354ad"),
		text: read("text", "#34303a"),
		groups: GROUP_COLOURS.map((c) => read(c, "#556ea2")),
	};
	probe.remove();
	return palette;
}
const nodeSource = `#version 300 es
precision highp float;
layout(location=0) in vec2 p;
layout(location=1) in vec2 shape;
layout(location=2) in vec4 ink;
uniform vec2 origin, size;
uniform float zoom, scale;
out vec2 uv;
out vec4 colour;
flat out float form;
const vec2 quad[6]=vec2[6](vec2(-1,-1),vec2(1,-1),vec2(1,1),vec2(-1,-1),vec2(1,1),vec2(-1,1));
void main(){ uv=quad[gl_VertexID]; form=shape.y; colour=ink;
vec2 q=(p-origin)*zoom+uv*max(1.4,shape.x*sqrt(zoom)*scale);
gl_Position=vec4(q/size*vec2(2.,-2.)+vec2(-1.,1.),0.,1.); }
`;
const nodeFrag = `#version 300 es
precision highp float;
in vec2 uv; in vec4 colour; flat in float form; out vec4 outputColour;
void main(){float d=form==1.?abs(uv.x)+abs(uv.y):form==2.?max(abs(uv.x),abs(uv.y)):length(uv);
float a=1.-smoothstep(.83,1.,d); if(form==3.)a*=smoothstep(.53,.68,d); if(a<=0.)discard;
outputColour=vec4(colour.rgb,colour.a*a);}
`;
const edgeSource = `#version 300 es
precision highp float;
layout(location=0) in vec2 fromPoint;
layout(location=1) in vec2 toPoint;
layout(location=2) in float radius;
uniform vec2 origin,size; uniform float zoom,thickness,scale; uniform bool arrow;
const vec2 quad[6]=vec2[6](vec2(0,-1),vec2(1,-1),vec2(1,1),vec2(0,-1),vec2(1,1),vec2(0,1));
const vec2 triangle[3]=vec2[3](vec2(0,0),vec2(-6,-3),vec2(-6,3));
void main(){vec2 a=(fromPoint-origin)*zoom,b=(toPoint-origin)*zoom;
vec2 delta=b-a;float d=length(delta);vec2 dir=delta/max(d,.001),n=vec2(-dir.y,dir.x);
vec2 v=quad[gl_VertexID%6];
vec2 p=mix(a,b,v.x)+n*v.y*.5*thickness;
if(arrow){v=triangle[gl_VertexID%3];p=b-dir*max(1.4,radius*sqrt(zoom)*scale)+dir*v.x*thickness+n*v.y*thickness;
if(d<12.)p=vec2(-10.);}
gl_Position=vec4(p/size*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);}
`;
const edgeFrag = `#version 300 es
precision highp float; uniform vec4 ink; out vec4 outputColour; void main(){outputColour=ink;}
`;
function program(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
	const p = gl.createProgram();
	if (!p) throw new Error("WebGL program unavailable");
	for (const [type, source] of [
		[gl.VERTEX_SHADER, vertex],
		[gl.FRAGMENT_SHADER, fragment],
	] as const) {
		const shader = gl.createShader(type);
		if (!shader) {
			gl.deleteProgram(p);
			throw new Error("WebGL shader unavailable");
		}
		gl.shaderSource(shader, source);
		gl.compileShader(shader);
		if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
			gl.deleteShader(shader);
			gl.deleteProgram(p);
			throw new Error("WebGL shader unsupported");
		}
		gl.attachShader(p, shader);
		gl.deleteShader(shader);
	}
	gl.linkProgram(p);
	if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
		gl.deleteProgram(p);
		throw new Error("WebGL link unavailable");
	}
	return p;
}
interface Mesh {
	p: WebGLProgram;
	vao: WebGLVertexArrayObject;
	buffer: WebGLBuffer;
	uniforms: Record<string, WebGLUniformLocation | null>;
}
function mesh(gl: WebGL2RenderingContext, p: WebGLProgram, components: number[], names: string[]): Mesh {
	const vao = gl.createVertexArray(),
		buffer = gl.createBuffer();
	if (!vao || !buffer) {
		if (vao) gl.deleteVertexArray(vao);
		if (buffer) gl.deleteBuffer(buffer);
		gl.deleteProgram(p);
		throw new Error("WebGL buffers unavailable");
	}
	gl.bindVertexArray(vao);
	gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
	let at = 0;
	const stride = components.reduce((a, b) => a + b, 0) * 4;
	for (const [i, n] of components.entries()) {
		gl.enableVertexAttribArray(i);
		gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, at);
		gl.vertexAttribDivisor(i, 1);
		at += n * 4;
	}
	gl.bindVertexArray(null);
	return { p, vao, buffer, uniforms: Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(p, name)])) };
}

class GraphGL {
	readonly gl: WebGL2RenderingContext;
	readonly nodes: Mesh;
	readonly edges: Mesh;
	constructor(gl: WebGL2RenderingContext) {
		this.gl = gl;
		this.nodes = mesh(gl, program(gl, nodeSource, nodeFrag), [2, 2, 4], ["origin", "size", "zoom", "scale"]);
		try {
			this.edges = mesh(
				gl,
				program(gl, edgeSource, edgeFrag),
				[2, 2, 1],
				["origin", "size", "zoom", "thickness", "scale", "ink", "arrow"],
			);
		} catch (error) {
			this.clear(this.nodes);
			throw error;
		}
	}
	clear(m: Mesh) {
		const gl = this.gl;
		gl.deleteBuffer(m.buffer);
		gl.deleteVertexArray(m.vao);
		gl.deleteProgram(m.p);
	}
	dispose() {
		this.clear(this.nodes);
		this.clear(this.edges);
	}
	draw(
		points: Float32Array,
		links: Float32Array,
		camera: Camera,
		width: number,
		height: number,
		display: Display,
		palette: Palette,
		dirty: boolean,
	) {
		const gl = this.gl;
		gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
		gl.clearColor(0, 0, 0, 0);
		gl.clear(gl.COLOR_BUFFER_BIT);
		gl.enable(gl.BLEND);
		gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
		const bind = (m: Mesh, data: Float32Array) => {
			gl.useProgram(m.p);
			gl.bindVertexArray(m.vao);
			if (dirty) {
				gl.bindBuffer(gl.ARRAY_BUFFER, m.buffer);
				gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
			}
			gl.uniform2f(m.uniforms.origin ?? null, camera.x, camera.y);
			gl.uniform2f(m.uniforms.size ?? null, width, height);
			gl.uniform1f(m.uniforms.zoom ?? null, camera.zoom);
			gl.uniform1f(m.uniforms.scale ?? null, display.nodeSize);
		};
		bind(this.edges, links);
		const [r, g, b, a] = palette.edge;
		gl.uniform4f(this.edges.uniforms.ink ?? null, r, g, b, a * 0.44);
		gl.uniform1f(this.edges.uniforms.thickness ?? null, display.linkSize);
		gl.uniform1i(this.edges.uniforms.arrow ?? null, 0);
		gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, links.length / 5);
		if (display.arrows && camera.zoom >= 0.7) {
			gl.uniform1i(this.edges.uniforms.arrow ?? null, 1);
			gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, links.length / 5);
		}
		bind(this.nodes, points);
		gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, points.length / 8);
		gl.bindVertexArray(null);
	}
}
export type Backend = "webgl2" | "canvas2d" | "none";
const CELL = 32;
const MOTION_LINKS = 1600;
export class GraphRenderer {
	readonly canvas: HTMLCanvasElement;
	readonly overlay: HTMLCanvasElement;
	readonly allowSoftware: boolean;
	readonly onBackend: (backend: Backend) => void;
	#gpu?: GraphGL;
	#ctx: CanvasRenderingContext2D | null;
	#points: Float32Array<ArrayBuffer> = new Float32Array();
	#links: Float32Array<ArrayBuffer> = new Float32Array();
	#sample: Float32Array<ArrayBuffer> = new Float32Array();
	#sampled = false;
	#incident = new Map<string, number[]>();
	#index = new Map<string, number>();
	#ids: string[] = [];
	#grid = new Map<number, number[]>();
	#columns = 1;
	#positions: Float32Array = new Float32Array();
	#dirty = true;
	#scene?: Scene;
	#dpr = 1;
	#width = 1;
	#height = 1;
	#camera?: Camera;
	#size = 0;
	#lost = (event: Event) => {
		event.preventDefault();
		this.#gpu?.dispose();
		this.#gpu = undefined;
		this.#dirty = true;
		this.#notify();
	};
	#restored = () => {
		this.#init();
		this.#dirty = true;
	};
	constructor(
		canvas: HTMLCanvasElement,
		overlay: HTMLCanvasElement,
		onBackend: (backend: Backend) => void,
		allowSoftware = false,
	) {
		this.allowSoftware = allowSoftware;
		this.canvas = canvas;
		this.overlay = overlay;
		this.onBackend = onBackend;
		this.#ctx = overlay.getContext("2d");
		canvas.addEventListener("webglcontextlost", this.#lost);
		canvas.addEventListener("webglcontextrestored", this.#restored);
		this.#init();
	}
	#notify() {
		this.onBackend(this.#gpu ? "webgl2" : this.#ctx ? "canvas2d" : "none");
	}
	#init() {
		try {
			const gl = this.canvas.getContext("webgl2", { alpha: true, antialias: false, premultipliedAlpha: false });
			if (gl) {
				const info = gl.getExtension("WEBGL_debug_renderer_info");
				const software =
					info &&
					/swiftshader|llvmpipe|softpipe|software rasterizer/i.test(
						String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)),
					);
				if (!software || this.allowSoftware) this.#gpu = new GraphGL(gl);
			}
		} catch {
			this.#gpu = undefined;
		}
		this.#notify();
	}
	resize(width: number, height: number) {
		if (width === this.#width && height === this.#height) return;
		this.#width = Math.max(1, width);
		this.#height = Math.max(1, height);
		this.#dpr = Math.min(2, devicePixelRatio || 1, Math.sqrt(4_000_000 / (this.#width * this.#height)));
		for (const surface of [this.canvas, this.overlay]) {
			surface.width = Math.max(1, Math.round(this.#width * this.#dpr));
			surface.height = Math.max(1, Math.round(this.#height * this.#dpr));
		}
		this.#camera = undefined;
	}
	#prepare(scene: Scene, layout: GraphLayout, groups: readonly Group[], palette: Palette) {
		if (this.#scene !== scene) {
			this.#scene = scene;
			this.#ids = scene.nodes.map(({ id }) => id);
			this.#index = new Map(this.#ids.map((id, i) => [id, i]));
			this.#points = new Float32Array(scene.nodes.length * 8);
			this.#links = new Float32Array(scene.edges.length * 5);
			this.#incident.clear();
			for (const [index, { from, to }] of scene.edges.entries())
				for (const id of [from, to]) {
					const list = this.#incident.get(id);
					if (list) list.push(index);
					else this.#incident.set(id, [index]);
				}
			this.#positions = new Float32Array(scene.nodes.length * 2);
		}
		for (const [i, node] of scene.nodes.entries()) {
			const p = layout.positions.get(node.id);
			if (!p) continue;
			const group = scene.groups.get(node.id);
			const colour =
				group !== undefined && groups[group]
					? palette.groups[GROUP_COLOURS.indexOf(groups[group]!.colour)]!
					: node.kind === "note"
						? palette.note
						: node.kind === "tag"
							? palette.tag
							: node.kind === "attachment"
								? palette.file
								: palette.missing;
			const a = i * 8;
			this.#points[a] = p.x;
			this.#points[a + 1] = p.y;
			this.#points[a + 2] = 3 + Math.min(14, Math.sqrt(scene.incoming.get(node.id)?.length ?? 0) * 1.55);
			this.#points[a + 3] = node.kind === "tag" ? 1 : node.kind === "attachment" ? 2 : node.kind === "note" ? 0 : 3;
			this.#points.set(colour, a + 4);
		}
		for (const [i, { from, to }] of scene.edges.entries()) {
			const a = this.#index.get(from),
				b = this.#index.get(to);
			if (a === undefined || b === undefined) continue;
			const offset = i * 5,
				x = a * 8,
				y = b * 8;
			this.#links[offset] = this.#points[x]!;
			this.#links[offset + 1] = this.#points[x + 1]!;
			this.#links[offset + 2] = this.#points[y]!;
			this.#links[offset + 3] = this.#points[y + 1]!;
			this.#links[offset + 4] = this.#points[y + 2]!;
		}
	}
	#pickGrid(camera: Camera) {
		this.#grid.clear();
		this.#columns = Math.ceil(this.#width / CELL) + 2;
		for (let i = 0; i < this.#ids.length; i++) {
			const x = (this.#points[i * 8]! - camera.x) * camera.zoom,
				y = (this.#points[i * 8 + 1]! - camera.y) * camera.zoom;
			this.#positions[i * 2] = x;
			this.#positions[i * 2 + 1] = y;
			if (x < -CELL || x > this.#width + CELL || y < -CELL || y > this.#height + CELL) continue;
			const key = Math.floor(x / CELL) + 1 + (Math.floor(y / CELL) + 1) * this.#columns;
			const cell = this.#grid.get(key);
			if (cell) cell.push(i);
			else this.#grid.set(key, [i]);
		}
	}
	pick(x: number, y: number): string | null {
		const gx = Math.floor(x / CELL) + 1,
			gy = Math.floor(y / CELL) + 1;
		let nearest: string | null = null,
			dist = Infinity;
		const r = Math.max(1, Math.ceil((17 * Math.sqrt(this.#camera?.zoom ?? 1) * this.#size) / CELL));
		for (let dy = -r; dy <= r; dy++)
			for (let dx = -r; dx <= r; dx++)
				for (const i of this.#grid.get(gx + dx + (gy + dy) * this.#columns) ?? []) {
					const d = (x - this.#positions[2 * i]!) ** 2 + (y - this.#positions[2 * i + 1]!) ** 2;
					const radius = Math.max(7, this.#points[i * 8 + 2]! * Math.sqrt(this.#camera?.zoom ?? 1) * this.#size);
					if (d < radius * radius && d < dist) {
						dist = d;
						nearest = this.#ids[i] ?? null;
					}
				}
		return nearest;
	}
	draw(
		scene: Scene,
		layout: GraphLayout,
		groups: readonly Group[],
		palette: Palette,
		camera: Camera,
		display: Display,
		changed: boolean,
		focus: string | null,
		moving: boolean,
	) {
		const dirty = changed || this.#dirty || scene !== this.#scene;
		if (dirty) this.#prepare(scene, layout, groups, palette);
		if (dirty || camera !== this.#camera) this.#pickGrid(camera);
		this.#camera = camera;
		this.#size = display.nodeSize;
		const stride = moving ? Math.max(1, Math.ceil(scene.edges.length / MOTION_LINKS)) : 1;
		const sampled = stride > 1;
		if (this.#gpu) {
			if (sampled && (dirty || !this.#sampled)) {
				const length = Math.ceil(scene.edges.length / stride) * 5;
				if (this.#sample.length !== length) this.#sample = new Float32Array(length);
				for (let i = 0, j = 0; i < scene.edges.length; i += stride, j += 5)
					for (let k = 0; k < 5; k++) this.#sample[j + k] = this.#links[i * 5 + k]!;
			}
			this.#gpu.draw(
				this.#points,
				sampled ? this.#sample : this.#links,
				camera,
				this.#width,
				this.#height,
				display,
				palette,
				dirty || this.#sampled !== sampled,
			);
		}
		this.#sampled = sampled;
		this.#dirty = false;
		const ctx = this.#ctx;
		if (!ctx) return;
		ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
		ctx.clearRect(0, 0, this.#width, this.#height);
		const neighbourhood = new Set(
			focus ? [...(scene.incoming.get(focus) ?? []), ...(scene.outgoing.get(focus) ?? []), focus] : [],
		);
		const edge = (i: number, arrow: boolean) => {
			const from = (this.#links[i * 5]! - camera.x) * camera.zoom,
				fromY = (this.#links[i * 5 + 1]! - camera.y) * camera.zoom;
			const to = (this.#links[i * 5 + 2]! - camera.x) * camera.zoom,
				toY = (this.#links[i * 5 + 3]! - camera.y) * camera.zoom;
			if (
				(from < 0 && to < 0) ||
				(from > this.#width && to > this.#width) ||
				(fromY < 0 && toY < 0) ||
				(fromY > this.#height && toY > this.#height)
			)
				return;
			ctx.moveTo(from, fromY);
			ctx.lineTo(to, toY);
			if (arrow) {
				const dx = to - from,
					dy = toY - fromY,
					d = Math.hypot(dx, dy);
				if (d > 12) {
					const radius = this.#links[i * 5 + 4]! * Math.sqrt(camera.zoom) * display.nodeSize,
						c = dx / d,
						s = dy / d,
						x = to - c * radius,
						y = toY - s * radius;
					ctx.moveTo(x - 6 * c + 3 * s, y - 6 * s - 3 * c);
					ctx.lineTo(x, y);
					ctx.lineTo(x - 6 * c - 3 * s, y - 6 * s + 3 * c);
				}
			}
		};
		if (!this.#gpu) {
			ctx.strokeStyle = rgba(palette.edge, 0.44);
			ctx.lineWidth = display.linkSize;
			ctx.beginPath();
			for (let i = 0, batch = 0; i < scene.edges.length; i += stride) {
				edge(i, display.arrows && camera.zoom >= 0.7);
				if (++batch === 256) {
					ctx.stroke();
					ctx.beginPath();
					batch = 0;
				}
			}
			ctx.stroke();
			type Batch = { path: Path2D; ink: string; hollow: boolean; size: number };
			const batches = new Map<number, Batch>();
			const flush = (batch: Batch) => {
				if (!batch.size) return;
				if (batch.hollow) {
					ctx.strokeStyle = batch.ink;
					ctx.stroke(batch.path);
				} else {
					ctx.fillStyle = batch.ink;
					ctx.fill(batch.path);
				}
				batch.size = 0;
			};
			const scale = Math.sqrt(camera.zoom) * display.nodeSize;
			for (let i = 0; i < this.#ids.length; i++) {
				const x = this.#positions[i * 2]!,
					y = this.#positions[i * 2 + 1]!,
					a = i * 8;
				if (x < -20 || x > this.#width + 20 || y < -20 || y > this.#height + 20) continue;
				const r = Math.max(1.4, this.#points[a + 2]! * scale),
					form = this.#points[a + 3]!;
				const colour = [
					this.#points[a + 4]!,
					this.#points[a + 5]!,
					this.#points[a + 6]!,
					this.#points[a + 7]!,
				] as const;
				const code =
					((Math.round(colour[0] * 255) * 256 + Math.round(colour[1] * 255)) * 256 + Math.round(colour[2] * 255)) *
						8 +
					form;
				let batch = batches.get(code);
				if (!batch) {
					batch = { path: new Path2D(), ink: rgba(colour), hollow: form === 3, size: 0 };
					batches.set(code, batch);
				}
				if (batch.size === 256) {
					flush(batch);
					batch.path = new Path2D();
				}
				batch.size++;
				const p = batch.path;
				if (form === 1) {
					p.moveTo(x, y - r);
					p.lineTo(x + r, y);
					p.lineTo(x, y + r);
					p.lineTo(x - r, y);
					p.closePath();
				} else if (form === 2) p.rect(x - r, y - r, 2 * r, 2 * r);
				else {
					p.moveTo(x + r, y);
					p.arc(x, y, r, 0, Math.PI * 2);
				}
			}
			for (const batch of batches.values()) flush(batch);
		}
		if (focus) {
			ctx.beginPath();
			ctx.lineWidth = Math.max(1.5, display.linkSize);
			ctx.strokeStyle = rgba(palette.accent, 0.8);
			let batch = 0;
			for (const i of this.#incident.get(focus) ?? []) {
				edge(i, display.arrows && camera.zoom >= 0.7);
				if (++batch === 256) {
					ctx.stroke();
					ctx.beginPath();
					batch = 0;
				}
			}
			ctx.stroke();
		}
		ctx.fillStyle = rgba(palette.text);
		ctx.font = `12px ${getComputedStyle(this.overlay).fontFamily}`;
		const occupied = new Set<string>();
		let labels = 0;
		const label = (i: number, preferred: boolean) => {
			const node = scene.nodes[i];
			if (!node) return;
			const x = this.#positions[2 * i]!,
				y = this.#positions[2 * i + 1]!;
			if (x < 0 || x > this.#width - 20 || y < 10 || y > this.#height - 10) return;
			const key = `${Math.floor(x / 100)},${Math.floor(y / 20)}`;
			if (!preferred && occupied.has(key)) return;
			occupied.add(key);
			ctx.fillText(
				node.label,
				x + Math.max(7, this.#points[i * 8 + 2]! * Math.sqrt(camera.zoom) * display.nodeSize) + 4,
				y + 4,
				155,
			);
			labels++;
		};
		if (focus) {
			const i = this.#index.get(focus);
			if (i !== undefined) {
				ctx.strokeStyle = rgba(palette.accent);
				ctx.beginPath();
				ctx.arc(
					this.#positions[2 * i]!,
					this.#positions[2 * i + 1]!,
					Math.max(1.4, this.#points[8 * i + 2]! * Math.sqrt(camera.zoom) * display.nodeSize) + 4,
					0,
					Math.PI * 2,
				);
				ctx.stroke();
				label(i, true);
			}
		}
		for (const id of neighbourhood) {
			if (labels >= 40) break;
			if (id !== focus) {
				const i = this.#index.get(id);
				if (i !== undefined) label(i, false);
			}
		}
		if (camera.zoom >= display.fade)
			for (const cell of this.#grid.values()) {
				if (labels >= 90) break;
				for (const i of cell) {
					if (labels >= 90) break;
					if (!neighbourhood.has(this.#ids[i]!)) label(i, false);
				}
			}
	}
	dispose() {
		this.canvas.removeEventListener("webglcontextlost", this.#lost);
		this.canvas.removeEventListener("webglcontextrestored", this.#restored);
		this.#gpu?.dispose();
		this.#gpu = undefined;
		this.#positions = new Float32Array();
		this.#points = new Float32Array();
		this.#links = new Float32Array();
		this.#sample = new Float32Array();
		this.#incident.clear();
		this.#scene = undefined;
		this.#grid.clear();
		this.#index.clear();
		this.#ids = [];
		this.canvas.width = 1;
		this.overlay.width = 1;
	}
}
