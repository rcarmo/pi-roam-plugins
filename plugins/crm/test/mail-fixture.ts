import { crc32, deflateSync } from "node:zlib";
import { type PDFArray, PDFDocument, PDFName, PDFString, rgb, StandardFonts } from "pdf-lib";

export function mailMime(files: readonly { name: string; mime: string; data: Uint8Array }[], html: string) {
	const parts = [
		"From: Fixture <sender@example.test>",
		"To: Recipient <reader@example.test>",
		"Subject: Search result report",
		"MIME-Version: 1.0",
		'Content-Type: multipart/mixed; boundary="crm-mail-fixture-mixed"',
		"",
		"--crm-mail-fixture-mixed",
		'Content-Type: multipart/alternative; boundary="crm-mail-fixture-body"',
		"",
		"--crm-mail-fixture-body",
		"Content-Type: text/plain; charset=utf-8",
		"",
		"Stored plain fixture body.",
		"--crm-mail-fixture-body",
		"Content-Type: text/html; charset=utf-8",
		"",
		html,
		"--crm-mail-fixture-body--",
	];
	for (const { name, mime, data } of files)
		parts.push(
			"--crm-mail-fixture-mixed",
			`Content-Type: ${mime}`,
			`Content-Disposition: attachment; filename="${name}"`,
			"Content-Transfer-Encoding: base64",
			"",
			Buffer.from(data).toString("base64"),
		);
	parts.push("--crm-mail-fixture-mixed--", "");
	return Buffer.from(parts.join("\r\n"));
}

export function fixturePng(width = 1, height = 1, raster = Buffer.from([0, 0x20, 0x30, 0x40])) {
	const chunk = (name: string, payload: Buffer) => {
		const data = Buffer.alloc(payload.length + 12);
		data.writeUInt32BE(payload.length);
		data.write(name, 4, "ascii");
		payload.copy(data, 8);
		data.writeUInt32BE(crc32(data.subarray(4, -4)), data.length - 4);
		return data;
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(width);
	head.writeUInt32BE(height, 4);
	head[8] = 8;
	head[9] = 2;
	return Buffer.concat([
		Buffer.from("89504e470d0a1a0a", "hex"),
		chunk("IHDR", head),
		chunk("IDAT", deflateSync(raster)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

export async function fixturePdf(url: string, pages = 2, width = 300) {
	const doc = await PDFDocument.create();
	const form = doc.getForm();
	const text = form.createTextField("Synthetic form field");
	const font = await doc.embedFont(StandardFonts.Helvetica);
	for (let index = 0; index < pages; index++) {
		const page = doc.addPage([width, 200]);
		page.drawRectangle({ x: 0, y: 0, width: 20, height: 20, color: rgb(0, 0, 0) });
		page.drawText(`Synthetic PDF page ${index + 1}`, { x: 30, y: 100, font });
		if (index !== 0) continue;
		const destination = doc.context.obj({ S: "URI", URI: PDFString.of(url) });
		const link = doc.context.register(
			doc.context.obj({
				Type: "Annot",
				Subtype: "Link",
				Rect: [0, 0, 300, 200],
				A: destination,
			}),
		);
		page.node.addAnnot(link);
		doc.catalog.set(PDFName.of("OpenAction"), destination);
		text.setText("Fixture form text");
		text.addToPage(page, { x: 30, y: 30, width: 100, height: 20 });
		assertAnnotationShape(page.node.Annots());
	}
	return doc.save({ useObjectStreams: false });
}

function assertAnnotationShape(annotations: PDFArray | undefined) {
	if (annotations?.size() !== 2) throw new Error("Synthetic PDF annotations were not written");
}
