// Write cell edits into an existing .xlsx/.xlsm file by patching only the edited <c> elements of the sheet XML.
// Everything else in the package (styles, charts, pivot tables, macros, ...) is kept byte for byte, which a
// full rewrite with SheetJS Community Edition would not do.
import * as XLSX from "xlsx";

export interface CellEdit {
	sheetName: string;
	// Zero-based absolute position in the sheet.
	row: number;
	col: number;
	value: string;
}

type Zip = any;

const CFB = XLSX.CFB;
const NUMBER_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

export function isNumberText(value: string): boolean {
	return NUMBER_RE.test(value);
}

export function patchWorkbook(data: Uint8Array, edits: CellEdit[]): Uint8Array {
	const zip: Zip = CFB.read(Buffer.from(data), { type: "buffer" });
	const sheetPaths = resolveSheetPaths(zip);

	const bySheet = new Map<string, CellEdit[]>();
	for (const edit of edits) {
		const list = bySheet.get(edit.sheetName) ?? [];
		list.push(edit);
		bySheet.set(edit.sheetName, list);
	}
	for (const [sheetName, sheetEdits] of bySheet) {
		const sheetPath = sheetPaths.get(sheetName);
		if (!sheetPath) {
			throw new Error(`Sheet "${sheetName}" not found in the workbook.`);
		}
		let xml = readText(zip, sheetPath);
		for (const edit of sheetEdits) {
			xml = setCell(xml, edit);
		}
		xml = expandDimension(xml, sheetEdits.filter(edit => edit.value !== ""));
		writeText(zip, sheetPath, xml);
	}
	forceRecalculation(zip);
	return CFB.write(zip, { type: "buffer", fileType: "zip", compression: true });
}

function readText(zip: Zip, path: string): string {
	const entry = CFB.find(zip, path);
	if (!entry) {
		throw new Error(`Missing ${path} in the workbook.`);
	}
	return Buffer.from(entry.content).toString("utf8");
}

function writeText(zip: Zip, path: string, text: string) {
	const entry = CFB.find(zip, path);
	entry.content = Buffer.from(text, "utf8");
	entry.size = entry.content.length;
}

/** Map sheet name -> path of its XML part, using workbook.xml and its relationships. */
function resolveSheetPaths(zip: Zip): Map<string, string> {
	const workbook = readText(zip, "/xl/workbook.xml");
	const rels = readText(zip, "/xl/_rels/workbook.xml.rels");
	const targets = new Map<string, string>();
	for (const match of rels.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) {
		const id = attr(match[0], "Id");
		const target = attr(match[0], "Target");
		if (id && target) {
			targets.set(id, target.startsWith("/") ? target : `/xl/${target}`);
		}
	}
	const paths = new Map<string, string>();
	for (const match of workbook.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)) {
		const name = attr(match[0], "name");
		const relId = /\s\w+:id\s*=\s*["']([^"']*)["']/.exec(match[0])?.[1];
		const target = relId && targets.get(relId);
		if (name !== undefined && target) {
			paths.set(unescapeXml(name), target);
		}
	}
	return paths;
}

function attr(tag: string, name: string): string | undefined {
	return new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1];
}

function columnName(index: number): string {
	let name = "";
	for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
		name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
	}
	return name;
}

function columnIndex(name: string): number {
	let index = 0;
	for (const ch of name) {
		index = index * 26 + (ch.charCodeAt(0) - 64);
	}
	return index - 1;
}

function setCell(xml: string, edit: CellEdit): string {
	const p = /<(\w+:)?sheetData\b/.exec(xml)?.[1] ?? "";
	const rowNumber = edit.row + 1;
	const ref = columnName(edit.col) + rowNumber;

	const cellRe = new RegExp(`<${p}c\\b[^>]*?\\sr=["']${ref}["'][^>]*?(?:/>|>[\\s\\S]*?</${p}c>)`);
	const existing = cellRe.exec(xml);
	if (existing) {
		const openTag = /^<[^>]*>/.exec(existing[0])![0];
		if (/<(?:\w+:)?f\b[^>]*\bt=["']shared["'][^>]*\bref=/.test(existing[0])) {
			throw new Error(`Cell ${ref} is the source of a shared formula; edit it in Excel instead.`);
		}
		const cell = cellXml(p, ref, attr(openTag, "s"), edit.value);
		return xml.slice(0, existing.index) + cell + xml.slice(existing.index + existing[0].length);
	}
	if (edit.value === "") {
		return xml;
	}

	const cell = cellXml(p, ref, undefined, edit.value);
	const rowRe = new RegExp(`<${p}row\\b[^>]*?\\sr=["']${rowNumber}["'][^>]*?(?:/>|>[\\s\\S]*?</${p}row>)`);
	const row = rowRe.exec(xml);
	if (row) {
		const rowXml = row[0];
		let newRow: string;
		if (rowXml.endsWith("/>")) {
			newRow = `${rowXml.slice(0, -2)}>${cell}</${p}row>`;
		} else {
			// Cells must stay ordered by column: insert before the first cell to the right.
			let insertAt = rowXml.lastIndexOf(`</${p}row>`);
			for (const c of rowXml.matchAll(new RegExp(`<${p}c\\b[^>]*?\\sr=["']([A-Z]+)\\d+["']`, "g"))) {
				if (columnIndex(c[1]) > edit.col) {
					insertAt = c.index!;
					break;
				}
			}
			newRow = rowXml.slice(0, insertAt) + cell + rowXml.slice(insertAt);
		}
		return xml.slice(0, row.index) + newRow + xml.slice(row.index + rowXml.length);
	}

	if (new RegExp(`<${p}row\\b(?![^>]*\\sr=)`).test(xml)) {
		throw new Error("This sheet has rows without positions; it cannot be edited here.");
	}
	const newRow = `<${p}row r="${rowNumber}">${cell}</${p}row>`;
	for (const r of xml.matchAll(new RegExp(`<${p}row\\b[^>]*?\\sr=["'](\\d+)["']`, "g"))) {
		if (Number(r[1]) > rowNumber) {
			return xml.slice(0, r.index) + newRow + xml.slice(r.index);
		}
	}
	const emptySheetData = new RegExp(`<${p}sheetData\\s*/>`);
	if (emptySheetData.test(xml)) {
		return xml.replace(emptySheetData, `<${p}sheetData>${newRow}</${p}sheetData>`);
	}
	const end = xml.indexOf(`</${p}sheetData>`);
	return xml.slice(0, end) + newRow + xml.slice(end);
}

/** Grow the <dimension> (used range) so readers that trust it also see cells written outside of it. */
function expandDimension(xml: string, edits: CellEdit[]): string {
	const dimension = /<(?:\w+:)?dimension\b[^>]*?\sref=["']([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?["']/.exec(xml);
	if (!dimension || !edits.length) {
		return xml;
	}
	const [, c1, r1, c2 = c1, r2 = r1] = dimension;
	let minCol = columnIndex(c1);
	let minRow = Number(r1) - 1;
	let maxCol = columnIndex(c2);
	let maxRow = Number(r2) - 1;
	for (const edit of edits) {
		minCol = Math.min(minCol, edit.col);
		minRow = Math.min(minRow, edit.row);
		maxCol = Math.max(maxCol, edit.col);
		maxRow = Math.max(maxRow, edit.row);
	}
	const ref = `${columnName(minCol)}${minRow + 1}:${columnName(maxCol)}${maxRow + 1}`;
	const tag = dimension[0].replace(/\sref=["'][^"']*["']/, ` ref="${ref}"`);
	return xml.replace(dimension[0], tag);
}

function cellXml(p: string, ref: string, style: string | undefined, value: string): string {
	const s = style ? ` s="${style}"` : "";
	if (value === "") {
		return `<${p}c r="${ref}"${s}/>`;
	}
	if (isNumberText(value)) {
		return `<${p}c r="${ref}"${s}><${p}v>${Number(value)}</${p}v></${p}c>`;
	}
	return `<${p}c r="${ref}"${s} t="inlineStr"><${p}is><${p}t xml:space="preserve">${escapeXml(value)}</${p}t></${p}is></${p}c>`;
}

/**
 * Formulas that depend on edited cells still hold their old cached results. Ask Excel to recalculate on open,
 * and drop the calculation chain, which may list cells whose formula was overwritten.
 */
function forceRecalculation(zip: Zip) {
	let workbook = readText(zip, "/xl/workbook.xml");
	const p = /<(\w+:)?workbook\b/.exec(workbook)?.[1] ?? "";
	const calcPr = new RegExp(`<${p}calcPr\\b[^>]*?/?>`).exec(workbook);
	if (calcPr) {
		if (!/\sfullCalcOnLoad=/.test(calcPr[0])) {
			const tag = calcPr[0].replace(/(\s*\/?>)$/, ' fullCalcOnLoad="1"$1');
			workbook = workbook.replace(calcPr[0], tag);
		}
	} else {
		// calcPr comes after sheets, externalReferences and definedNames in the schema order.
		let insertAt = -1;
		for (const tag of ["sheets", "externalReferences", "definedNames"]) {
			const close = workbook.indexOf(`</${p}${tag}>`);
			if (close >= 0) {
				insertAt = close + `</${p}${tag}>`.length;
			}
		}
		if (insertAt >= 0) {
			workbook = workbook.slice(0, insertAt) + `<${p}calcPr fullCalcOnLoad="1"/>` + workbook.slice(insertAt);
		}
	}
	writeText(zip, "/xl/workbook.xml", workbook);

	if (CFB.find(zip, "/xl/calcChain.xml")) {
		CFB.utils.cfb_del(zip, "/xl/calcChain.xml");
		const types = readText(zip, "/[Content_Types].xml");
		writeText(zip, "/[Content_Types].xml", types.replace(/<(?:\w+:)?Override\b[^>]*calcChain\.xml[^>]*\/>/g, ""));
		const rels = readText(zip, "/xl/_rels/workbook.xml.rels");
		writeText(zip, "/xl/_rels/workbook.xml.rels", rels.replace(/<(?:\w+:)?Relationship\b[^>]*calcChain\.xml[^>]*\/>/g, ""));
	}
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		// Control characters other than tab/newline are not allowed in XML 1.0.
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

function unescapeXml(value: string): string {
	return value
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
		.replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
		.replace(/&amp;/g, "&");
}
