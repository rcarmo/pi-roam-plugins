import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { configureBookBrowserCache } from "./browser-cache.ts";
import { buildBook } from "./build-book.ts";
import { stageBookMarkup } from "./md2book.ts";
import { readStructure } from "./structure.ts";
import { stageBookGraphics } from "./theme.ts";
import { verifyBookCopy } from "./verify.ts";

const ROOT = resolve(import.meta.dir, "../../..");
export const BOOK_PDF = "pi-roam-architecture.pdf";
export const BOOK_PAGES = 66;

/** BOOK_PUBLISHED_AT accepts an ISO 8601 date-time with Z or a numeric UTC offset. */
export function bookPublicationLabel(value = process.env.BOOK_PUBLISHED_AT) {
	const time = value === undefined ? new Date() : new Date(value);
	if (
		value !== undefined &&
		(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value) ||
			!Number.isFinite(time.getTime()))
	) {
		throw new Error("BOOK_PUBLISHED_AT must be an ISO 8601 date-time with a UTC offset, e.g. 2026-01-02T03:04:00Z");
	}
	return `Last published at ${time.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** All transient inputs and PDF checks run outside the canonical source tree. */
export async function buildBookArtifacts() {
	const publicationLabel = bookPublicationLabel();
	const browserOptions = configureBookBrowserCache();
	const stage = mkdtempSync(join(tmpdir(), "pi-roam-book-"));
	try {
		cpSync(join(ROOT, "book"), stage, { recursive: true });
		const memo = await Bun.file(join(stage, "memo.md")).text();
		const structure = readStructure(memo);
		const decorations = await stageBookGraphics(stage, structure);
		await stageBookMarkup(stage, publicationLabel);
		const result = await buildBook(join(stage, "manual.json"), browserOptions);
		const { audit, pdfBytes, standaloneHtml, sourcesManifest } = result;
		verifyBookCopy(memo, sourcesManifest.claims, sourcesManifest.sources, standaloneHtml);
		if (
			!audit.passed ||
			audit.errors.length ||
			audit.warnings.length ||
			audit.layout.errors.length ||
			!audit.tagged ||
			audit.pages !== BOOK_PAGES ||
			String(audit.summaryPages) !== "2"
		) {
			throw new Error(
				`Book pagination audit failed: ${JSON.stringify({ pages: audit.pages, summary: audit.summaryPages, errors: audit.errors, warnings: audit.warnings })}`,
			);
		}
		if (
			audit.diagramMinimumPt === null ||
			audit.diagramMinimumPt < 6.95 ||
			!audit.layout.fonts.length ||
			audit.layout.fonts.some((f) => f.status !== "loaded")
		)
			throw new Error("Book font audit failed");
		for (const page of audit.layout.pages) {
			if (page.kind === "body" && page.density < 0.33)
				throw new Error(`Sparse book page ${page.page}: ${page.density}`);
		}
		const pdftotext = Bun.which("pdftotext");
		if (pdftotext) {
			const pdfPath = join(stage, BOOK_PDF);
			writeFileSync(pdfPath, pdfBytes);
			const text = spawnSync(pdftotext, [pdfPath, "-"], { encoding: "utf8" });
			if (text.status !== 0) throw new Error(`Book text extraction failed: ${text.stderr}`);
			for (const phrase of [
				structure.meta.title,
				publicationLabel,
				...structure.parts.map((part) => part.title),
				"Sources and versions",
			]) {
				if (!phrase || !text.stdout.includes(phrase)) throw new Error(`Searchable PDF text missing: ${phrase}`);
			}
		}
		return { ...result, structure, decorations, publicationLabel };
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}

export type BookArtifacts = Awaited<ReturnType<typeof buildBookArtifacts>>;

export function publishBookPdf(out: string, pdfBytes: Uint8Array) {
	const dir = join(out, "book");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, BOOK_PDF), pdfBytes);
}

if (import.meta.main) {
	const { pdfBytes, audit, citedSources } = await buildBookArtifacts();
	if (audit.diagramMinimumPt === null) throw new Error("Missing book diagram font metric");
	publishBookPdf(join(ROOT, "docs"), pdfBytes);
	console.log(
		`Built docs/book/${BOOK_PDF}: ${audit.pages} pages, ${pdfBytes.length} bytes, ${citedSources.length} sources, ${audit.diagramMinimumPt.toFixed(2)} pt minimum diagram text.`,
	);
}
