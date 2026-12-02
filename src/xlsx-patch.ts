// Write cell edits into an existing .xlsx/.xlsm file by patching only the edited <c> elements of the sheet XML.
// Every zip entry that is not rewritten (styles, charts, pivot tables, macros, ...) is copied byte for byte,
// with its order, timestamp and compression, which a full rewrite with SheetJS Community Edition would not do.
import * as zlib from "zlib";
import * as XLSX from "xlsx";

export interface CellEdit {
	sheetName: string;
	// Zero-based absolute position in the sheet.
	row: number;
	col: number;
	value: string;
}

interface ZipEntry {
	name: string;
	// Raw central directory record, and raw local header + data (+ data descriptor), copied as is when unchanged.
	central: Buffer;
	local: Buffer;
	content?: Buffer;
	changed?: boolean;
	deleted?: boolean;
}

interface Zip {
	entries: ZipEntry[];
	// End of central directory record.
	end: Buffer;
}

/** What the patcher needs to know about the workbook to type an edited value like Excel would. */
interface WorkbookInfo {
	// Number format code of each cell style (cellXfs index).
	formats: string[];
	date1904: boolean;
	// Default style of the sheet's columns (<col style>), for new cells.
	columnStyles?: { min: number; max: number; style: string }[];
}

const NUMBER_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/** True when the text is a number that Excel would show back unchanged (no leading zeros, "+", lost digits, ...). */
export function isNumberText(value: string): boolean {
	return NUMBER_RE.test(value) && Number.isFinite(Number(value)) && String(Number(value)) === value;
}

export function patchWorkbook(data: Uint8Array, edits: CellEdit[]): Uint8Array {
	const zip = readZip(Buffer.from(data));
	const sheetPaths = resolveSheetPaths(zip);
	const info = readWorkbookInfo(zip);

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
		const sheetInfo = { ...info, columnStyles: columnStyles(xml) };
		xml = setCells(xml, sheetEdits, sheetInfo);
		xml = expandDimension(xml, sheetEdits.filter(edit => edit.value !== ""));
		writeText(zip, sheetPath, xml);
	}
	forceRecalculation(zip);
	return writeZip(zip);
}

function readZip(data: Buffer): Zip {
	let endAt = -1;
	for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 0xffff); i--) {
		if (data.readUInt32LE(i) === 0x06054b50) {
			endAt = i;
			break;
		}
	}
	if (endAt < 0) {
		throw new Error("The workbook is not a valid zip file.");
	}
	const end = data.subarray(endAt);
	const count = end.readUInt16LE(10);
	const directoryAt = end.readUInt32LE(16);
	if (count === 0xffff || directoryAt === 0xffffffff) {
		throw new Error("ZIP64 workbooks are not supported.");
	}
	const records: { name: string; central: Buffer; offset: number }[] = [];
	for (let pos = directoryAt, i = 0; i < count; i++) {
		if (data.readUInt32LE(pos) !== 0x02014b50) {
			throw new Error("The workbook is not a valid zip file.");
		}
		if (data.readUInt16LE(pos + 8) & 1) {
			throw new Error("Encrypted workbooks are not supported.");
		}
		const nameLength = data.readUInt16LE(pos + 28);
		const length = 46 + nameLength + data.readUInt16LE(pos + 30) + data.readUInt16LE(pos + 32);
		const utf8 = data.readUInt16LE(pos + 8) & 0x800;
		const name = data.toString(utf8 ? "utf8" : "latin1", pos + 46, pos + 46 + nameLength);
		records.push({ name, central: data.subarray(pos, pos + length), offset: data.readUInt32LE(pos + 42) });
		pos += length;
	}
	// A local entry runs until the next one (or the central directory), which includes any data descriptor.
	const offsets = [...records.map(record => record.offset), directoryAt].sort((a, b) => a - b);
	const entries = records.map(({ name, central, offset }) => {
		const next = offsets.find(other => other > offset) ?? directoryAt;
		return { name, central, local: data.subarray(offset, next) };
	});
	return { entries, end };
}

function writeZip(zip: Zip): Buffer {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const entry of zip.entries) {
		if (entry.deleted) {
			continue;
		}
		let local = entry.local;
		const central = Buffer.from(entry.central);
		if (entry.changed) {
			const content = entry.content!;
			const compressed = zlib.deflateRawSync(content);
			const nameLength = local.readUInt16LE(26);
			// Keep the version, flags and timestamp; drop the data descriptor and local extra fields.
			const header = Buffer.from(local.subarray(0, 30));
			const flags = header.readUInt16LE(6) & ~0x8;
			const crc = crc32(content);
			for (const [record, at] of [[header, 0], [central, 2]] as const) {
				record.writeUInt16LE(flags, 6 + at);
				record.writeUInt16LE(8, 8 + at);
				record.writeUInt32LE(crc, 14 + at);
				record.writeUInt32LE(compressed.length, 18 + at);
				record.writeUInt32LE(content.length, 22 + at);
			}
			header.writeUInt16LE(0, 28);
			local = Buffer.concat([header, local.subarray(30, 30 + nameLength), compressed]);
		}
		central.writeUInt32LE(offset, 42);
		locals.push(local);
		centrals.push(central);
		offset += local.length;
	}
	const directory = Buffer.concat(centrals);
	const end = Buffer.from(zip.end);
	end.writeUInt16LE(centrals.length, 8);
	end.writeUInt16LE(centrals.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}

let crcTable: Int32Array | undefined;

function crc32(data: Buffer): number {
	if (!crcTable) {
		crcTable = new Int32Array(256);
		for (let n = 0; n < 256; n++) {
			let c = n;
			for (let k = 0; k < 8; k++) {
				c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
			}
			crcTable[n] = c;
		}
	}
	let crc = -1;
	for (const byte of data) {
		crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ -1) >>> 0;
}

function findEntry(zip: Zip, path: string): ZipEntry | undefined {
	const name = path.replace(/^\//, "");
	const live = zip.entries.filter(entry => !entry.deleted);
	return live.find(entry => entry.name === name) ?? live.find(entry => entry.name.toLowerCase() === name.toLowerCase());
}

function readText(zip: Zip, path: string): string {
	const entry = findEntry(zip, path);
	if (!entry) {
		throw new Error(`Missing ${path} in the workbook.`);
	}
	if (!entry.content) {
		const { local, central } = entry;
		const start = 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
		const raw = local.subarray(start, start + central.readUInt32LE(20));
		const method = central.readUInt16LE(10);
		if (method !== 0 && method !== 8) {
			throw new Error(`Unsupported compression in ${path}.`);
		}
		entry.content = method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
	}
	return entry.content.toString("utf8");
}

function writeText(zip: Zip, path: string, text: string) {
	const content = Buffer.from(text, "utf8");
	const entry = findEntry(zip, path)!;
	if (readText(zip, path) !== text) {
		entry.content = content;
		entry.changed = true;
	}
}

/** The relationships of workbook.xml: id -> { type, absolute target path }. */
function workbookRels(zip: Zip): Map<string, { type: string; target: string }> {
	const rels = readText(zip, "/xl/_rels/workbook.xml.rels");
	const targets = new Map<string, { type: string; target: string }>();
	for (const match of rels.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) {
		const id = attr(match[0], "Id");
		const target = attr(match[0], "Target");
		if (id && target) {
			targets.set(id, { type: attr(match[0], "Type") ?? "", target: target.startsWith("/") ? target : `/xl/${target}` });
		}
	}
	return targets;
}

/** Map sheet name -> path of its XML part, using workbook.xml and its relationships. */
function resolveSheetPaths(zip: Zip): Map<string, string> {
	const workbook = readText(zip, "/xl/workbook.xml");
	const targets = workbookRels(zip);
	const paths = new Map<string, string>();
	for (const match of workbook.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)) {
		const name = attr(match[0], "name");
		const relId = attr(match[0], "\\w+:id");
		const target = relId && targets.get(relId)?.target;
		if (name !== undefined && target) {
			paths.set(name, target);
		}
	}
	return paths;
}

function readWorkbookInfo(zip: Zip): WorkbookInfo {
	const workbookPr = /<(?:\w+:)?workbookPr\b[^>]*>/.exec(readText(zip, "/xl/workbook.xml"))?.[0] ?? "";
	const date1904 = /^(?:1|true)$/.test(attr(workbookPr, "date1904") ?? "");
	const stylesPath = [...workbookRels(zip).values()].find(rel => rel.type.endsWith("/styles"))?.target;
	const formats: string[] = [];
	if (stylesPath && findEntry(zip, stylesPath)) {
		const styles = readText(zip, stylesPath);
		const codes = new Map<string, string>();
		for (const match of styles.matchAll(/<(?:\w+:)?numFmt\b[^>]*>/g)) {
			const id = attr(match[0], "numFmtId");
			const code = attr(match[0], "formatCode");
			if (id !== undefined && code !== undefined) {
				codes.set(id, code);
			}
		}
		const builtIn = XLSX.SSF.get_table() as Record<string, string>;
		const cellXfs = /<(\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/\1cellXfs>/.exec(styles)?.[2] ?? "";
		for (const match of cellXfs.matchAll(/<(?:\w+:)?xf\b[^>]*>/g)) {
			const id = attr(match[0], "numFmtId") ?? "0";
			formats.push(codes.get(id) ?? builtIn[id] ?? "General");
		}
	}
	return { formats, date1904 };
}

/** Value of an attribute, entities decoded. `name` may be a regex like `\\w+:id`. */
function attr(tag: string, name: string): string | undefined {
	const value = new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`).exec(tag)?.[2];
	return value === undefined ? undefined : unescapeXml(value);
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

/** The <col> ranges of a sheet that set a style. */
function columnStyles(xml: string): { min: number; max: number; style: string }[] {
	const styles = [];
	for (const match of xml.matchAll(/<(?:\w+:)?col\b[^>]*>/g)) {
		const style = attr(match[0], "style");
		if (style && style !== "0") {
			styles.push({ min: Number(attr(match[0], "min")) - 1, max: Number(attr(match[0], "max")) - 1, style });
		}
	}
	return styles;
}

/** Style of a new cell, as Excel applies it: the row's style if it has one, else the column's. */
function newCellStyle(info: WorkbookInfo, col: number, rowTag?: string): string | undefined {
	if (rowTag && /^(?:1|true)$/.test(attr(rowTag, "customFormat") ?? "") && attr(rowTag, "s")) {
		return attr(rowTag, "s");
	}
	return info.columnStyles?.find(range => col >= range.min && col <= range.max)?.style;
}

/** Apply all the edits of a sheet in one pass over its rows (edits of the same cell: the last one wins). */
function setCells(xml: string, edits: CellEdit[], info: WorkbookInfo): string {
	const p = /<(\w+:)?sheetData\b/.exec(xml)?.[1] ?? "";
	const byRow = new Map<number, CellEdit[]>();
	for (const edit of edits) {
		byRow.set(edit.row + 1, [...(byRow.get(edit.row + 1) ?? []), edit]);
	}

	// Rows and cells may omit their position (r): it is then the one after the previous row or cell.
	const rowRe = new RegExp(`<${p}row\\b[^>]*?(?:/>|>[\\s\\S]*?</${p}row>)`, "g");
	rowRe.lastIndex = Math.max(0, xml.search(new RegExp(`<${p}sheetData\\b`)));
	const position = (match: RegExpExecArray, previous: number) =>
		Number(attr(/^<[^>]*>/.exec(match[0])![0], "r") ?? previous + 1);
	let row = rowRe.exec(xml);
	let current = row ? position(row, 0) : 0;

	const out: string[] = [];
	let copied = 0;
	let tail = "";
	for (const rowNumber of [...byRow.keys()].sort((a, b) => a - b)) {
		const rowEdits = byRow.get(rowNumber)!;
		while (row && current < rowNumber) {
			row = rowRe.exec(xml);
			current = row ? position(row, current) : current;
		}
		if (row && current === rowNumber) {
			let rowXml = row[0];
			for (const edit of rowEdits) {
				rowXml = setCellInRow(rowXml, p, columnName(edit.col) + rowNumber, edit, info);
			}
			out.push(xml.slice(copied, row.index), rowXml);
			copied = row.index + row[0].length;
			continue;
		}
		const cells = new Map<number, string>();
		for (const edit of rowEdits) {
			cells.set(edit.col, edit.value);
		}
		const newCells = [...cells]
			.filter(([, value]) => value !== "")
			.sort(([a], [b]) => a - b)
			.map(([col, value]) => cellXml(p, columnName(col) + rowNumber, newCellStyle(info, col), value, info));
		if (!newCells.length) {
			continue;
		}
		const newRow = `<${p}row r="${rowNumber}">${newCells.join("")}</${p}row>`;
		if (row) {
			// Rows must stay ordered: this one goes before the first row below it.
			out.push(xml.slice(copied, row.index), newRow);
			copied = row.index;
		} else {
			tail += newRow;
		}
	}
	let rest = xml.slice(copied);
	if (tail) {
		const emptySheetData = new RegExp(`<${p}sheetData\\s*/>`);
		if (emptySheetData.test(rest)) {
			rest = rest.replace(emptySheetData, `<${p}sheetData>${tail}</${p}sheetData>`);
		} else {
			const end = rest.indexOf(`</${p}sheetData>`);
			rest = rest.slice(0, end) + tail + rest.slice(end);
		}
	}
	return out.join("") + rest;
}

function setCellInRow(rowXml: string, p: string, ref: string, edit: CellEdit, info: WorkbookInfo): string {
	const cellRe = new RegExp(`<${p}c\\b[^>]*?(?:/>|>[\\s\\S]*?</${p}c>)`, "g");
	let cell: RegExpExecArray | null;
	let col = -1;
	while ((cell = cellRe.exec(rowXml))) {
		const r = attr(/^<[^>]*>/.exec(cell[0])![0], "r");
		col = r ? columnIndex(r.replace(/\d+$/, "")) : col + 1;
		if (col >= edit.col) {
			break;
		}
	}
	if (cell && col === edit.col) {
		const openTag = /^<[^>]*>/.exec(cell[0])![0];
		const formula = /<(?:\w+:)?f\b[^>]*>/.exec(cell[0])?.[0];
		if (formula && attr(formula, "t") === "shared" && attr(formula, "ref") !== undefined) {
			throw new Error(`Cell ${ref} is the source of a shared formula; edit it in Excel instead.`);
		}
		const type = attr(openTag, "t");
		const newCell = cellXml(p, ref, attr(openTag, "s"), edit.value, info, type ?? "n");
		return rowXml.slice(0, cell.index) + newCell + rowXml.slice(cell.index + cell[0].length);
	}
	if (edit.value === "") {
		return rowXml;
	}
	const style = newCellStyle(info, edit.col, /^<[^>]*>/.exec(rowXml)![0]);
	const newCell = cellXml(p, ref, style, edit.value, info);
	if (rowXml.endsWith("/>")) {
		return `${rowXml.slice(0, -2)}>${newCell}</${p}row>`;
	}
	// Cells must stay ordered by column: insert before the first cell to the right.
	const insertAt = cell ? cell.index : rowXml.lastIndexOf(`</${p}row>`);
	return rowXml.slice(0, insertAt) + newCell + rowXml.slice(insertAt);
}

/**
 * Grow the <dimension> (used range) so readers that trust it also see cells written outside of it,
 * and cells a stale dimension already left out.
 */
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
	for (const cell of xml.matchAll(/<(?:\w+:)?c\b[^>]*?\sr=["']([A-Z]+)(\d+)["']/g)) {
		const col = columnIndex(cell[1]);
		const row = Number(cell[2]) - 1;
		minCol = Math.min(minCol, col);
		minRow = Math.min(minRow, row);
		maxCol = Math.max(maxCol, col);
		maxRow = Math.max(maxRow, row);
	}
	const ref =`${columnName(minCol)}${minRow + 1}:${columnName(maxCol)}${maxRow + 1}`;
	const tag = dimension[0].replace(/\sref=["'][^"']*["']/, ` ref="${ref}"`);
	return xml.replace(dimension[0], tag);
}

/** `type` is the t attribute of the cell being replaced ("n" when it has none), undefined for a new cell. */
function cellXml(p: string, ref: string, style: string | undefined, value: string, info: WorkbookInfo, type?: string): string {
	const s = style ? ` s="${style}"` : "";
	if (value === "") {
		return `<${p}c r="${ref}"${s}/>`;
	}
	const typed = typedValue(value, info.formats[Number(style ?? 0)] ?? "General", info.date1904, type);
	if (typed) {
		const t = typed.type ? ` t="${typed.type}"` : "";
		return `<${p}c r="${ref}"${s}${t}><${p}v>${typed.value}</${p}v></${p}c>`;
	}
	return `<${p}c r="${ref}"${s} t="inlineStr"><${p}is><${p}t xml:space="preserve">${escapeXml(value)}</${p}t></${p}is></${p}c>`;
}

/**
 * The grid shows formatted values ("3/15/23", "12.5%", "$1,176", "TRUE"). Turn an edited value back into what the
 * cell stored, using the cell's number format, so a number stays a number. Undefined means: write it as text.
 */
function typedValue(value: string, format: string, date1904: boolean, type?: string): { type?: string; value: string } | undefined {
	if (type === "b" && /^(?:true|false)$/i.test(value)) {
		return { type: "b", value: /^t/i.test(value) ? "1" : "0" };
	}
	const body = formatBody(format);
	if (format === "@" || body === "@") {
		return undefined;
	}
	let number: number | undefined;
	if (body.includes("%")) {
		number = parseFormattedNumber(value, format, true);
	} else if (isNumberText(value)) {
		number = Number(value);
	} else if (/^general$/i.test(format)) {
		// A number cell: also accept "1.50" or "1,234", which would not show back unchanged, but keep leading zeros
		// and "50%" (it would show as 0.5) as text.
		const plain = type === "n" && !/^-?0\d|%$/.test(value.trim());
		number = plain ? parseFormattedNumber(value, format, false) : undefined;
	} else if (XLSX.SSF.is_date(format)) {
		number = parseDate(value, body, date1904);
	} else {
		number = parseFormattedNumber(value, format, false);
	}
	return number === undefined ? undefined : { value: String(number) };
}

/** The format code without quoted literals, escapes, [colors]/[$...] and padding, i.e. only its tokens. */
function formatBody(format: string): string {
	return format.replace(/"[^"]*"|\\.|\[[^\]]*\]|[_*]./g, "");
}

function parseFormattedNumber(value: string, format: string, percentFormat: boolean): number | undefined {
	let text = value.trim();
	let sign = 1;
	const percent = percentFormat || text.endsWith("%");
	text = text.replace(/%$/, "").trim();
	const negative = /^\((.*)\)$/.exec(text);
	if (negative) {
		sign = -1;
		text = negative[1];
	}
	// Currency symbols and the literal texts of the format ("$", "USD ", [$€-407], ...).
	const literals = [...format.matchAll(/"([^"]+)"|\[\$([^\]-]+)[^\]]*\]|\\(.)/g)].map(m => m[1] ?? m[2] ?? m[3]);
	for (const literal of literals) {
		if (!/[\d.,-]/.test(literal)) {
			text = text.split(literal).join("");
		}
	}
	text = text.replace(/[$€£¥₹¢₩₽]/g, "").trim();
	if (text.startsWith("-")) {
		sign = -sign;
		text = text.slice(1).trim();
	}
	if (/^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(text)) {
		text = text.replace(/,/g, "");
	}
	if (!/^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(text)) {
		return undefined;
	}
	// More than 15 significant digits cannot be stored exactly.
	if (text.replace(/[eE].*$|\./g, "").replace(/^0+/, "").replace(/0+$/, "").length > 15) {
		return undefined;
	}
	const number = sign * Number(text);
	if (!Number.isFinite(number)) {
		return undefined;
	}
	return percent ? Number((number / 100).toPrecision(15)) : number;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Parse a date (and optional time) typed in the day/month/year order of the format into an Excel serial number. */
function parseDate(value: string, body: string, date1904: boolean): number | undefined {
	const match =
		/^(\d{1,4}|[a-z]{3,9})([-/. ])(\d{1,2}|[a-z]{3,9})\2(\d{1,4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*([ap]m?)?)?$/i.exec(
			value.trim()
		);
	const timeOnly = /^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*([ap]m?)?$/i.exec(value.trim());
	if (timeOnly) {
		return timeFraction(timeOnly[1], timeOnly[2], timeOnly[3], timeOnly[4]);
	}
	if (!match) {
		return undefined;
	}
	const parts = [match[1], match[3], match[4]];
	let year: number, month: number, day: number;
	const monthName = (part: string) => MONTHS.findIndex(name => part.toLowerCase().startsWith(name)) + 1;
	if (/^\d{4}$/.test(parts[0])) {
		[year, month, day] = [Number(parts[0]), Number(parts[1]), Number(parts[2])];
	} else {
		// Order of d, m and y in the format; "m" right after "h" or before "s" is minutes.
		const tokens = body.toLowerCase().replace(/h+:?m+|m+(?=:?s)/g, "").replace(/[^dmy]/g, "").replace(/(.)\1+/g, "$1");
		const order = [...new Set(tokens)].join("");
		const alpha = parts.findIndex(part => /[a-z]/i.test(part));
		const fields: Record<string, string> = {};
		if (alpha >= 0) {
			// Month written as a name: the other two parts follow the format order of day and year.
			const others = parts.filter((_, i) => i !== alpha);
			const dy = order.replace("m", "");
			if (alpha === 2 || others.some(part => /[a-z]/i.test(part)) || !/^(?:dy|yd)$/.test(dy)) {
				return undefined;
			}
			fields.m = String(monthName(parts[alpha]));
			fields[dy[0]] = others[0];
			fields[dy[1]] = others[1];
		} else {
			if (order.length !== 3) {
				return undefined;
			}
			[...order].forEach((token, i) => (fields[token] = parts[i]));
		}
		[year, month, day] = [Number(fields.y), Number(fields.m), Number(fields.d)];
		if (fields.y.length <= 2) {
			year += year < 30 ? 2000 : 1900;
		}
	}
	const time = match[5] ? timeFraction(match[5], match[6], match[7], match[8]) : 0;
	if (time === undefined || month < 1 || month > 12 || day < 1 || day > 31) {
		return undefined;
	}
	const date = new Date(0);
	date.setUTCFullYear(year, month - 1, day);
	let serial = (date.getTime() - Date.UTC(1899, 11, 31)) / 86400000;
	// The 1900 system counts the nonexistent 1900-02-29 (serial 60).
	serial = date1904 ? serial - 1461 : serial >= 60 ? serial + 1 : serial;
	// Reject dates that do not exist (Feb 30) or that the date system cannot hold.
	const check = XLSX.SSF.parse_date_code(serial, { date1904 });
	if (serial < (date1904 ? 0 : 1) || !check || check.y !== year || check.m !== month || check.d !== day) {
		return undefined;
	}
	return serial + time;
}

function timeFraction(h: string, m: string, s: string | undefined, ampm: string | undefined): number | undefined {
	let hours = Number(h);
	if (ampm) {
		if (hours < 1 || hours > 12) {
			return undefined;
		}
		hours = (hours % 12) + (/^p/i.test(ampm) ? 12 : 0);
	}
	const minutes = Number(m);
	const seconds = Number(s ?? 0);
	if (hours > 23 || minutes > 59 || seconds >= 60) {
		return undefined;
	}
	return (hours * 3600 + minutes * 60 + seconds) / 86400;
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
		// calcPr comes after sheets, functionGroups, externalReferences and definedNames in the schema order.
		let insertAt = -1;
		for (const tag of ["sheets", "functionGroups", "externalReferences", "definedNames"]) {
			const element = new RegExp(`<${p}${tag}\\b[^>]*?(?:/>|>[\\s\\S]*?</${p}${tag}>)`).exec(workbook);
			if (element) {
				insertAt = element.index + element[0].length;
			}
		}
		if (insertAt >= 0) {
			workbook = workbook.slice(0, insertAt) + `<${p}calcPr fullCalcOnLoad="1"/>` + workbook.slice(insertAt);
		}
	}
	writeText(zip, "/xl/workbook.xml", workbook);

	const calcChain = findEntry(zip, "/xl/calcChain.xml");
	if (calcChain) {
		calcChain.deleted = true;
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
		// Characters not allowed in XML 1.0: control characters other than tab/newline/CR, U+FFFE, U+FFFF, lone surrogates.
		.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
		// XML parsers turn a raw CR (alone or before LF) into LF; a character reference keeps it.
		.replace(/\r/g, "&#13;");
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
