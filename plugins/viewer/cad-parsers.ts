// Unified 3D CAD & mesh parsers (`.stl`, `.obj`, `.ply`, `.glb`, `.gltf`) producing
// normalized single-VBO `[px, py, pz, nx, ny, nz]` vertex buffers + optional RGBA colour attributes.

import { type ExtractedStepMesh, parseGltfContainerMesh } from "./step-glb.ts";

export interface ParsedCadMesh {
	/** Interleaved `[px, py, pz, nx, ny, nz] * 3 * triangles`, centred & normalised. */
	readonly vertices: Float32Array;
	/** Optional `[r, g, b, useCustom] * 3 * triangles` (4 bytes/vertex). */
	readonly colors?: Uint8Array;
	readonly triangles: number;
	readonly size: readonly [number, number, number];
	readonly normHeight: number;
	readonly solids?: number;
}

export function parseStlBuffer(buffer: ArrayBuffer): ParsedCadMesh {
	if (buffer.byteLength >= 84) {
		const view = new DataView(buffer);
		const triCount = view.getUint32(80, true);
		if (triCount > 0 && 84 + triCount * 50 === buffer.byteLength) {
			return parseBinaryStl(view, triCount);
		}
	}
	return parseAsciiStl(new Uint8Array(buffer));
}

function parseBinaryStl(view: DataView, triCount: number): ParsedCadMesh {
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let minZ = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	let maxZ = Number.NEGATIVE_INFINITY;

	for (let t = 0; t < triCount; t++) {
		const base = 84 + t * 50 + 12;
		for (let v = 0; v < 3; v++) {
			const off = base + v * 12;
			const x = view.getFloat32(off, true);
			const y = view.getFloat32(off + 4, true);
			const z = view.getFloat32(off + 8, true);
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;
			if (z < minZ) minZ = z;
			if (z > maxZ) maxZ = z;
		}
	}

	const dx = Number.isFinite(maxX - minX) ? maxX - minX : 0;
	const dy = Number.isFinite(maxY - minY) ? maxY - minY : 0;
	const dz = Number.isFinite(maxZ - minZ) ? maxZ - minZ : 0;
	const maxExtent = Math.max(dx, dy, dz, 1e-5);
	const scale = 2.0 / maxExtent;
	const cx = (minX + maxX) * 0.5;
	const cz = (minZ + maxZ) * 0.5;
	const baseY = Number.isFinite(minY) ? minY : 0;

	const out = new Float32Array(triCount * 18);
	let ptr = 0;

	for (let t = 0; t < triCount; t++) {
		const off = 84 + t * 50;
		let nx = view.getFloat32(off, true);
		let ny = view.getFloat32(off + 4, true);
		let nz = view.getFloat32(off + 8, true);

		const x0 = (view.getFloat32(off + 12, true) - cx) * scale;
		const y0 = (view.getFloat32(off + 16, true) - baseY) * scale;
		const z0 = (view.getFloat32(off + 20, true) - cz) * scale;

		const x1 = (view.getFloat32(off + 24, true) - cx) * scale;
		const y1 = (view.getFloat32(off + 28, true) - baseY) * scale;
		const z1 = (view.getFloat32(off + 32, true) - cz) * scale;

		const x2 = (view.getFloat32(off + 36, true) - cx) * scale;
		const y2 = (view.getFloat32(off + 40, true) - baseY) * scale;
		const z2 = (view.getFloat32(off + 44, true) - cz) * scale;

		const nLenSq = nx * nx + ny * ny + nz * nz;
		if (!Number.isFinite(nLenSq) || nLenSq < 1e-12) {
			const ux = x1 - x0;
			const uy = y1 - y0;
			const uz = z1 - z0;
			const vx = x2 - x0;
			const vy = y2 - y0;
			const vz = z2 - z0;
			nx = uy * vz - uz * vy;
			ny = uz * vx - ux * vz;
			nz = ux * vy - uy * vx;
		}
		const invLen = 1 / (Math.hypot(nx, ny, nz) || 1);
		nx *= invLen;
		ny *= invLen;
		nz *= invLen;

		out[ptr++] = x0;
		out[ptr++] = y0;
		out[ptr++] = z0;
		out[ptr++] = nx;
		out[ptr++] = ny;
		out[ptr++] = nz;

		out[ptr++] = x1;
		out[ptr++] = y1;
		out[ptr++] = z1;
		out[ptr++] = nx;
		out[ptr++] = ny;
		out[ptr++] = nz;

		out[ptr++] = x2;
		out[ptr++] = y2;
		out[ptr++] = z2;
		out[ptr++] = nx;
		out[ptr++] = ny;
		out[ptr++] = nz;
	}

	return {
		vertices: out,
		triangles: triCount,
		size: [dx, dy, dz],
		normHeight: dy * scale,
	};
}

/** Zero-substring-allocation byte-level ASCII STL float scanner. */
function parseAsciiStl(bytes: Uint8Array): ParsedCadMesh {
	let coords = new Float32Array(1024 * 9);
	let coordCount = 0;
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let minZ = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	let maxZ = Number.NEGATIVE_INFINITY;

	const n = bytes.length;
	let i = 0;

	const readFloat = (): number => {
		while (i < n && bytes[i]! <= 32) i++;
		if (i >= n) return Number.NaN;
		let sign = 1;
		if (bytes[i] === 45) {
			sign = -1;
			i++;
		} else if (bytes[i] === 43) {
			i++;
		}
		let intPart = 0;
		let hasDigits = false;
		while (i < n) {
			const c = bytes[i]! - 48;
			if (c < 0 || c > 9) break;
			hasDigits = true;
			intPart = intPart * 10 + c;
			i++;
		}
		let fracPart = 0;
		let fracDiv = 1;
		if (i < n && bytes[i] === 46) {
			i++;
			while (i < n) {
				const c = bytes[i]! - 48;
				if (c < 0 || c > 9) break;
				hasDigits = true;
				fracPart = fracPart * 10 + c;
				fracDiv *= 10;
				i++;
			}
		}
		if (!hasDigits) return Number.NaN;
		let val = sign * (intPart + fracPart / fracDiv);
		if (i < n && (bytes[i] === 101 || bytes[i] === 69)) {
			i++;
			let expSign = 1;
			if (i < n && bytes[i] === 45) {
				expSign = -1;
				i++;
			} else if (i < n && bytes[i] === 43) {
				i++;
			}
			let exp = 0;
			while (i < n) {
				const c = bytes[i]! - 48;
				if (c < 0 || c > 9) break;
				exp = exp * 10 + c;
				i++;
			}
			val *= 10 ** (expSign * exp);
		}
		return val;
	};

	while (i + 7 < n) {
		if (
			bytes[i] === 118 &&
			bytes[i + 1] === 101 &&
			bytes[i + 2] === 114 &&
			bytes[i + 3] === 116 &&
			bytes[i + 4] === 101 &&
			bytes[i + 5] === 120 &&
			bytes[i + 6]! <= 32 &&
			(i === 0 || bytes[i - 1]! <= 32)
		) {
			i += 6;
			const x = readFloat();
			const y = readFloat();
			const z = readFloat();
			if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
				if (coordCount + 3 > coords.length) {
					const grown = new Float32Array(coords.length * 2);
					grown.set(coords);
					coords = grown;
				}
				coords[coordCount++] = x;
				coords[coordCount++] = y;
				coords[coordCount++] = z;
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
				if (z < minZ) minZ = z;
				if (z > maxZ) maxZ = z;
			}
			continue;
		}
		i++;
	}

	const triCount = Math.floor(coordCount / 9);
	if (triCount === 0) {
		return { vertices: new Float32Array(0), triangles: 0, size: [0, 0, 0], normHeight: 0 };
	}

	return normalizeTriangleSoup(coords.subarray(0, triCount * 9), undefined, undefined, [
		minX,
		minY,
		minZ,
		maxX,
		maxY,
		maxZ,
	]);
}

export function parseObjBuffer(buffer: ArrayBuffer): ParsedCadMesh {
	const text = new TextDecoder().decode(buffer);
	const positions: number[] = [];
	const normals: number[] = [];
	const triPos: number[] = [];
	const triNrm: number[] = [];
	let hasAllNormals = true;

	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		if (line.startsWith("v ")) {
			const parts = line.slice(2).trim().split(/\s+/);
			if (parts.length >= 3) {
				positions.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
			}
		} else if (line.startsWith("vn ")) {
			const parts = line.slice(3).trim().split(/\s+/);
			if (parts.length >= 3) {
				normals.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
			}
		} else if (line.startsWith("f ")) {
			const tokens = line.slice(2).trim().split(/\s+/);
			if (tokens.length < 3) continue;
			const vCount = positions.length / 3;
			const nCount = normals.length / 3;
			const parsedVerts = tokens.map((tok) => {
				const segs = tok.split("/");
				const rawV = Number.parseInt(segs[0] ?? "0", 10);
				const rawN = segs[2] ? Number.parseInt(segs[2], 10) : 0;
				const vi = rawV < 0 ? vCount + rawV : rawV - 1;
				const ni = rawN === 0 ? -1 : rawN < 0 ? nCount + rawN : rawN - 1;
				return { vi, ni };
			});
			const v0 = parsedVerts[0]!;
			for (let k = 1; k + 1 < parsedVerts.length; k++) {
				const v1 = parsedVerts[k]!;
				const v2 = parsedVerts[k + 1]!;
				for (const vert of [v0, v1, v2]) {
					if (vert.vi < 0 || vert.vi >= vCount) continue;
					triPos.push(positions[vert.vi * 3]!, positions[vert.vi * 3 + 1]!, positions[vert.vi * 3 + 2]!);
					if (vert.ni >= 0 && vert.ni < nCount) {
						triNrm.push(normals[vert.ni * 3]!, normals[vert.ni * 3 + 1]!, normals[vert.ni * 3 + 2]!);
					} else {
						hasAllNormals = false;
					}
				}
			}
		}
	}

	if (triPos.length < 9) {
		return { vertices: new Float32Array(0), triangles: 0, size: [0, 0, 0], normHeight: 0 };
	}
	return normalizeTriangleSoup(
		Float32Array.from(triPos),
		hasAllNormals && triNrm.length === triPos.length ? Float32Array.from(triNrm) : undefined,
	);
}

const MAX_PLY_ROWS = 2_000_000;
const MAX_PLY_LIST_ITEMS = 65_536;
const MAX_PLY_TRIANGLES = 250_000;
const MAX_PLY_ASCII_ROW_LENGTH = 2 * 1024 * 1024;

function plyListCount(count: number, remaining: number): number {
	if (!Number.isSafeInteger(count) || count < 0 || count > MAX_PLY_LIST_ITEMS) {
		throw new Error("PLY list count exceeds limit or is invalid");
	}
	if (count > remaining) throw new Error("Truncated PLY list");
	return count;
}

export function parsePlyBuffer(buffer: ArrayBuffer): ParsedCadMesh {
	const bytes = new Uint8Array(buffer);
	const headerLimit = Math.min(bytes.length, 65536);
	const headerProbe = new TextDecoder("latin1").decode(bytes.subarray(0, headerLimit));
	const endMatch = /\bend_header\r?\n/.exec(headerProbe);
	if (!endMatch || !headerProbe.startsWith("ply")) {
		throw new Error("Invalid PLY header");
	}
	const bodyOffset = endMatch.index + endMatch[0].length;
	const headerLines = headerProbe.slice(0, endMatch.index).split(/\r?\n/);

	let format: "ascii" | "binary_little_endian" | "binary_big_endian" = "ascii";
	interface PropDef {
		readonly name: string;
		readonly isList: boolean;
		readonly countType?: string;
		readonly valueType: string;
	}
	interface ElemDef {
		readonly name: string;
		readonly count: number;
		readonly props: PropDef[];
	}
	const elements: ElemDef[] = [];
	let rowCount = 0;
	let currentElem: ElemDef | undefined;

	for (const raw of headerLines) {
		const parts = raw.trim().split(/\s+/);
		if (parts[0] === "format" && parts[1]) {
			if (parts[1] === "binary_little_endian" || parts[1] === "binary_big_endian") {
				format = parts[1];
			}
		} else if (parts[0] === "element" && parts[1] && parts[2]) {
			const count = Number(parts[2]);
			rowCount += count;
			if (!/^\d+$/.test(parts[2]) || !Number.isSafeInteger(count) || rowCount > MAX_PLY_ROWS) {
				throw new Error("PLY element count exceeds limit or is invalid");
			}
			currentElem = { name: parts[1], count, props: [] };
			elements.push(currentElem);
		} else if (parts[0] === "property" && currentElem) {
			if (parts[1] === "list" && parts[2] && parts[3] && parts[4]) {
				currentElem.props.push({ name: parts[4], isList: true, countType: parts[2], valueType: parts[3] });
			} else if (parts[1] && parts[2]) {
				currentElem.props.push({ name: parts[2], isList: false, valueType: parts[1] });
			}
		}
	}

	const vertElem = elements.find((e) => e.name === "vertex");
	const faceElem = elements.find((e) => e.name === "face");
	if (!vertElem || vertElem.count === 0) {
		return { vertices: new Float32Array(0), triangles: 0, size: [0, 0, 0], normHeight: 0 };
	}

	// Each declared property must consume at least one byte (a scalar or a list count).
	// Validate even ignored elements before allocating the vertex arrays.
	const minimumBodyBytes = elements.reduce((sum, elem) => sum + elem.count * Math.max(1, elem.props.length), 0);
	if (minimumBodyBytes > bytes.length - bodyOffset || elements.some((elem) => elem.count && !elem.props.length)) {
		throw new Error("Truncated PLY body or missing element properties");
	}

	const vPos = new Float32Array(vertElem.count * 3);
	const hasNrm = ["nx", "ny", "nz"].every((n) => vertElem.props.some((p) => p.name === n));
	const vNrm = hasNrm ? new Float32Array(vertElem.count * 3) : undefined;
	const hasCol = ["red", "green", "blue"].every((n) => vertElem.props.some((p) => p.name === n));
	const vCol = hasCol ? new Uint8Array(vertElem.count * 4) : undefined;

	const triPos: number[] = [];
	const triNrm: number[] = [];
	const triCol: number[] = [];

	let triangleCount = 0;
	const emitFace = (indices: readonly number[]) => {
		if (indices.length < 3) return;
		triangleCount += indices.length - 2;
		if (triangleCount > MAX_PLY_TRIANGLES) throw new Error("PLY triangle limit exceeded");
		const i0 = indices[0]!;
		for (let k = 1; k + 1 < indices.length; k++) {
			const i1 = indices[k]!;
			const i2 = indices[k + 1]!;
			if (![i0, i1, i2].every((idx) => Number.isInteger(idx) && idx >= 0 && idx < vertElem.count)) {
				continue;
			}
			for (const vi of [i0, i1, i2]) {
				triPos.push(vPos[vi * 3]!, vPos[vi * 3 + 1]!, vPos[vi * 3 + 2]!);
				if (vNrm) triNrm.push(vNrm[vi * 3]!, vNrm[vi * 3 + 1]!, vNrm[vi * 3 + 2]!);
				if (vCol) triCol.push(vCol[vi * 4]!, vCol[vi * 4 + 1]!, vCol[vi * 4 + 2]!, 255);
			}
		}
	};

	if (format === "ascii") {
		const body = new TextDecoder().decode(bytes.subarray(bodyOffset));
		let lineStart = 0;
		const nextLine = (): string[] => {
			while (lineStart < body.length) {
				const newline = body.indexOf("\n", lineStart);
				const end = newline < 0 ? body.length : newline;
				if (end - lineStart > MAX_PLY_ASCII_ROW_LENGTH) throw new Error("PLY row length limit exceeded");
				const trimmed = body.slice(lineStart, end).trim();
				lineStart = end + 1;
				if (trimmed && !trimmed.startsWith("comment")) return trimmed.split(/\s+/);
			}
			throw new Error("Truncated PLY body");
		};
		for (const elem of elements) {
			if (elem === vertElem) {
				const idxOf = (name: string) => elem.props.findIndex((p) => p.name === name);
				const ix = idxOf("x");
				const iy = idxOf("y");
				const iz = idxOf("z");
				const inx = idxOf("nx");
				const iny = idxOf("ny");
				const inz = idxOf("nz");
				const ir = idxOf("red");
				const ig = idxOf("green");
				const ib = idxOf("blue");
				for (let v = 0; v < elem.count; v++) {
					const row = nextLine();
					vPos[v * 3] = Number(row[ix] ?? 0);
					vPos[v * 3 + 1] = Number(row[iy] ?? 0);
					vPos[v * 3 + 2] = Number(row[iz] ?? 0);
					if (vNrm) {
						vNrm[v * 3] = Number(row[inx] ?? 0);
						vNrm[v * 3 + 1] = Number(row[iny] ?? 0);
						vNrm[v * 3 + 2] = Number(row[inz] ?? 0);
					}
					if (vCol) {
						vCol[v * 4] = Number(row[ir] ?? 180);
						vCol[v * 4 + 1] = Number(row[ig] ?? 180);
						vCol[v * 4 + 2] = Number(row[ib] ?? 180);
						vCol[v * 4 + 3] = 255;
					}
				}
			} else if (elem === faceElem) {
				for (let f = 0; f < elem.count; f++) {
					const row = nextLine();
					const n = plyListCount(Number(row[0]), row.length - 1);
					if (n >= 3) {
						const idxs: number[] = [];
						for (let j = 0; j < n; j++) idxs.push(Number(row[j + 1]));
						emitFace(idxs);
					}
				}
			} else {
				for (let skip = 0; skip < elem.count; skip++) nextLine();
			}
		}
	} else {
		const little = format === "binary_little_endian";
		const dv = new DataView(buffer, bodyOffset);
		let off = 0;
		const readScalar = (t: string): number => {
			switch (t) {
				case "char":
				case "int8": {
					const v = dv.getInt8(off);
					off += 1;
					return v;
				}
				case "uchar":
				case "uint8": {
					const v = dv.getUint8(off);
					off += 1;
					return v;
				}
				case "short":
				case "int16": {
					const v = dv.getInt16(off, little);
					off += 2;
					return v;
				}
				case "ushort":
				case "uint16": {
					const v = dv.getUint16(off, little);
					off += 2;
					return v;
				}
				case "int":
				case "int32": {
					const v = dv.getInt32(off, little);
					off += 4;
					return v;
				}
				case "uint":
				case "uint32": {
					const v = dv.getUint32(off, little);
					off += 4;
					return v;
				}
				case "double":
				case "float64": {
					const v = dv.getFloat64(off, little);
					off += 8;
					return v;
				}
				default: {
					const v = dv.getFloat32(off, little);
					off += 4;
					return v;
				}
			}
		};

		for (const elem of elements) {
			for (let idx = 0; idx < elem.count; idx++) {
				let x = 0;
				let y = 0;
				let z = 0;
				let nx = 0;
				let ny = 0;
				let nz = 0;
				let cr = 180;
				let cg = 180;
				let cb = 180;
				for (const prop of elem.props) {
					if (prop.isList) {
						const count = plyListCount(readScalar(prop.countType ?? "uchar"), dv.byteLength - off);
						const listVals =
							elem === faceElem && (prop.name === "vertex_indices" || prop.name === "vertex_index")
								? ([] as number[])
								: undefined;
						for (let j = 0; j < count; j++) {
							const val = readScalar(prop.valueType);
							listVals?.push(val);
						}
						if (listVals) emitFace(listVals);
					} else {
						const val = readScalar(prop.valueType);
						if (elem === vertElem) {
							if (prop.name === "x") x = val;
							else if (prop.name === "y") y = val;
							else if (prop.name === "z") z = val;
							else if (prop.name === "nx") nx = val;
							else if (prop.name === "ny") ny = val;
							else if (prop.name === "nz") nz = val;
							else if (prop.name === "red") cr = val;
							else if (prop.name === "green") cg = val;
							else if (prop.name === "blue") cb = val;
						}
					}
				}
				if (elem === vertElem) {
					vPos[idx * 3] = x;
					vPos[idx * 3 + 1] = y;
					vPos[idx * 3 + 2] = z;
					if (vNrm) {
						vNrm[idx * 3] = nx;
						vNrm[idx * 3 + 1] = ny;
						vNrm[idx * 3 + 2] = nz;
					}
					if (vCol) {
						vCol[idx * 4] = cr;
						vCol[idx * 4 + 1] = cg;
						vCol[idx * 4 + 2] = cb;
						vCol[idx * 4 + 3] = 255;
					}
				}
			}
		}
	}

	if (triPos.length < 9) {
		return { vertices: new Float32Array(0), triangles: 0, size: [0, 0, 0], normHeight: 0 };
	}

	return normalizeTriangleSoup(
		Float32Array.from(triPos),
		vNrm && triNrm.length === triPos.length ? Float32Array.from(triNrm) : undefined,
		vCol && triCol.length === (triPos.length / 3) * 4 ? Uint8Array.from(triCol) : undefined,
	);
}

function normalizeTriangleSoup(
	coords: Float32Array,
	normals?: Float32Array,
	colors?: Uint8Array,
	precomputedBounds?: readonly [number, number, number, number, number, number],
): ParsedCadMesh {
	const triCount = Math.floor(coords.length / 9);
	if (triCount === 0) {
		return { vertices: new Float32Array(0), triangles: 0, size: [0, 0, 0], normHeight: 0 };
	}
	let [minX, minY, minZ, maxX, maxY, maxZ] = precomputedBounds ?? [
		Number.POSITIVE_INFINITY,
		Number.POSITIVE_INFINITY,
		Number.POSITIVE_INFINITY,
		Number.NEGATIVE_INFINITY,
		Number.NEGATIVE_INFINITY,
		Number.NEGATIVE_INFINITY,
	];
	if (!precomputedBounds) {
		for (let i = 0; i < triCount * 9; i += 3) {
			const x = coords[i]!;
			const y = coords[i + 1]!;
			const z = coords[i + 2]!;
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;
			if (z < minZ) minZ = z;
			if (z > maxZ) maxZ = z;
		}
	}

	const dx = maxX - minX;
	const dy = maxY - minY;
	const dz = maxZ - minZ;
	const maxExtent = Math.max(dx, dy, dz, 1e-5);
	const scale = 2.0 / maxExtent;
	const cx = (minX + maxX) * 0.5;
	const cz = (minZ + maxZ) * 0.5;

	const out = new Float32Array(triCount * 18);
	let ptr = 0;
	for (let t = 0; t < triCount; t++) {
		const b = t * 9;
		const x0 = (coords[b]! - cx) * scale;
		const y0 = (coords[b + 1]! - minY) * scale;
		const z0 = (coords[b + 2]! - cz) * scale;
		const x1 = (coords[b + 3]! - cx) * scale;
		const y1 = (coords[b + 4]! - minY) * scale;
		const z1 = (coords[b + 5]! - cz) * scale;
		const x2 = (coords[b + 6]! - cx) * scale;
		const y2 = (coords[b + 7]! - minY) * scale;
		const z2 = (coords[b + 8]! - cz) * scale;

		let fnx = 0;
		let fny = 1;
		let fnz = 0;
		if (!normals) {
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

		const pts: readonly [number, number, number, number][] = [
			[x0, y0, z0, b],
			[x1, y1, z1, b + 3],
			[x2, y2, z2, b + 6],
		];
		for (const [px, py, pz, nb] of pts) {
			out[ptr++] = px;
			out[ptr++] = py;
			out[ptr++] = pz;
			if (normals) {
				let nx = normals[nb]!;
				let ny = normals[nb + 1]!;
				let nz = normals[nb + 2]!;
				const inv = 1 / (Math.hypot(nx, ny, nz) || 1);
				nx *= inv;
				ny *= inv;
				nz *= inv;
				out[ptr++] = nx;
				out[ptr++] = ny;
				out[ptr++] = nz;
			} else {
				out[ptr++] = fnx;
				out[ptr++] = fny;
				out[ptr++] = fnz;
			}
		}
	}

	return {
		vertices: out,
		...(colors ? { colors } : {}),
		triangles: triCount,
		size: [dx, dy, dz],
		normHeight: dy * scale,
	};
}

export function isBrepCadExtension(ext: string): boolean {
	const clean = ext.replace(/^\./, "").toLowerCase();
	return clean === "step" || clean === "stp" || clean === "p21" || clean === "iges" || clean === "igs";
}

export async function parseCadMeshByExtension(
	ext: string,
	buffer: ArrayBuffer,
	tessellateBrep: (bytes: Uint8Array) => Promise<ExtractedStepMesh>,
): Promise<ParsedCadMesh> {
	const clean = ext.replace(/^\./, "").toLowerCase();
	if (isBrepCadExtension(clean)) {
		const mesh = await tessellateBrep(new Uint8Array(buffer));
		return {
			vertices: mesh.vertices,
			...(mesh.colors ? { colors: mesh.colors } : {}),
			triangles: mesh.triangles,
			size: mesh.size,
			normHeight: mesh.normHeight,
			solids: mesh.solids,
		};
	}
	if (clean === "glb" || clean === "gltf") {
		const mesh = parseGltfContainerMesh(new Uint8Array(buffer));
		return {
			vertices: mesh.vertices,
			...(mesh.colors ? { colors: mesh.colors } : {}),
			triangles: mesh.triangles,
			size: mesh.size,
			normHeight: mesh.normHeight,
			...(mesh.solids > 0 ? { solids: mesh.solids } : {}),
		};
	}
	if (clean === "obj") {
		return parseObjBuffer(buffer);
	}
	if (clean === "ply") {
		return parsePlyBuffer(buffer);
	}
	return parseStlBuffer(buffer);
}
