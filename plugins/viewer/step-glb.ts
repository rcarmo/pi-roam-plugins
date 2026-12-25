// Zero-dependency glTF 2.0 binary (`.glb`) and embedded JSON (`.gltf`) mesh extractor.
// Flattens the assembly scene graph into a single centred, normalised VBO with
// cofactor-transformed smooth surface normals, bounding-box dimensions, and optional
// per-part RGB colours.

export interface ExtractedStepMesh {
	/** Interleaved `[px, py, pz, nx, ny, nz] * 3 * triangles`, centred & normalised. */
	readonly vertices: Float32Array;
	/** Optional `[r, g, b, useCustom] * 3 * triangles` (4 bytes/vertex). */
	readonly colors?: Uint8Array;
	readonly triangles: number;
	readonly size: readonly [number, number, number];
	readonly normHeight: number;
	readonly solids: number;
	readonly instances: number;
}

interface GltfNode {
	readonly matrix?: readonly number[];
	readonly translation?: readonly [number, number, number];
	readonly rotation?: readonly [number, number, number, number];
	readonly scale?: readonly [number, number, number];
	readonly mesh?: number;
	readonly children?: readonly number[];
}

interface GltfPrimitive {
	readonly attributes: { readonly POSITION?: number; readonly NORMAL?: number };
	readonly indices?: number;
	readonly mode?: number;
	readonly material?: number;
}

interface GltfMesh {
	readonly primitives?: readonly GltfPrimitive[];
}

interface GltfAccessor {
	readonly bufferView?: number;
	readonly byteOffset?: number;
	readonly componentType: number;
	readonly count: number;
	readonly type: string;
}

interface GltfBufferView {
	readonly buffer?: number;
	readonly byteOffset?: number;
	readonly byteLength: number;
	readonly byteStride?: number;
}

interface GltfBuffer {
	readonly uri?: string;
	readonly byteLength: number;
}

interface GltfMaterial {
	readonly pbrMetallicRoughness?: {
		readonly baseColorFactor?: readonly [number, number, number, number];
	};
}

interface GltfDoc {
	readonly scene?: number;
	readonly scenes?: readonly { readonly nodes?: readonly number[] }[];
	readonly nodes?: readonly GltfNode[];
	readonly meshes?: readonly GltfMesh[];
	readonly materials?: readonly GltfMaterial[];
	readonly accessors?: readonly GltfAccessor[];
	readonly bufferViews?: readonly GltfBufferView[];
	readonly buffers?: readonly GltfBuffer[];
}

interface StepwrightInfo {
	readonly solids?: number;
	readonly bodies?: number;
	readonly instances?: number;
}

const MAX_NODE_VISITS = 100_000;
const MAX_SCENE_DEPTH = 64;
const MAX_PRIMITIVES = 100_000;
const MAX_TRIANGLES = 1_000_000;
const MAX_ACCESSOR_COPY_BYTES = 64 * 1024 * 1024;

const IDENTITY_MAT4 = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function mulMat4(a: Float64Array, b: ArrayLike<number>): Float64Array {
	const out = new Float64Array(16);
	for (let col = 0; col < 4; col++) {
		const c = col * 4;
		const b0 = b[c] ?? 0;
		const b1 = b[c + 1] ?? 0;
		const b2 = b[c + 2] ?? 0;
		const b3 = b[c + 3] ?? 0;
		out[c] = a[0]! * b0 + a[4]! * b1 + a[8]! * b2 + a[12]! * b3;
		out[c + 1] = a[1]! * b0 + a[5]! * b1 + a[9]! * b2 + a[13]! * b3;
		out[c + 2] = a[2]! * b0 + a[6]! * b1 + a[10]! * b2 + a[14]! * b3;
		out[c + 3] = a[3]! * b0 + a[7]! * b1 + a[11]! * b2 + a[15]! * b3;
	}
	return out;
}

function trsToMat4(node: GltfNode): Float64Array | null {
	if (node.matrix && node.matrix.length === 16) {
		return Float64Array.from(node.matrix);
	}
	if (!node.translation && !node.rotation && !node.scale) return null;
	const [tx, ty, tz] = node.translation ?? [0, 0, 0];
	const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1];
	const [sx, sy, sz] = node.scale ?? [1, 1, 1];

	const x2 = qx + qx;
	const y2 = qy + qy;
	const z2 = qz + qz;
	const xx = qx * x2;
	const xy = qx * y2;
	const xz = qx * z2;
	const yy = qy * y2;
	const yz = qy * z2;
	const zz = qz * z2;
	const wx = qw * x2;
	const wy = qw * y2;
	const wz = qw * z2;

	return new Float64Array([
		(1 - (yy + zz)) * sx,
		(xy + wz) * sx,
		(xz - wy) * sx,
		0,
		(xy - wz) * sy,
		(1 - (xx + zz)) * sy,
		(yz + wx) * sy,
		0,
		(xz + wy) * sz,
		(yz - wx) * sz,
		(1 - (xx + yy)) * sz,
		0,
		tx,
		ty,
		tz,
		1,
	]);
}

function isStepwrightDefaultColor(c: readonly [number, number, number, number]): boolean {
	return Math.abs(c[0] - 0.72) < 2.5e-3 && Math.abs(c[1] - 0.74) < 2.5e-3 && Math.abs(c[2] - 0.77) < 2.5e-3;
}

function clampByte(v: number): number {
	if (!Number.isFinite(v) || v <= 0) return 0;
	if (v >= 1) return 255;
	return Math.round(v * 255);
}

function decodeBase64DataUri(uri: string): Uint8Array | null {
	const match = /^data:[^;,]+(?:;[^;,]+)*;base64,([\s\S]+)$/i.exec(uri.trim());
	if (!match?.[1]) return null;
	const clean = match[1].replace(/\s+/g, "");
	if (typeof Buffer !== "undefined") {
		return new Uint8Array(Buffer.from(clean, "base64"));
	}
	const raw = atob(clean);
	const out = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
	return out;
}

export function extractStepGlbMesh(glb: Uint8Array, infoJson?: string): ExtractedStepMesh {
	return extractGltfSceneMesh(glb, { unitScale: 1000, infoJson });
}

export function parseGltfContainerMesh(bytes: Uint8Array): ExtractedStepMesh {
	if (bytes.byteLength >= 20) {
		const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		if (dv.getUint32(0, true) === 0x46546c67) {
			return extractGltfSceneMesh(bytes, { unitScale: 1 });
		}
	}
	const doc = JSON.parse(new TextDecoder().decode(bytes)) as GltfDoc;
	const resolvedBuffers: Uint8Array[] = [];
	for (const buf of doc.buffers ?? []) {
		if (!buf.uri) {
			resolvedBuffers.push(new Uint8Array(0));
			continue;
		}
		const decoded = decodeBase64DataUri(buf.uri);
		if (!decoded) {
			throw new Error("External glTF buffer URIs require .glb packaging or inline data: URIs");
		}
		resolvedBuffers.push(decoded);
	}
	return extractDecodedGltfDoc(doc, resolvedBuffers, { unitScale: 1 });
}

function extractGltfSceneMesh(
	glb: Uint8Array,
	options: { readonly unitScale: number; readonly infoJson?: string },
): ExtractedStepMesh {
	if (glb.byteLength < 20) {
		throw new Error("Invalid GLB container");
	}
	const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
	if (dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(4, true) !== 2) {
		throw new Error("Unsupported GLB header");
	}
	const jsonLen = dv.getUint32(12, true);
	if (dv.getUint32(16, true) !== 0x4e4f534a || 20 + jsonLen > glb.byteLength) {
		throw new Error("Invalid GLB JSON chunk");
	}
	const doc = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen))) as GltfDoc;

	const binHeader = 20 + jsonLen;
	let binChunk: Uint8Array = new Uint8Array(0);
	if (binHeader + 8 <= glb.byteLength) {
		const binLength = dv.getUint32(binHeader, true);
		if (dv.getUint32(binHeader + 4, true) === 0x004e4942 && binHeader + 8 + binLength <= glb.byteLength) {
			binChunk = glb.subarray(binHeader + 8, binHeader + 8 + binLength);
		}
	}
	return extractDecodedGltfDoc(doc, [binChunk], options);
}

function extractDecodedGltfDoc(
	doc: GltfDoc,
	buffers: readonly Uint8Array[],
	options: { readonly unitScale: number; readonly infoJson?: string },
): ExtractedStepMesh {
	let solids = 0;
	let metaInstances = 0;
	if (options.infoJson) {
		try {
			const parsed = JSON.parse(options.infoJson) as StepwrightInfo;
			solids = Number(parsed.solids ?? parsed.bodies ?? 0) || 0;
			metaInstances = Number(parsed.instances ?? 0) || 0;
		} catch {
			// Ignore malformed optional metadata JSON.
		}
	}

	const nodes = doc.nodes ?? [];
	const meshes = doc.meshes ?? [];
	const accessors = doc.accessors ?? [];
	const bufferViews = doc.bufferViews ?? [];
	const materials = doc.materials ?? [];

	if (meshes.length === 0 || buffers.length === 0) {
		return {
			vertices: new Float32Array(0),
			triangles: 0,
			size: [0, 0, 0],
			normHeight: 0,
			solids,
			instances: metaInstances,
		};
	}

	const placed: { meshIndex: number; mat: Float64Array }[] = [];
	let visits = 0;
	const ancestors = new Set<number>();
	const visit = (nodeIdx: number, parentMat: Float64Array, depth: number) => {
		if (++visits > MAX_NODE_VISITS || depth > MAX_SCENE_DEPTH || ancestors.has(nodeIdx)) {
			throw new Error("glTF scene graph exceeds complexity limit or contains a cycle");
		}
		if (!Number.isInteger(nodeIdx) || nodeIdx < 0 || nodeIdx >= nodes.length) return;
		ancestors.add(nodeIdx);
		const node = nodes[nodeIdx]!;
		const localMat = trsToMat4(node);
		const worldMat = localMat ? mulMat4(parentMat, localMat) : parentMat;
		if (typeof node.mesh === "number" && node.mesh >= 0 && node.mesh < meshes.length) {
			placed.push({ meshIndex: node.mesh, mat: worldMat });
		}
		if (node.children) {
			for (const child of node.children) visit(child, worldMat, depth + 1);
		}
		ancestors.delete(nodeIdx);
	};

	const sceneIdx = doc.scene ?? 0;
	const rootNodes = doc.scenes?.[sceneIdx]?.nodes;
	if (rootNodes) {
		for (const r of rootNodes) visit(r, IDENTITY_MAT4, 0);
	} else {
		for (let r = 0; r < nodes.length; r++) visit(r, IDENTITY_MAT4, 0);
	}

	let copiedAccessorBytes = 0;
	const reserveAccessorCopy = (bytes: number) => {
		copiedAccessorBytes += bytes;
		if (copiedAccessorBytes > MAX_ACCESSOR_COPY_BYTES) throw new Error("glTF accessor copy limit exceeded");
	};

	const accessorStart = (acc: GltfAccessor, bv: GltfBufferView, buf: Uint8Array, stride: number, width: number) => {
		const base = bv.byteOffset ?? 0;
		const offset = acc.byteOffset ?? 0;
		if (![base, offset, bv.byteLength, acc.count, stride].every((n) => Number.isSafeInteger(n) && n >= 0)) {
			return null;
		}
		const end = offset + (acc.count ? (acc.count - 1) * stride + width : 0);
		return end <= bv.byteLength && base + bv.byteLength <= buf.byteLength ? base + offset : null;
	};

	const readFloat32Accessor = (idx: number | undefined): Float32Array | null => {
		if (idx === undefined || idx < 0 || idx >= accessors.length) return null;
		const acc = accessors[idx]!;
		if (acc.componentType !== 5126 || acc.bufferView === undefined) return null;
		const bv = bufferViews[acc.bufferView];
		if (!bv) return null;
		const buf = buffers[bv.buffer ?? 0];
		if (!buf) return null;
		if (acc.type !== "VEC3") return null;
		const comps = 3;
		const stride = bv.byteStride ?? comps * 4;
		if (stride < comps * 4) return null;
		const start = accessorStart(acc, bv, buf, stride, comps * 4);
		if (start === null) return null;
		if (acc.count === 0) return new Float32Array(0);
		if (stride === comps * 4) {
			const absOff = buf.byteOffset + start;
			const len = acc.count * comps;
			if ((absOff & 3) === 0) {
				return new Float32Array(buf.buffer, absOff, len);
			}
			reserveAccessorCopy(len * 4);
			const copy = new Uint8Array(len * 4);
			copy.set(buf.subarray(start, start + len * 4));
			return new Float32Array(copy.buffer);
		}
		reserveAccessorCopy(acc.count * comps * 4);
		const out = new Float32Array(acc.count * comps);
		const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
		for (let i = 0; i < acc.count; i++) {
			const rowOff = start + i * stride;
			for (let c = 0; c < comps; c++) {
				out[i * comps + c] = view.getFloat32(rowOff + c * 4, true);
			}
		}
		return out;
	};

	const readIndexAccessor = (idx: number | undefined): Uint32Array | Uint16Array | null => {
		if (idx === undefined || idx < 0 || idx >= accessors.length) return null;
		const acc = accessors[idx]!;
		if (acc.bufferView === undefined) return null;
		const bv = bufferViews[acc.bufferView];
		if (!bv) return null;
		const buf = buffers[bv.buffer ?? 0];
		if (!buf) return null;
		if (acc.type !== "SCALAR") return null;
		const width =
			acc.componentType === 5125 ? 4 : acc.componentType === 5123 ? 2 : acc.componentType === 5121 ? 1 : 0;
		if (!width) return null;
		const start = accessorStart(acc, bv, buf, width, width);
		if (start === null) return null;
		if (Math.floor(acc.count / 3) > MAX_TRIANGLES) throw new Error("glTF triangle limit exceeded");
		reserveAccessorCopy(acc.count * Math.max(width, 2));
		if (acc.componentType === 5125) {
			const copy = new Uint8Array(acc.count * 4);
			copy.set(buf.subarray(start, start + acc.count * 4));
			return new Uint32Array(copy.buffer);
		}
		if (acc.componentType === 5123) {
			const copy = new Uint8Array(acc.count * 2);
			copy.set(buf.subarray(start, start + acc.count * 2));
			return new Uint16Array(copy.buffer);
		}
		if (acc.componentType === 5121) {
			const out = new Uint16Array(acc.count);
			for (let i = 0; i < acc.count; i++) out[i] = buf[start + i] ?? 0;
			return out;
		}
		return null;
	};

	interface DecodedPrim {
		readonly pos: Float32Array;
		readonly nrm: Float32Array | null;
		readonly idx: Uint32Array | Uint16Array;
		readonly triCount: number;
		readonly rgba: readonly [number, number, number, number];
		readonly customColor: boolean;
	}

	let primitiveCount = 0;
	const meshCache = new Map<number, DecodedPrim[]>();
	const getDecodedMesh = (mi: number): DecodedPrim[] => {
		const cached = meshCache.get(mi);
		if (cached) return cached;
		const out: DecodedPrim[] = [];
		for (const prim of meshes[mi]?.primitives ?? []) {
			if (++primitiveCount > MAX_PRIMITIVES) throw new Error("glTF primitive limit exceeded");
			if (prim.mode !== undefined && prim.mode !== 4) continue;
			const pos = readFloat32Accessor(prim.attributes.POSITION);
			if (!pos || pos.length < 9) continue;
			let idx = readIndexAccessor(prim.indices);
			if (!idx) {
				const vertCount = Math.floor(pos.length / 3);
				if (Math.floor(vertCount / 3) > MAX_TRIANGLES) throw new Error("glTF triangle limit exceeded");
				reserveAccessorCopy(vertCount * 4);
				const seq = new Uint32Array(vertCount);
				for (let i = 0; i < vertCount; i++) seq[i] = i;
				idx = seq;
			}
			if (idx.length < 3) continue;
			const nrm = readFloat32Accessor(prim.attributes.NORMAL);
			const factor: readonly [number, number, number, number] = (prim.material !== undefined
				? materials[prim.material]?.pbrMetallicRoughness?.baseColorFactor
				: undefined) ?? [0.72, 0.74, 0.77, 1];
			const custom = !isStepwrightDefaultColor(factor);
			out.push({
				pos,
				nrm: nrm && nrm.length === pos.length ? nrm : null,
				idx,
				triCount: Math.floor(idx.length / 3),
				rgba: [clampByte(factor[0]), clampByte(factor[1]), clampByte(factor[2]), custom ? 255 : 0],
				customColor: custom,
			});
		}
		meshCache.set(mi, out);
		return out;
	};

	let totalTris = 0;
	let hasAnyCustomColor = false;
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let minZ = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	let maxZ = Number.NEGATIVE_INFINITY;

	for (const inst of placed) {
		const m = inst.mat;
		for (const prim of getDecodedMesh(inst.meshIndex)) {
			totalTris += prim.triCount;
			if (totalTris > MAX_TRIANGLES) throw new Error("glTF triangle limit exceeded");
			if (prim.customColor) hasAnyCustomColor = true;
			const pos = prim.pos;
			const idx = prim.idx;
			const nIdx = prim.triCount * 3;
			for (let k = 0; k < nIdx; k++) {
				const vi = idx[k]! * 3;
				const px = pos[vi]!;
				const py = pos[vi + 1]!;
				const pz = pos[vi + 2]!;
				const wx = m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!;
				const wy = m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!;
				const wz = m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!;
				if (wx < minX) minX = wx;
				if (wx > maxX) maxX = wx;
				if (wy < minY) minY = wy;
				if (wy > maxY) maxY = wy;
				if (wz < minZ) minZ = wz;
				if (wz > maxZ) maxZ = wz;
			}
		}
	}

	if (totalTris === 0 || !Number.isFinite(minX)) {
		return {
			vertices: new Float32Array(0),
			triangles: 0,
			size: [0, 0, 0],
			normHeight: 0,
			solids,
			instances: metaInstances || placed.length,
		};
	}

	const dx = maxX - minX;
	const dy = maxY - minY;
	const dz = maxZ - minZ;
	const maxExtent = Math.max(dx, dy, dz, 1e-9);
	const scale = 2.0 / maxExtent;
	const cx = (minX + maxX) * 0.5;
	const cz = (minZ + maxZ) * 0.5;
	const baseY = minY;

	const vertices = new Float32Array(totalTris * 18);
	const colors = hasAnyCustomColor ? new Uint8Array(totalTris * 12) : undefined;
	let vPtr = 0;
	let cPtr = 0;

	for (const inst of placed) {
		const m = inst.mat;
		const a0x = m[0]!;
		const a0y = m[1]!;
		const a0z = m[2]!;
		const a1x = m[4]!;
		const a1y = m[5]!;
		const a1z = m[6]!;
		const a2x = m[8]!;
		const a2y = m[9]!;
		const a2z = m[10]!;

		const c0x = a1y * a2z - a1z * a2y;
		const c0y = a1z * a2x - a1x * a2z;
		const c0z = a1x * a2y - a1y * a2x;
		const c1x = a2y * a0z - a2z * a0y;
		const c1y = a2z * a0x - a2x * a0z;
		const c1z = a2x * a0y - a2y * a0x;
		const c2x = a0y * a1z - a0z * a1y;
		const c2y = a0z * a1x - a0x * a1z;
		const c2z = a0x * a1y - a0y * a1x;

		const det = a0x * c0x + a0y * c0y + a0z * c0z;
		const flip = det < 0;
		const nSign = flip ? -1 : 1;

		for (const prim of getDecodedMesh(inst.meshIndex)) {
			const pos = prim.pos;
			const nrm = prim.nrm;
			const idx = prim.idx;
			const [cr, cg, cb, ca] = prim.rgba;

			for (let t = 0; t < prim.triCount; t++) {
				const i0 = idx[t * 3]!;
				const i1 = flip ? idx[t * 3 + 2]! : idx[t * 3 + 1]!;
				const i2 = flip ? idx[t * 3 + 1]! : idx[t * 3 + 2]!;

				const p0 = i0 * 3;
				const p1 = i1 * 3;
				const p2 = i2 * 3;
				const x0 = (m[0]! * pos[p0]! + m[4]! * pos[p0 + 1]! + m[8]! * pos[p0 + 2]! + m[12]! - cx) * scale;
				const y0 = (m[1]! * pos[p0]! + m[5]! * pos[p0 + 1]! + m[9]! * pos[p0 + 2]! + m[13]! - baseY) * scale;
				const z0 = (m[2]! * pos[p0]! + m[6]! * pos[p0 + 1]! + m[10]! * pos[p0 + 2]! + m[14]! - cz) * scale;

				const x1 = (m[0]! * pos[p1]! + m[4]! * pos[p1 + 1]! + m[8]! * pos[p1 + 2]! + m[12]! - cx) * scale;
				const y1 = (m[1]! * pos[p1]! + m[5]! * pos[p1 + 1]! + m[9]! * pos[p1 + 2]! + m[13]! - baseY) * scale;
				const z1 = (m[2]! * pos[p1]! + m[6]! * pos[p1 + 1]! + m[10]! * pos[p1 + 2]! + m[14]! - cz) * scale;

				const x2 = (m[0]! * pos[p2]! + m[4]! * pos[p2 + 1]! + m[8]! * pos[p2 + 2]! + m[12]! - cx) * scale;
				const y2 = (m[1]! * pos[p2]! + m[5]! * pos[p2 + 1]! + m[9]! * pos[p2 + 2]! + m[13]! - baseY) * scale;
				const z2 = (m[2]! * pos[p2]! + m[6]! * pos[p2 + 1]! + m[10]! * pos[p2 + 2]! + m[14]! - cz) * scale;

				let fnx = 0;
				let fny = 1;
				let fnz = 0;
				if (!nrm) {
					const ux = x1 - x0;
					const uy = y1 - y0;
					const uz = z1 - z0;
					const vx = x2 - x0;
					const vy = y2 - y0;
					const vz = z2 - z0;
					fnx = uy * vz - uz * vy;
					fny = uz * vx - ux * vz;
					fnz = ux * vy - uy * vx;
					const inv = 1 / (Math.hypot(fnx, fny, fnz) || 1);
					fnx *= inv;
					fny *= inv;
					fnz *= inv;
				}

				const writeVert = (vx: number, vy: number, vz: number, ni: number) => {
					vertices[vPtr++] = vx;
					vertices[vPtr++] = vy;
					vertices[vPtr++] = vz;
					if (nrm) {
						const lx = nrm[ni]!;
						const ly = nrm[ni + 1]!;
						const lz = nrm[ni + 2]!;
						let wx = (c0x * lx + c1x * ly + c2x * lz) * nSign;
						let wy = (c0y * lx + c1y * ly + c2y * lz) * nSign;
						let wz = (c0z * lx + c1z * ly + c2z * lz) * nSign;
						const inv = 1 / (Math.hypot(wx, wy, wz) || 1);
						wx *= inv;
						wy *= inv;
						wz *= inv;
						vertices[vPtr++] = wx;
						vertices[vPtr++] = wy;
						vertices[vPtr++] = wz;
					} else {
						vertices[vPtr++] = fnx;
						vertices[vPtr++] = fny;
						vertices[vPtr++] = fnz;
					}
					if (colors) {
						colors[cPtr++] = cr;
						colors[cPtr++] = cg;
						colors[cPtr++] = cb;
						colors[cPtr++] = ca;
					}
				};

				writeVert(x0, y0, z0, p0);
				writeVert(x1, y1, z1, p1);
				writeVert(x2, y2, z2, p2);
			}
		}
	}

	const u = options.unitScale;
	return {
		vertices,
		...(colors ? { colors } : {}),
		triangles: totalTris,
		size: [dx * u, dy * u, dz * u],
		normHeight: dy * scale,
		solids,
		instances: metaInstances || placed.length,
	};
}
