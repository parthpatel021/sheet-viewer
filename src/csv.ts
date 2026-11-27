// Small RFC 4180 reader/writer. It keeps what is needed to write the file back as close as possible to the
// original: delimiter, line ending, BOM, final line break, ragged rows and which fields were quoted.

export interface CsvFormat {
	delimiter: string;
	eol: string;
	bom: boolean;
	trailingEol: boolean;
	// "row:col" of the fields that were quoted in the file.
	quoted: Set<string>;
}

const CANDIDATE_DELIMITERS = [",", ";", "\t", "|"];

/** Pick the delimiter that appears the most on the first line, outside quotes. */
export function detectDelimiter(text: string): string {
	const counts = new Map<string, number>();
	let inQuotes = false;
	for (const ch of text) {
		if (ch === '"') {
			inQuotes = !inQuotes;
		} else if (!inQuotes && (ch === "\n" || ch === "\r")) {
			break;
		} else if (!inQuotes && CANDIDATE_DELIMITERS.includes(ch)) {
			counts.set(ch, (counts.get(ch) ?? 0) + 1);
		}
	}
	let best = ",";
	let bestCount = 0;
	for (const [delimiter, count] of counts) {
		if (count > bestCount) {
			best = delimiter;
			bestCount = count;
		}
	}
	return best;
}

export function parseCsv(input: string, delimiter: string): { rows: string[][]; format: CsvFormat } {
	const bom = input.startsWith("﻿");
	const text = bom ? input.slice(1) : input;
	const format: CsvFormat = {
		delimiter,
		eol: "\n",
		bom,
		trailingEol: text.endsWith("\n") || text.endsWith("\r"),
		quoted: new Set(),
	};
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let inQuotes = false;
	let fieldQuoted = false;
	let eolFound = false;

	const endField = () => {
		if (fieldQuoted) {
			format.quoted.add(`${rows.length}:${row.length}`);
		}
		row.push(field);
		field = "";
		fieldQuoted = false;
	};
	const endRow = () => {
		endField();
		rows.push(row);
		row = [];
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
			if (crlf) {
				i++;
			}
			endRow();
		} else {
			field += ch;
		}
	}
	if (field !== "" || fieldQuoted || row.length) {
		endRow();
	}
	return { rows, format };
}

export function serializeCsv(rows: string[][], format: CsvFormat): string {
	const { delimiter, eol, quoted } = format;
	const needsQuotes = (value: string) =>
		value.includes(delimiter) || value.includes('"') || value.includes("\n") || value.includes("\r");
	const lines = rows.map((row, r) =>
		row
			.map((value, c) =>
				quoted.has(`${r}:${c}`) || needsQuotes(value) ? `"${value.replace(/"/g, '""')}"` : value
			)
			.join(delimiter)
	);
	return (format.bom ? "﻿" : "") + lines.join(eol) + (format.trailingEol && rows.length ? eol : "");
}
