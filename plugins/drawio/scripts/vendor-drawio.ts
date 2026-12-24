import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { type Entry, fromBufferPromise } from "yauzl";
import { assetMime, CLIENT_ARCHIVE, DRAWIO_VERSION, MAX_ENTRY_BYTES, REQUIRED_ASSETS } from "../client-archive.ts";

// Pin these against https://api.github.com/repos/jgraph/drawio/releases/tags/v31.4.2 before changing the version.
const SOURCE_BYTES = 53_634_352;
const SOURCE_SHA256 = "cfc35c3da0ad40f7b16f163e60eaef75b267919a97f939f6bf2f6f2ee608239b";
const GITHUB_RECOMMENDED_MAX = 50 * 1024 * 1024;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const source = process.argv[2];
if (!source || process.argv.length !== 3) throw new Error("Pass the local path of the verified upstream draw.war.");
const war = await readFile(source);
if (war.length !== SOURCE_BYTES || sha256(war) !== SOURCE_SHA256) {
	throw new Error(`Draw.io ${DRAWIO_VERSION} WAR does not match the pinned upstream bytes.`);
}

const zip = await fromBufferPromise(war, { autoClose: false, lazyEntries: true, strictFileNames: true });
const entries = new Map<string, Entry>();
for await (const entry of zip.eachEntry()) {
	if (!assetMime(entry.fileName) || entry.uncompressedSize > MAX_ENTRY_BYTES || !entry.canDecodeFileData()) continue;
	if (entries.has(entry.fileName)) throw new Error(`Duplicate WAR asset ${entry.fileName}.`);
	entries.set(entry.fileName, entry);
}
for (const name of REQUIRED_ASSETS) {
	if (!entries.has(name)) throw new Error(`Missing WAR asset ${name}.`);
}
const app = entries.get("js/app.min.js");
if (!app) throw new Error("Missing app.min.js.");
const appSource = (await buffer(await zip.openReadStreamPromise(app))).toString("utf8");
if (
	!appSource.includes(`EditorUi.VERSION="${DRAWIO_VERSION}"`) ||
	!appSource.includes(`mxClient={VERSION:"${DRAWIO_VERSION}"`)
) {
	throw new Error(`Editor bundle does not identify itself as version ${DRAWIO_VERSION}.`);
}

// Emit a plain ZIP in ASCII path order, with a fixed DOS date and no extras, comments or data descriptors.
// Copy the pinned WAR's stored/deflated payloads verbatim so zlib versions cannot change the result.
const locals: Buffer[] = [];
const directory: Buffer[] = [];
let offset = 0;
let directoryBytes = 0;
for (const name of [...entries.keys()].sort()) {
	const entry = entries.get(name);
	if (!entry) throw new Error(`Missing WAR entry ${name}.`);
	const path = Buffer.from(name, "ascii");
	const { fileDataStart } = await zip.readLocalFileHeaderPromise(entry, { minimal: true });
	const data = war.subarray(fileDataStart, fileDataStart + entry.compressedSize);
	if (data.length !== entry.compressedSize) throw new Error(`Truncated WAR asset ${name}.`);

	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50, 0); // local file header
	local.writeUInt16LE(20, 4); // ZIP 2.0
	local.writeUInt16LE(entry.compressionMethod, 8);
	local.writeUInt16LE(0x21, 12); // 1980-01-01
	local.writeUInt32LE(entry.crc32, 14);
	local.writeUInt32LE(data.length, 18);
	local.writeUInt32LE(entry.uncompressedSize, 22);
	local.writeUInt16LE(path.length, 26);
	locals.push(local, path, data);

	const central = Buffer.alloc(46);
	central.writeUInt32LE(0x02014b50, 0); // central directory header
	central.writeUInt16LE(20, 4); // ZIP 2.0, DOS
	local.copy(central, 6, 4);
	central.writeUInt32LE(offset, 42);
	directory.push(central, path);
	offset += local.length + path.length + data.length;
	directoryBytes += central.length + path.length;
}
zip.close();
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); // end of central directory
end.writeUInt16LE(entries.size, 8);
end.writeUInt16LE(entries.size, 10);
end.writeUInt32LE(directoryBytes, 12);
end.writeUInt32LE(offset, 16);
const bytes = Buffer.concat([...locals, ...directory, end]);
if (bytes.length >= GITHUB_RECOMMENDED_MAX) throw new Error("Client ZIP exceeds GitHub's 50 MiB recommendation.");

const output = new URL(`../${CLIENT_ARCHIVE}`, import.meta.url);
await mkdir(new URL("./", output), { recursive: true });
await writeFile(output, bytes);
console.log(`${CLIENT_ARCHIVE}: ${bytes.length} bytes, ${entries.size} entries, SHA-256 ${sha256(bytes)}`);
