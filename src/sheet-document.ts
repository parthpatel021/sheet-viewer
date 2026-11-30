import * as vscode from "vscode";
import * as path from "path";
import * as XLSX from "xlsx";
import { CsvFormat, detectDelimiter, parseCsv, serializeCsv } from "./csv";
import { CellEdit, patchWorkbook } from "./xlsx-patch";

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
}

const EDITABLE_WORKBOOKS = [".xlsx", ".xlsm"];

export class SheetDocument implements vscode.CustomDocument {
	readonly kind: SheetKind;
	sheets: SheetData[] = [];
	loadError: string | undefined;
	private csvFormat: CsvFormat | undefined;

	// Cells changed since the last load/save: key -> change, plus the value they had then.
	private readonly pending = new Map<string, CellChange>();
	private readonly original = new Map<string, string>();
	private lastSave = 0;
	// Row count of each sheet when loaded: rows added after it are dropped again once they are empty.
	private loadedRowCounts: number[] = [];

	private readonly onDidChangeCellEmitter = new vscode.EventEmitter<CellChange>();
	readonly onDidChangeCell = this.onDidChangeCellEmitter.event;
	private readonly onDidReloadEmitter = new vscode.EventEmitter<void>();
	readonly onDidReload = this.onDidReloadEmitter.event;
	private readonly onDidEditEmitter = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<SheetDocument>>();
	readonly onDidEdit = this.onDidEditEmitter.event;

	static async create(uri: vscode.Uri, backupId: string | undefined): Promise<SheetDocument> {
		const document = new SheetDocument(uri);
		await document.load();
		if (backupId) {
			try {
				const backup = JSON.parse(
					new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.parse(backupId)))
				) as CellChange[];
				backup.forEach(change => document.applyChange(change));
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
		return this.kind !== "readonly" && !this.loadError;
	}

	get isDirty(): boolean {
		return this.pending.size > 0;
	}

	/** True right after we wrote the file ourselves, so the file watcher does not reload our own save. */
	get justSaved(): boolean {
		return Date.now() - this.lastSave < 1500;
	}

	private get ext(): string {
		return path.posix.extname(this.uri.path).toLowerCase();
	}

	private async load() {
		this.pending.clear();
		this.original.clear();
		this.loadError = undefined;
		try {
			const bytes = await vscode.workspace.fs.readFile(this.uri);
			if (this.kind === "csv") {
				const text = new TextDecoder("utf-8").decode(bytes);
				const delimiter = this.ext === ".tsv" ? "\t" : detectDelimiter(text.replace(/^﻿/, ""));
				const { rows, format } = parseCsv(text, delimiter);
				this.csvFormat = format;
				const colCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
				this.sheets = [{ name: this.fileName, rows, colCount, rowOffset: 0, colOffset: 0 }];
			} else {
				const workbook = XLSX.read(bytes, { type: "array", cellDates: true, dense: true });
				this.sheets = workbook.SheetNames.map(name => toSheetData(name, workbook.Sheets[name]));
			}
			this.loadedRowCounts = this.sheets.map(sheet => sheet.rows.length);
		} catch (err) {
			this.sheets = [];
			const message = err instanceof Error ? err.message : String(err);
			this.loadError = `Could not read ${this.fileName}: ${message}`;
		}
	}

	async reload() {
		await this.load();
		this.onDidReloadEmitter.fire();
	}

	getCell(sheet: number, row: number, col: number): string {
		return this.sheets[sheet]?.rows[row]?.[col] ?? "";
	}

	/** Edit coming from the webview: apply it and register it with VS Code's undo stack. */
	edit(change: CellChange) {
		if (!this.editable || !this.sheets[change.sheet]) {
			return;
		}
		const previous = this.getCell(change.sheet, change.row, change.col);
		if (previous === change.value) {
			return;
		}
		this.applyChange(change);
		this.onDidEditEmitter.fire({
			document: this,
			label: "Edit Cell",
			undo: () => this.applyChange({ ...change, value: previous }, true),
			redo: () => this.applyChange(change, true),
		});
	}

	private applyChange(change: CellChange, reveal = false) {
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
		this.onDidChangeCellEmitter.fire(reveal ? { ...change, reveal } : change);
	}

	async save(): Promise<void> {
		await this.saveAs(this.uri);
		this.pending.clear();
		this.original.clear();
	}

	async saveAs(target: vscode.Uri): Promise<void> {
		let bytes: Uint8Array;
		if (this.kind === "csv") {
			bytes = new TextEncoder().encode(serializeCsv(this.sheets[0]?.rows ?? [], this.csvFormat!));
		} else if (this.kind === "xlsx") {
			const source = await vscode.workspace.fs.readFile(this.uri);
			bytes = this.pending.size ? patchWorkbook(source, this.workbookEdits()) : source;
		} else {
			throw new Error(`${this.fileName} is read-only in Sheet Viewer.`);
		}
		this.lastSave = Date.now();
		await vscode.workspace.fs.writeFile(target, bytes);
		this.lastSave = Date.now();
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
		const content = JSON.stringify([...this.pending.values()]);
		await vscode.workspace.fs.writeFile(destination, new TextEncoder().encode(content));
		return {
			id: destination.toString(),
			delete: () => vscode.workspace.fs.delete(destination).then(undefined, () => undefined),
		};
	}

	dispose() {
		this.onDidChangeCellEmitter.dispose();
		this.onDidReloadEmitter.dispose();
		this.onDidEditEmitter.dispose();
	}
}

function toSheetData(name: string, sheet: XLSX.WorkSheet): SheetData {
	const ref = sheet["!ref"];
	if (!ref) {
		return { name, rows: [], colCount: 0, rowOffset: 0, colOffset: 0 };
	}
	const range = XLSX.utils.decode_range(ref);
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
