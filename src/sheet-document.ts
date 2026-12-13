import * as vscode from "vscode";
import * as path from "path";
import * as XLSX from "xlsx";
import { CsvFormat, detectDelimiter, parseCsv, serializeCsv } from "./csv";
import { CellEdit, isNumberText, patchWorkbook } from "./xlsx-patch";

export interface SheetData {
	name: string;
	rows: string[][];
	colCount: number;
	// Position of the first cell of the used range, so labels match Excel (e.g. a sheet starting at C5).
	rowOffset: number;
	colOffset: number;
}

/** csv: written back as text. xlsx: edited cells patched into the file. readonly: formats we cannot write safely. */
export type SheetKind = "csv" | "xlsx" | "readonly";

export interface CellChange {
	sheet: number;
	row: number;
	col: number;
	value: string;
	// Set on undo/redo, so the view selects the cell that changed.
	reveal?: boolean;
	// Set on the change event of an edit typed in the view, which already shows it.
	echo?: boolean;
}

const EDITABLE_WORKBOOKS = [".xlsx", ".xlsm"];

export class SheetDocument implements vscode.CustomDocument {
	readonly kind: SheetKind;
	sheets: SheetData[] = [];
	loadError: string | undefined;
	private csvFormat: CsvFormat | undefined;
	private csvEncoding: TextEncodingName = "utf-8";

	// Cells changed since the last load/save: key -> change, plus the value they had then.
	private readonly pending = new Map<string, CellChange>();
	private readonly original = new Map<string, string>();
	// mtime/size of the file as we last read or wrote it, to tell our own saves from changes made by other programs.
	private diskStamp: DiskStamp | undefined;
	private saving: Promise<unknown> | undefined;
	// The file changed on disk while there were unsaved edits and the user kept them: reload once they are gone.
	externalChangeIgnored = false;
	// Hot-exit backup made against another version of the file: not applied, the editor asks what to do with it.
	staleBackup: CellChange[] | undefined;
	// Row count of each sheet when loaded: rows added after it are dropped again once they are empty.
	private loadedRowCounts: number[] = [];
	// Bumped on every load, so undo/redo entries from before a reload become no-ops.
	private generation = 0;

	private readonly onDidChangeCellEmitter = new vscode.EventEmitter<CellChange>();
	readonly onDidChangeCell = this.onDidChangeCellEmitter.event;
	private readonly onDidReloadEmitter = new vscode.EventEmitter<void>();
	readonly onDidReload = this.onDidReloadEmitter.event;
	// Rows per sheet now on disk, after a load or a save.
	private readonly onDidChangeBaselineEmitter = new vscode.EventEmitter<number[]>();
	readonly onDidChangeBaseline = this.onDidChangeBaselineEmitter.event;
	private readonly onDidEditEmitter = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<SheetDocument>>();
	readonly onDidEdit = this.onDidEditEmitter.event;

	static async create(uri: vscode.Uri, backupId: string | undefined): Promise<SheetDocument> {
		const document = new SheetDocument(uri);
		await document.load();
		if (backupId) {
			try {
				const backup = JSON.parse(
					new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.parse(backupId)))
				) as Backup | CellChange[];
				// Older backups are a bare list of changes, without the file stamp.
				const { changes, stamp } = Array.isArray(backup) ? { changes: backup, stamp: undefined } : backup;
				const current = document.diskStamp;
				if (stamp && current && (stamp.mtime !== current.mtime || stamp.size !== current.size)) {
					// Cells are addressed by position: on a changed file they could land in the wrong place.
					document.staleBackup = changes;
				} else {
					changes.forEach(change => document.applyChange(change));
				}
			} catch {
				// A broken backup only loses the unsaved edits; the file itself is loaded.
			}
		}
		return document;
	}

	private constructor(readonly uri: vscode.Uri) {
		const ext = this.ext;
		this.kind = ext === ".csv" || ext === ".tsv" ? "csv" : EDITABLE_WORKBOOKS.includes(ext) ? "xlsx" : "readonly";
	}

	get fileName(): string {
		return path.posix.basename(this.uri.path);
	}

	get editable(): boolean {
		// git:, diff and similar read-only file systems: undefined means unknown, assume writable.
		const writable = vscode.workspace.fs.isWritableFileSystem(this.uri.scheme) !== false;
		return this.kind !== "readonly" && !this.loadError && writable;
	}

	get isDirty(): boolean {
		return this.pending.size > 0;
	}

	/** True when the file on disk is no longer the one we last read or wrote (waits for a save in progress). */
	async changedOnDisk(): Promise<boolean> {
		await this.saving?.catch(() => undefined);
		const stamp = await statFile(this.uri);
		return !!stamp && !!this.diskStamp && (stamp.mtime !== this.diskStamp.mtime || stamp.size !== this.diskStamp.size);
	}

	private get ext(): string {
		return path.posix.extname(this.uri.path).toLowerCase();
	}

	private async load() {
		// Read and parse first, then swap everything in one go: edits typed during the read must not end up
		// pending against content that is no longer shown.
		let sheets: SheetData[] = [];
		let loadError: string | undefined;
		let csv: { format: CsvFormat; encoding: TextEncodingName } | undefined;
		// Stat before reading: if the file changes in between, the next check sees a newer stamp and reloads again.
		const diskStamp = await statFile(this.uri);
		try {
			const bytes = await vscode.workspace.fs.readFile(this.uri);
			if (this.kind === "csv") {
				const setting = vscode.workspace.getConfiguration("sheetViewer", this.uri).get<string>("csvEncoding");
				const { text, encoding } = decodeText(bytes, isTextEncodingName(setting) ? setting : undefined);
				const delimiter = this.ext === ".tsv" ? "\t" : detectDelimiter(text.replace(/^\uFEFF/, ""));
				const { rows, format } = parseCsv(text, delimiter);
				csv = { format, encoding };
				const colCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
				sheets = [{ name: this.fileName, rows, colCount, rowOffset: 0, colOffset: 0 }];
			} else {
				// SheetJS reads anything (e.g. text) as a workbook, but only a real .xlsx/.xlsm (a ZIP) can be patched.
				if (this.kind === "xlsx" && !bytes.length) {
					throw new Error("the file is empty (0 bytes), so it is not an Excel workbook.");
				}
				if (this.kind === "xlsx" && !(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4)) {
					throw new Error(`it is not a valid ${this.ext} workbook (expected a ZIP archive).`);
				}
				const workbook = XLSX.read(bytes, { type: "array", cellDates: true, dense: true });
				sheets = workbook.SheetNames.map(name => toSheetData(name, workbook.Sheets[name]));
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			loadError = `Could not read ${this.fileName}: ${message}`;
		}
		this.generation++;
		this.pending.clear();
		this.original.clear();
		this.sheets = sheets;
		this.loadError = loadError;
		this.diskStamp = diskStamp;
		this.externalChangeIgnored = false;
		if (csv) {
			this.csvFormat = csv.format;
			this.csvEncoding = csv.encoding;
		}
		this.loadedRowCounts = sheets.map(sheet => sheet.rows.length);
	}

	async reload() {
		await this.load();
		this.onDidReloadEmitter.fire();
		this.onDidChangeBaselineEmitter.fire([...this.loadedRowCounts]);
	}

	getCell(sheet: number, row: number, col: number): string {
		return this.sheets[sheet]?.rows[row]?.[col] ?? "";
	}

	/**
	 * Edit coming from the webview: apply it and register it with VS Code's undo stack. `fromView`: the view
	 * already shows the value, so its change event is marked as an echo.
	 */
	edit({ sheet, row, col, value }: CellChange, fromView = true) {
		// Only the cell fields: the webview message also has a `type`, which must not leak into change events.
		const change: CellChange = { sheet, row, col, value };
		if (!this.editable || !this.sheets[sheet]) {
			return;
		}
		const previous = this.getCell(sheet, row, col);
		if (previous === value) {
			return;
		}
		this.applyChange(change, { echo: fromView });
		// After a reload the cells hold other content: undoing an edit made before it must not write stale values.
		const generation = this.generation;
		this.onDidEditEmitter.fire({
			document: this,
			label: "Edit Cell",
			undo: () => {
				if (generation === this.generation) {
					this.applyChange({ ...change, value: previous }, { reveal: true });
				}
			},
			redo: () => {
				if (generation === this.generation) {
					this.applyChange(change, { reveal: true });
				}
			},
		});
	}

	private applyChange(change: CellChange, event: { reveal?: boolean; echo?: boolean } = {}) {
		const { sheet, row, col, value } = change;
		const data = this.sheets[sheet];
		if (!data) {
			return;
		}
		const key = `${sheet}:${row}:${col}`;
		if (!this.original.has(key)) {
			this.original.set(key, this.getCell(sheet, row, col));
		}
		while (data.rows.length <= row) {
			data.rows.push([]);
		}
		const cells = data.rows[row];
		// Do not grow a short CSV row just to store an empty value.
		if (value !== "" || col < cells.length) {
			while (cells.length < col) {
				cells.push("");
			}
			cells[col] = value;
		}
		// Undoing the first value of a new row removes the row, so it is not saved as an empty line.
		const loadedRows = this.loadedRowCounts[sheet] ?? 0;
		while (data.rows.length > loadedRows && data.rows[data.rows.length - 1].every(v => v === "")) {
			data.rows.pop();
		}
		if (this.original.get(key) === value) {
			this.pending.delete(key);
		} else {
			this.pending.set(key, { sheet, row, col, value });
		}
		this.onDidChangeCellEmitter.fire({ sheet, row, col, value, ...event });
	}

	async save(): Promise<void> {
		await this.saveAs(this.uri);
	}

	async saveAs(target: vscode.Uri): Promise<void> {
		const toSelf = target.toString() === this.uri.toString();
		const write = (async () => {
			const { bytes, saved, rowCounts } = await this.serialize(target);
			await vscode.workspace.fs.writeFile(target, bytes);
			if (toSelf) {
				this.diskStamp = await statFile(this.uri);
				this.externalChangeIgnored = false;
				this.markSaved(saved);
				// Rows written are now in the file: clearing them must not drop them as if they were new.
				this.loadedRowCounts = rowCounts;
				this.onDidChangeBaselineEmitter.fire([...rowCounts]);
			}
		})();
		if (toSelf) {
			this.saving = write;
		}
		await write;
	}

	/**
	 * Content to write, plus the pending changes and row counts it contains (taken in the same tick, so edits made
	 * while it is written stay pending).
	 */
	private async serialize(
		target: vscode.Uri
	): Promise<{ bytes: Uint8Array; saved: Map<string, CellChange>; rowCounts: number[] }> {
		const snapshot = () => ({ saved: new Map(this.pending), rowCounts: this.sheets.map(sheet => sheet.rows.length) });
		if (this.loadError) {
			throw new Error(this.loadError);
		}
		const targetExt = path.posix.extname(target.path).toLowerCase();
		if (targetExt === this.ext) {
			if (this.kind === "csv") {
				const bytes = encodeText(serializeCsv(this.sheets[0]?.rows ?? [], this.csvFormat!), this.csvEncoding);
				return { bytes, ...snapshot() };
			}
			if (this.kind === "xlsx") {
				const source = await vscode.workspace.fs.readFile(this.uri);
				const bytes = this.pending.size ? patchWorkbook(source, this.workbookEdits()) : source;
				return { bytes, ...snapshot() };
			}
			if (target.toString() === this.uri.toString()) {
				throw new Error(`${this.fileName} is read-only in Sheet Viewer.`);
			}
			// A read-only format cannot be edited, so a copy in the same format is the file itself.
			return { bytes: await vscode.workspace.fs.readFile(this.uri), ...snapshot() };
		}
		// Save As to another format: convert.
		if (targetExt === ".csv" || targetExt === ".tsv") {
			const delimiter = targetExt === ".tsv" ? "\t" : ",";
			// A workbook has several sheets, a CSV only one: the first sheet is written.
			const format: CsvFormat = this.csvFormat
				? { ...this.csvFormat, delimiter, quoted: new Set(), lines: undefined }
				: { delimiter, eol: "\n", bom: false, trailingEol: true, quoted: new Set() };
			const text = serializeCsv(this.sheets[0]?.rows ?? [], format);
			const bytes = encodeText(text, this.kind === "csv" ? this.csvEncoding : "utf-8");
			return { bytes, ...snapshot() };
		}
		if (targetExt === ".xlsx" || targetExt === ".xlsm") {
			let workbook: XLSX.WorkBook;
			let snap: ReturnType<typeof snapshot>;
			if (this.kind === "csv") {
				workbook = XLSX.utils.book_new();
				const rows = (this.sheets[0]?.rows ?? []).map(row => row.map(csvValueToCell));
				const name = path.posix.basename(this.uri.path, this.ext).slice(0, 31).replace(/[\\/?*[\]:]/g, "_");
				XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name || "Sheet1");
				snap = snapshot();
			} else {
				const source = await vscode.workspace.fs.readFile(this.uri);
				const bytes = this.kind === "xlsx" && this.pending.size ? patchWorkbook(source, this.workbookEdits()) : source;
				snap = snapshot();
				workbook = XLSX.read(bytes, { type: "array", cellStyles: true, bookVBA: true });
			}
			const bookType = targetExt === ".xlsm" ? "xlsm" : "xlsx";
			const bytes = new Uint8Array(XLSX.write(workbook, { type: "array", bookType }) as ArrayBuffer);
			return { bytes, ...snap };
		}
		const formats = [...new Set([this.ext, ".csv", ".tsv", ".xlsx", ".xlsm"])].join(", ");
		throw new Error(
			`Sheet Viewer cannot save ${this.fileName} as "${targetExt || path.posix.basename(target.path)}": ` +
				`choose one of ${formats}.`
		);
	}

	/** The file now holds the `saved` values: they become the baseline, cells edited since stay pending against it. */
	private markSaved(saved: Map<string, CellChange>) {
		for (const [key, change] of saved) {
			const current = this.getCell(change.sheet, change.row, change.col);
			if (current === change.value) {
				this.pending.delete(key);
				this.original.delete(key);
			} else {
				this.original.set(key, change.value);
				this.pending.set(key, { ...change, value: current });
			}
		}
	}

	private workbookEdits(): CellEdit[] {
		return [...this.pending.values()].map(change => {
			const sheet = this.sheets[change.sheet];
			return {
				sheetName: sheet.name,
				row: change.row + sheet.rowOffset,
				col: change.col + sheet.colOffset,
				value: change.value,
			};
		});
	}

	async revert(): Promise<void> {
		await this.reload();
	}

	async backup(destination: vscode.Uri): Promise<vscode.CustomDocumentBackup> {
		const backup: Backup = { stamp: this.diskStamp, changes: [...this.pending.values()] };
		const content = JSON.stringify(backup);
		await vscode.workspace.fs.writeFile(destination, new TextEncoder().encode(content));
		return {
			id: destination.toString(),
			delete: () => vscode.workspace.fs.delete(destination).then(undefined, () => undefined),
		};
	}

	dispose() {
		this.onDidChangeCellEmitter.dispose();
		this.onDidReloadEmitter.dispose();
		this.onDidChangeBaselineEmitter.dispose();
		this.onDidEditEmitter.dispose();
	}
}

function toSheetData(name: string, sheet: XLSX.WorkSheet): SheetData {
	const range = usedRange(sheet);
	if (!range) {
		return { name, rows: [], colCount: 0, rowOffset: 0, colOffset: 0 };
	}
	sheet["!ref"] = XLSX.utils.encode_range(range);
	const rows = XLSX.utils.sheet_to_json<string[]>(sheet, {
		header: 1,
		raw: false,
		defval: "",
		blankrows: true,
	});
	return {
		name,
		rows,
		colCount: range.e.c - range.s.c + 1,
		rowOffset: range.s.r,
		colOffset: range.s.c,
	};
}

/** Single-byte encodings a CSV can be read and written back in (the `sheetViewer.csvEncoding` setting). */
const SINGLE_BYTE_ENCODINGS = [
	"windows-1250",
	"windows-1251",
	"windows-1252",
	"windows-1253",
	"windows-1254",
	"windows-1255",
	"windows-1256",
	"windows-1257",
	"windows-1258",
	"iso-8859-2",
	"iso-8859-15",
] as const;
const TEXT_ENCODINGS = ["utf-8", "utf-16le", "utf-16be", ...SINGLE_BYTE_ENCODINGS] as const;

/** Text encodings a CSV is read and written back in. */
export type TextEncodingName = (typeof TEXT_ENCODINGS)[number];

function isTextEncodingName(value: unknown): value is TextEncodingName {
	return (TEXT_ENCODINGS as readonly unknown[]).includes(value);
}

/**
 * Decode a CSV in the `chosen` encoding, or guess it: UTF-16 by its BOM (or by the zero bytes of mostly-ASCII
 * text), else UTF-8 when the bytes are valid UTF-8, else windows-1252. A BOM always wins over the chosen encoding.
 * The BOM is kept in the text, so the CSV parser can record it.
 */
function decodeText(bytes: Uint8Array, chosen?: TextEncodingName): { text: string; encoding: TextEncodingName } {
	const bom = bomEncoding(bytes);
	const encoding = bom ?? chosen ?? detectEncoding(bytes);
	if (encoding === "utf-8" && !chosen) {
		try {
			return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), encoding };
		} catch {
			return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
		}
	}
	return { text: new TextDecoder(encoding, { ignoreBOM: true }).decode(bytes), encoding };
}

function bomEncoding(bytes: Uint8Array): TextEncodingName | undefined {
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		return "utf-8";
	}
	if (bytes[0] === 0xff && bytes[1] === 0xfe) {
		return "utf-16le";
	}
	if (bytes[0] === 0xfe && bytes[1] === 0xff) {
		return "utf-16be";
	}
	return undefined;
}

function detectEncoding(bytes: Uint8Array): TextEncodingName {
	// UTF-16 without BOM: ASCII characters leave a zero byte in every other position.
	const length = Math.min(bytes.length, 1024) & ~1;
	let evenZeros = 0;
	let oddZeros = 0;
	for (let i = 0; i < length; i += 2) {
		evenZeros += bytes[i] === 0 ? 1 : 0;
		oddZeros += bytes[i + 1] === 0 ? 1 : 0;
	}
	const pairs = length / 2;
	if (pairs && oddZeros > pairs * 0.3 && evenZeros < pairs * 0.05) {
		return "utf-16le";
	}
	if (pairs && evenZeros > pairs * 0.3 && oddZeros < pairs * 0.05) {
		return "utf-16be";
	}
	return "utf-8";
}

const singleByteTables = new Map<string, Map<string, number>>();

/** Character -> byte of a single-byte encoding: the inverse of its decoder, so every byte read comes back unchanged. */
function singleByteTable(encoding: string): Map<string, number> {
	let table = singleByteTables.get(encoding);
	if (!table) {
		const decoder = new TextDecoder(encoding);
		table = new Map();
		for (let byte = 0; byte < 256; byte++) {
			const char = decoder.decode(new Uint8Array([byte]));
			// Bytes the encoding leaves undefined decode to U+FFFD: that character has no byte to go back to.
			if (char !== "�") {
				table.set(char, byte);
			}
		}
		singleByteTables.set(encoding, table);
	}
	return table;
}

/** Encode `text` back in the encoding it was read with. Throws rather than write a character the encoding lacks. */
function encodeText(text: string, encoding: TextEncodingName): Uint8Array {
	if (encoding === "utf-8") {
		return new TextEncoder().encode(text);
	}
	if (encoding !== "utf-16le" && encoding !== "utf-16be") {
		const table = singleByteTable(encoding);
		const bytes = new Uint8Array(text.length);
		for (let i = 0; i < text.length; i++) {
			const byte = table.get(text[i]);
			if (byte === undefined) {
				const char = String.fromCodePoint(text.codePointAt(i)!);
				throw new Error(
					`"${char}" cannot be saved: the file is encoded in ${encoding}, which has no such character. ` +
						"Remove it, or convert the file to UTF-8 first."
				);
			}
			bytes[i] = byte;
		}
		return bytes;
	}
	const bytes = new Uint8Array(text.length * 2);
	const view = new DataView(bytes.buffer);
	for (let i = 0; i < text.length; i++) {
		view.setUint16(i * 2, text.charCodeAt(i), encoding === "utf-16le");
	}
	return bytes;
}

/**
 * Range of the sheet: its <dimension> grown to every cell it holds. SheetJS trusts <dimension>, so a stale one
 * would hide cells (nodim would not, but it also drops the start of the range, e.g. a sheet starting at C5).
 */
function usedRange(sheet: XLSX.WorkSheet): XLSX.Range | undefined {
	const ref = sheet["!ref"];
	const range = ref ? XLSX.utils.decode_range(ref) : undefined;
	const data = (sheet as { "!data"?: (XLSX.CellObject | undefined)[][] })["!data"] ?? [];
	let bounds = range;
	data.forEach((cells, r) =>
		cells?.forEach((cell, c) => {
			if (!cell) {
				return;
			}
			if (!bounds) {
				bounds = { s: { r, c }, e: { r, c } };
			} else {
				bounds.s.r = Math.min(bounds.s.r, r);
				bounds.s.c = Math.min(bounds.s.c, c);
				bounds.e.r = Math.max(bounds.e.r, r);
				bounds.e.c = Math.max(bounds.e.c, c);
			}
		})
	);
	return bounds;
}

/** CSV fields are text: store plain numbers as numbers in a workbook, keep the rest (e.g. "007") as text. */
function csvValueToCell(value: string): string | number {
	return isNumberText(value) ? Number(value) : value;
}

interface DiskStamp {
	mtime: number;
	size: number;
}

/** Hot-exit backup: the unsaved changes and the version of the file they apply to. */
interface Backup {
	stamp: DiskStamp | undefined;
	changes: CellChange[];
}

async function statFile(uri: vscode.Uri): Promise<DiskStamp | undefined> {
	try {
		const { mtime, size } = await vscode.workspace.fs.stat(uri);
		return { mtime, size };
	} catch {
		return undefined;
	}
}
