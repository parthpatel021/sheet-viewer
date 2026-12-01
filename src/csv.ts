// Small RFC 4180 reader/writer. It keeps what is needed to write the file back as close as possible to the
// original: delimiter, line ending, BOM, final line break, ragged rows and which fields were quoted. Rows that
// were not edited are written back exactly as they were read, with their own line ending.

export interface CsvFormat {
	delimiter: string;
	eol: string;
	bom: boolean;
	trailingEol: boolean;
	// "row:col" of the fields that were quoted in the file.
	quoted: Set<string>;
	// Per parsed row: its text in the file, the line break after it ("" at the end) and the values read from it.
	lines?: { text: string; eol: string; values: string[] }[];
}

const CANDIDATE_DELIMITERS = [",", ";", "\t", "|"];

/**
 * Pick the delimiter that appears the most on the first line, outside quotes. Ties go to the one that appears the
 * most in the first lines, then to the earlier candidate (comma first).
 */
export function detectDelimiter(text: string): string {
	const lines = countDelimiters(text, 20) ?? countDelimitersIgnoringQuotes(text, 20);
	const total = (delimiter: string) => lines.reduce((sum, counts) => sum + (counts.get(delimiter) ?? 0), 0);
	let best = ",";
	let bestScore = [0, 0];
	for (const delimiter of CANDIDATE_DELIMITERS) {
		const score = [lines[0]?.get(delimiter) ?? 0, total(delimiter)];
		if (score[0] > bestScore[0] || (score[0] === bestScore[0] && score[0] > 0 && score[1] > bestScore[1])) {
			best = delimiter;
			bestScore = score;
		}
	}
	return best;
}

/**
 * Count the candidate delimiters of each of the first `maxLines` records. As in parseCsv, a quote only opens a
 * quoted field at the start of a field; elsewhere it is a plain character. Undefined if a quoted field never ends.
 */
function countDelimiters(text: string, maxLines: number): Map<string, number>[] | undefined {
	let counts = new Map<string, number>();
	const lines = [counts];
	let inQuotes = false;
	let fieldStart = true;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (inQuotes) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					i++;
				} else {
					inQuotes = false;
				}
			}
		} else if (ch === '"' && fieldStart) {
			inQuotes = true;
			fieldStart = false;
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && text[i + 1] === "\n") {
				i++;
			}
			if (lines.length >= maxLines) {
				return lines;
			}
			counts = new Map();
			lines.push(counts);
			fieldStart = true;
		} else if (CANDIDATE_DELIMITERS.includes(ch)) {
			counts.set(ch, (counts.get(ch) ?? 0) + 1);
			fieldStart = true;
		} else {
			fieldStart = false;
		}
	}
	return inQuotes ? undefined : lines;
}

function countDelimitersIgnoringQuotes(text: string, maxLines: number): Map<string, number>[] {
	return text
		.split(/\r\n|\r|\n/, maxLines)
		.map(line => {
			const counts = new Map<string, number>();
			for (const ch of line) {
				if (CANDIDATE_DELIMITERS.includes(ch)) {
					counts.set(ch, (counts.get(ch) ?? 0) + 1);
				}
			}
			return counts;
		});
}

export function parseCsv(input: string, delimiter: string): { rows: string[][]; format: CsvFormat } {
	const bom = input.startsWith("﻿");
	const text = bom ? input.slice(1) : input;
	const format: CsvFormat = {
		delimiter,
		eol: "\n",
		bom,
		trailingEol: false,
		quoted: new Set(),
		lines: [],
	};
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let inQuotes = false;
	let fieldQuoted = false;
	let eolFound = false;
	let rowStart = 0;

	const endField = () => {
		if (fieldQuoted) {
			format.quoted.add(`${rows.length}:${row.length}`);
		}
		row.push(field);
		field = "";
		fieldQuoted = false;
	};
	const endRow = (end: number, eol: string) => {
		endField();
		format.lines!.push({ text: text.slice(rowStart, end), eol, values: row.slice() });
		rows.push(row);
		row = [];
		format.trailingEol = eol !== "";
	};

	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (inQuotes) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					field += '"';
					i++;
				} else {
					inQuotes = false;
				}
			} else {
				field += ch;
			}
		} else if (ch === '"' && field === "" && !fieldQuoted) {
			inQuotes = true;
			fieldQuoted = true;
		} else if (ch === delimiter) {
			endField();
		} else if (ch === "\r" || ch === "\n") {
			const crlf = ch === "\r" && text[i + 1] === "\n";
			if (!eolFound) {
				format.eol = crlf ? "\r\n" : ch;
				eolFound = true;
			}
			endRow(i, crlf ? "\r\n" : ch);
			if (crlf) {
				i++;
			}
			rowStart = i + 1;
		} else {
			field += ch;
		}
	}
	if (field !== "" || fieldQuoted || row.length) {
		endRow(text.length, "");
	}
	return { rows, format };
}

export function serializeCsv(rows: string[][], format: CsvFormat): string {
	const { delimiter, eol, quoted } = format;
	const needsQuotes = (value: string) =>
		value.includes(delimiter) || value.includes('"') || value.includes("\n") || value.includes("\r");
	const unchanged = (row: string[], values: string[]) =>
		row.length === values.length && row.every((value, c) => value === values[c]);
	let out = format.bom ? "﻿" : "";
	rows.forEach((row, r) => {
		const original = format.lines?.[r];
		const line =
			original && unchanged(row, original.values)
				? original.text
				: row
						.map((value, c) =>
							quoted.has(`${r}:${c}`) || needsQuotes(value) ? `"${value.replace(/"/g, '""')}"` : value
						)
						.join(delimiter);
		out += line;
		// A last line that is empty only exists in the file if a line break ends it.
		if (r < rows.length - 1 || format.trailingEol || line === "") {
			out += original?.eol || eol;
		}
	});
	return out;
}
