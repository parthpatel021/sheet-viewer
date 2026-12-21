// @ts-check
(function () {
	const vscode = acquireVsCodeApi();

	const ROW_HEIGHT = 22;
	const OVERSCAN = 10;
	const WIDTH_SAMPLE_ROWS = 500;
	const CHAR_WIDTH = 7.5;
	const MIN_COL_WIDTH = 48;
	const MAX_COL_WIDTH = 320;
	const COL_OVERSCAN = 3;
	/** Narrowest width a column can be dragged to, and how many rows a double-click on its edge measures. */
	const MIN_RESIZE_WIDTH = 24;
	const FIT_SAMPLE_ROWS = 100000;
	/** Browsers cap the height of an element (about 33M px in Chromium, less elsewhere): scale the scroll range above this. */
	const MAX_BODY_HEIGHT = 10000000;
	const MAX_BAR_HEIGHT = 110;

	const grid = /** @type {HTMLDivElement} */ (document.getElementById("grid"));
	const table = /** @type {HTMLTableElement} */ (document.getElementById("table"));
	const tabs = /** @type {HTMLDivElement} */ (document.getElementById("tabs"));
	const status = /** @type {HTMLSpanElement} */ (document.getElementById("status"));
	const cellRef = /** @type {HTMLInputElement} */ (document.getElementById("cell-ref"));
	const cellValue = /** @type {HTMLTextAreaElement} */ (document.getElementById("cell-value"));
	const search = /** @type {HTMLInputElement} */ (document.getElementById("search"));
	const headerToggle = /** @type {HTMLInputElement} */ (document.getElementById("header-toggle"));
	const openText = /** @type {HTMLButtonElement} */ (document.getElementById("open-text"));

	// In-cell editor, positioned over the cell being edited. It lives inside the grid so it scrolls with it.
	const editor = document.createElement("textarea");
	editor.className = "cell-editor";
	editor.rows = 1;
	editor.wrap = "off";
	editor.spellcheck = false;
	editor.hidden = true;
	grid.appendChild(editor);

	const saved = vscode.getState() || {};
	const state = {
		/** @type {Array<{name: string, rows: string[][], colCount: number, rowOffset: number, colOffset: number}>} */
		sheets: [],
		sheetIndex: saved.sheetIndex || 0,
		filter: saved.filter || "",
		header: !!saved.header,
		/** Indices into sheet.rows that are shown in the body, after header and filter. */
		/** @type {number[]} */
		visibleRows: [],
		/**
		 * Selected cell, whole row or whole column. `row` is a position in visibleRows, `col` a column index.
		 * In "row" mode `col` and in "col" mode `row` are only kept as the anchor for keyboard moves.
		 * @type {{mode: "cell" | "row" | "col", row: number, col: number} | null}
		 */
		selection: null,
		editable: false,
	};
	/**
	 * Selection and scroll position of each sheet, by sheet name, so that switching sheets or reloading the file
	 * does not lose them.
	 * @typedef {{mode: "cell" | "row" | "col", row: number, col: number}} Selection
	 * @type {Record<string, {selection: Selection | null, scrollTop: number, scrollLeft: number}>}
	 */
	const views = saved.views || {};
	/**
	 * Column widths set by the user, by sheet name and column index, in px.
	 * @type {Record<string, Record<number, number>>}
	 */
	const customWidths = saved.widths || {};
	/**
	 * Sort of each sheet, by sheet name. It only changes the order the rows are shown in, never the file.
	 * @typedef {{col: number, dir: "asc" | "desc"}} Sort
	 * @type {Record<string, Sort>}
	 */
	const sorts = saved.sorts || {};
	/** Rows edited since the filter last changed: they stay shown even when they stop matching, like in a spreadsheet. */
	/** @type {Set<number>} */
	let pinnedRows = new Set();
	/** True after Escape in the grid: the next Tab leaves the grid instead of moving to the next cell. */
	let tabLeaves = false;
	/** Whether the user changed the text of the cell editor / of the top bar, so an untouched one never posts an edit. */
	let editorDirty = false;
	let barDirty = false;
	/** Reference of the selection, shown in the cell reference box when the user is not typing in it. */
	let cellRefText = "";

	/**
	 * Cell being edited, in the in-cell editor or in the top bar. `row` is an index in sheet.rows.
	 * @typedef {{sheet: number, row: number, col: number}} CellTarget
	 */
	/** @type {CellTarget | null} */
	let editing = null;
	/** @type {CellTarget | null} */
	let barTarget = null;
	/**
	 * Empty row added at the end by Enter on the last row. It only exists here until one of its cells gets a
	 * value, and is dropped when the selection leaves it. `row` is an index in sheet.rows.
	 * @type {{sheet: number, row: number} | null}
	 */
	let draft = null;
	/** Row count of each sheet when loaded: rows added after it are dropped again once they are empty. */
	/** @type {number[]} */
	let loadedRowCounts = [];

	search.value = state.filter;
	headerToggle.checked = state.header;

	/** @type {HTMLTableSectionElement | undefined} */
	let tbody;
	/** @type {HTMLTableRowElement | undefined} */
	let lettersRow;
	/** Horizontal layout of the current sheet: left edge of each column, plus the total at the end. */
	let colLefts = [0];
	let rowNumWidth = 40;
	/** Key of the window of rows and columns in the DOM, to skip rebuilding it when nothing changed. */
	let windowKey = "";

	function saveView() {
		const sheet = currentSheet();
		if (sheet) {
			views[sheet.name] = { selection: state.selection, scrollTop: grid.scrollTop, scrollLeft: grid.scrollLeft };
		}
	}

	function persist() {
		saveView();
		vscode.setState({
			sheetIndex: state.sheetIndex,
			filter: state.filter,
			header: state.header,
			views,
			widths: customWidths,
			sorts,
		});
	}

	/** Restore the selection and scroll position remembered for the current sheet, where still valid. */
	function restoreView() {
		const sheet = currentSheet();
		const view = sheet && views[sheet.name];
		state.selection = null;
		grid.scrollTop = 0;
		grid.scrollLeft = 0;
		if (!view) {
			return;
		}
		const sel = view.selection;
		if (sel && sel.row < state.visibleRows.length && sel.col < sheet.colCount) {
			state.selection = { mode: sel.mode, row: sel.row, col: sel.col };
		}
		grid.scrollTop = view.scrollTop || 0;
		grid.scrollLeft = view.scrollLeft || 0;
	}

	function currentSheet() {
		return state.sheets[state.sheetIndex];
	}

	/** @param {number} index zero-based column index */
	function columnName(index) {
		let name = "";
		let n = index + 1;
		while (n > 0) {
			const rem = (n - 1) % 26;
			name = String.fromCharCode(65 + rem) + name;
			n = Math.floor((n - 1) / 26);
		}
		return name;
	}

	function filterNeedle() {
		return state.filter.trim().toLowerCase();
	}

	/**
	 * @param {string[]} row
	 * @param {string} needle
	 */
	function rowMatches(row, needle) {
		return row.some(v => String(v).toLowerCase().includes(needle));
	}

	function computeVisibleRows() {
		const sheet = currentSheet();
		const start = state.header ? 1 : 0;
		const needle = filterNeedle();
		const result = [];
		for (let i = start; i < sheet.rows.length; i++) {
			if (!needle || pinnedRows.has(i) || rowMatches(sheet.rows[i], needle)) {
				result.push(i);
			}
		}
		state.visibleRows = sortRows(result);
	}

	/** @returns {Sort | null} the sort of the current sheet, if its column still exists */
	function currentSort() {
		const sheet = currentSheet();
		const sort = sheet && sorts[sheet.name];
		return sort && sort.col < sheet.colCount ? sort : null;
	}

	const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

	/**
	 * Value a cell is sorted by: a number for numeric text, the trimmed text otherwise, null for an empty cell.
	 * @param {unknown} value
	 * @returns {number | string | null}
	 */
	function sortKey(value) {
		const text = String(value ?? "").trim();
		if (text === "") {
			return null;
		}
		if (isNumeric(text)) {
			const number = Number(text.replace(/[$€£¥,%]/g, ""));
			return text.endsWith("%") ? number / 100 : number;
		}
		return text;
	}

	/**
	 * Order of two rows under a sort, like a spreadsheet: numbers before text, empty cells always last, and rows
	 * with equal values in their file order.
	 * @param {{row: number, key: number | string | null}} a
	 * @param {{row: number, key: number | string | null}} b
	 * @param {Sort} sort
	 */
	function compareSortItems(a, b, sort) {
		if (a.key === null || b.key === null) {
			return a.key === b.key ? a.row - b.row : a.key === null ? 1 : -1;
		}
		let order;
		if (typeof a.key === "number") {
			order = typeof b.key === "number" ? a.key - b.key : -1;
		} else {
			order = typeof b.key === "number" ? 1 : collator.compare(a.key, b.key);
		}
		return (sort.dir === "asc" ? order : -order) || a.row - b.row;
	}

	/**
	 * Rows of the current sheet in the order of its sort.
	 * @param {number[]} rows indices in sheet.rows, in file order
	 */
	function sortRows(rows) {
		const sort = currentSort();
		if (!sort) {
			return rows;
		}
		const sheet = currentSheet();
		const items = rows.map(row => ({ row, key: sortKey(sheet.rows[row][sort.col]) }));
		items.sort((a, b) => compareSortItems(a, b, sort));
		return items.map(item => item.row);
	}

	/**
	 * Position of a row in visibleRows, or -1 when it is not shown.
	 * @param {number} rowIndex index in sheet.rows
	 */
	function positionOf(rowIndex) {
		if (currentSort()) {
			return state.visibleRows.indexOf(rowIndex);
		}
		const position = lowerBound(rowIndex);
		return state.visibleRows[position] === rowIndex ? position : -1;
	}

	/**
	 * Where a row that is not shown goes in visibleRows: its file order, or its place in the sort.
	 * @param {number} rowIndex index in sheet.rows
	 */
	function insertionPoint(rowIndex) {
		const sort = currentSort();
		if (!sort) {
			return lowerBound(rowIndex);
		}
		const sheet = currentSheet();
		const item = { row: rowIndex, key: sortKey(sheet.rows[rowIndex][sort.col]) };
		const rows = state.visibleRows;
		let lo = 0;
		let hi = rows.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			const other = { row: rows[mid], key: sortKey(sheet.rows[rows[mid]][sort.col]) };
			if (compareSortItems(other, item, sort) < 0) {
				lo = mid + 1;
			} else {
				hi = mid;
			}
		}
		return lo;
	}

	/**
	 * Position of a row in visibleRows when it is in file order (no sort), or where it would be inserted.
	 * @param {number} rowIndex index in sheet.rows
	 */
	function lowerBound(rowIndex) {
		const rows = state.visibleRows;
		let lo = 0;
		let hi = rows.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (rows[mid] < rowIndex) {
				lo = mid + 1;
			} else {
				hi = mid;
			}
		}
		return lo;
	}

	function columnWidths() {
		const sheet = currentSheet();
		const widths = new Array(sheet.colCount).fill(0);
		const limit = Math.min(sheet.rows.length, WIDTH_SAMPLE_ROWS);
		for (let r = 0; r < limit; r++) {
			const row = sheet.rows[r];
			for (let c = 0; c < sheet.colCount; c++) {
				const len = row[c] === undefined ? 0 : String(row[c]).length;
				if (len > widths[c]) {
					widths[c] = len;
				}
			}
		}
		const custom = customWidths[sheet.name] || {};
		return widths.map((len, c) => custom[c] ?? Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, len * CHAR_WIDTH + 16)));
	}

	/**
	 * Set the width of a column of the current sheet, and remember it for the next renders.
	 * @param {number} col
	 * @param {number} width in px
	 */
	function setColumnWidth(col, width) {
		const sheet = currentSheet();
		const colEl = /** @type {HTMLElement | undefined} */ (table.querySelector("colgroup")?.children[col + 1]);
		if (!sheet || !colEl) {
			return;
		}
		width = Math.round(Math.max(MIN_RESIZE_WIDTH, width));
		(customWidths[sheet.name] ??= {})[col] = width;
		colEl.style.width = `${width}px`;
		const delta = width - (colLefts[col + 1] - colLefts[col]);
		for (let c = col + 1; c < colLefts.length; c++) {
			colLefts[c] += delta;
		}
		table.style.width = `${colLefts[colLefts.length - 1] + rowNumWidth}px`;
		// The columns in view may have changed.
		renderBody();
	}

	/**
	 * Width that fits the longest value of a column (header row included), measured in the font of the grid.
	 * @param {number} col
	 */
	function fittedWidth(col) {
		const sheet = currentSheet();
		const context = document.createElement("canvas").getContext("2d");
		if (!sheet || !context) {
			return MIN_COL_WIDTH;
		}
		context.font = getComputedStyle(table).font;
		let widest = context.measureText(columnName(col + sheet.colOffset)).width;
		const limit = Math.min(sheet.rows.length, FIT_SAMPLE_ROWS);
		for (let r = 0; r < limit; r++) {
			const value = sheet.rows[r][col];
			if (value) {
				// Several lines are shown on one line, so the whole value counts.
				widest = Math.max(widest, context.measureText(String(value)).width);
			}
		}
		// Cell padding and border, plus a little room for bold header text.
		return Math.ceil(widest) + 20;
	}

	/** Rebuild the whole table: used on load, sheet switch, header toggle and filter change. */
	function renderTable() {
		table.textContent = "";
		tbody = undefined;
		lettersRow = undefined;
		windowKey = "";
		const sheet = currentSheet();
		if (!sheet || sheet.colCount === 0) {
			// Nothing to select in a sheet without columns.
			state.visibleRows = [];
			state.selection = null;
			updateStatus();
			return;
		}
		computeVisibleRows();

		const colgroup = document.createElement("colgroup");
		const rowNumCol = document.createElement("col");
		rowNumWidth = Math.max(40, String(sheet.rows.length + sheet.rowOffset).length * 8 + 16);
		rowNumCol.style.width = `${rowNumWidth}px`;
		colgroup.appendChild(rowNumCol);
		colLefts = [0];
		for (const width of columnWidths()) {
			const col = document.createElement("col");
			col.style.width = `${width}px`;
			colLefts.push(colLefts[colLefts.length - 1] + width);
			colgroup.appendChild(col);
		}
		table.style.width = `${colLefts[colLefts.length - 1] + rowNumWidth}px`;
		table.appendChild(colgroup);

		const thead = document.createElement("thead");
		const letters = document.createElement("tr");
		letters.className = "letters";
		lettersRow = letters;
		letters.appendChild(cornerCell());
		const sort = currentSort();
		for (let c = 0; c < sheet.colCount; c++) {
			const th = document.createElement("th");
			const name = columnName(c + sheet.colOffset);
			th.textContent = name;
			th.dataset.col = String(c);
			const resizer = document.createElement("span");
			resizer.className = "col-resizer";
			resizer.title = "Drag to resize, double-click to fit";
			th.appendChild(resizer);
			const sorted = sort && sort.col === c ? sort.dir : null;
			if (sorted) {
				th.setAttribute("aria-sort", sorted === "asc" ? "ascending" : "descending");
			}
			const button = document.createElement("button");
			button.className = "sort-button" + (sorted ? " active" : "");
			button.tabIndex = -1;
			button.textContent = sorted === "asc" ? "↑" : sorted === "desc" ? "↓" : "⇅";
			button.title =
				sorted === "asc"
					? `Sorted by column ${name}, ascending: click to sort descending`
					: sorted === "desc"
						? `Sorted by column ${name}, descending: click to restore the file order`
						: `Sort rows by column ${name}`;
			button.setAttribute("aria-label", button.title);
			th.appendChild(button);
			letters.appendChild(th);
		}
		thead.appendChild(letters);
		if (state.header && sheet.rows.length) {
			const headerRow = document.createElement("tr");
			headerRow.className = "header-row";
			const num = document.createElement("th");
			num.className = "row-num";
			num.textContent = String(sheet.rowOffset + 1);
			headerRow.appendChild(num);
			for (let c = 0; c < sheet.colCount; c++) {
				const th = document.createElement("th");
				const value = sheet.rows[0][c] ?? "";
				th.textContent = value;
				th.title = value;
				th.dataset.col = String(c);
				headerRow.appendChild(th);
			}
			thead.appendChild(headerRow);
		}
		table.appendChild(thead);

		tbody = document.createElement("tbody");
		table.appendChild(tbody);
		renderBody();
		updateStatus();
	}

	/**
	 * @param {number} row position in visibleRows
	 * @param {number} col
	 */
	function inSelection(row, col) {
		const sel = state.selection;
		if (!sel) {
			return false;
		}
		if (sel.mode === "row") {
			return sel.row === row;
		}
		if (sel.mode === "col") {
			return sel.col === col;
		}
		return sel.row === row && sel.col === col;
	}

	/** Highlight the column letters of the selection, like Excel does. */
	function updateHeadHighlight() {
		const sel = state.selection;
		for (const th of table.querySelectorAll("thead tr.letters th.head-active")) {
			th.classList.remove("head-active");
		}
		if (!sel || !lettersRow) {
			return;
		}
		if (sel.mode === "row") {
			for (const th of lettersRow.querySelectorAll("th[data-col]")) {
				th.classList.add("head-active");
			}
		} else {
			lettersRow.querySelector(`th[data-col="${sel.col}"]`)?.classList.add("head-active");
		}
	}

	function cornerCell() {
		const th = document.createElement("th");
		th.className = "corner";
		return th;
	}

	/** @param {number} height */
	function spacer(height) {
		const tr = document.createElement("tr");
		tr.className = "spacer";
		const td = document.createElement("td");
		td.colSpan = currentSheet().colCount + 1;
		td.style.height = `${height}px`;
		tr.appendChild(td);
		return tr;
	}

	/**
	 * Cell standing in for the columns that are not rendered.
	 * @param {number} count
	 */
	function colSpacer(count) {
		const td = document.createElement("td");
		td.className = "col-spacer";
		td.colSpan = count;
		return td;
	}

	/**
	 * @param {number} x horizontal position inside the columns, in px
	 * @returns {number} index of the column holding it
	 */
	function columnAt(x) {
		let lo = 0;
		let hi = colLefts.length - 2;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (colLefts[mid] <= x) {
				lo = mid;
			} else {
				hi = mid - 1;
			}
		}
		return lo;
	}

	/** Height of the body, and how much the scroll position is scaled down to keep it under MAX_BODY_HEIGHT. */
	function bodyMetrics() {
		const headHeight = table.tHead ? table.tHead.offsetHeight : 0;
		const viewHeight = Math.max(0, grid.clientHeight - headHeight);
		const rawHeight = state.visibleRows.length * ROW_HEIGHT;
		if (rawHeight <= MAX_BODY_HEIGHT) {
			return { viewHeight, bodyHeight: rawHeight, scale: 1 };
		}
		return { viewHeight, bodyHeight: MAX_BODY_HEIGHT, scale: (MAX_BODY_HEIGHT - viewHeight) / (rawHeight - viewHeight) };
	}

	/**
	 * Render only the rows and columns inside the viewport, padded by spacers to keep the scrollbars right. Does
	 * nothing when that window did not change, unless forced (the data changed).
	 * @param {boolean} [force]
	 */
	function renderBody(force = false) {
		const sheet = currentSheet();
		if (!sheet || !tbody) {
			return;
		}
		const total = state.visibleRows.length;
		const { bodyHeight, scale } = bodyMetrics();
		const position = grid.scrollTop / scale;
		const first = Math.max(0, Math.floor(position / ROW_HEIGHT) - OVERSCAN);
		const count = Math.ceil(grid.clientHeight / ROW_HEIGHT) + OVERSCAN * 2;
		const last = Math.min(total, first + count);
		const colFirst = Math.max(0, columnAt(grid.scrollLeft) - COL_OVERSCAN);
		const colLast = Math.min(sheet.colCount, columnAt(grid.scrollLeft + grid.clientWidth) + 1 + COL_OVERSCAN);
		const key = [first, last, colFirst, colLast, total, scale].join();
		if (!force && key === windowKey) {
			return;
		}
		windowKey = key;

		// Rows are rendered where the scroll position puts them, which differs from first * ROW_HEIGHT when scaled.
		const topHeight =
			scale === 1 ? first * ROW_HEIGHT : Math.max(0, grid.scrollTop - (position - first * ROW_HEIGHT));
		const bottomHeight = Math.max(0, bodyHeight - topHeight - (last - first) * ROW_HEIGHT);
		const fragment = document.createDocumentFragment();
		if (topHeight > 0) {
			fragment.appendChild(spacer(topHeight));
		}
		const sel = state.selection;
		for (let i = first; i < last; i++) {
			const rowIndex = state.visibleRows[i];
			const row = sheet.rows[rowIndex];
			const tr = document.createElement("tr");
			tr.dataset.row = String(i);
			const num = document.createElement("th");
			num.className = "row-num";
			num.textContent = String(rowIndex + sheet.rowOffset + 1);
			if (sel && (sel.mode === "col" || sel.row === i)) {
				num.classList.add("head-active");
			}
			tr.appendChild(num);
			if (colFirst > 0) {
				tr.appendChild(colSpacer(colFirst));
			}
			for (let c = colFirst; c < colLast; c++) {
				const td = document.createElement("td");
				const value = row[c] ?? "";
				td.textContent = value;
				td.dataset.col = String(c);
				if (value !== "" && isNumeric(value)) {
					td.className = "num";
				}
				if (inSelection(i, c)) {
					td.classList.add(sel && sel.mode === "cell" ? "selected" : "in-range");
				}
				tr.appendChild(td);
			}
			if (colLast < sheet.colCount) {
				tr.appendChild(colSpacer(sheet.colCount - colLast));
			}
			fragment.appendChild(tr);
		}
		if (bottomHeight > 0) {
			fragment.appendChild(spacer(bottomHeight));
		}
		tbody.replaceChildren(fragment);
	}

	/** Update the selection classes of the rendered cells in place, so that no cell is replaced by a click. */
	function updateSelectionClasses() {
		if (!tbody) {
			return;
		}
		for (const el of tbody.querySelectorAll(".selected, .in-range, .head-active")) {
			el.classList.remove("selected", "in-range", "head-active");
		}
		const sel = state.selection;
		if (!sel) {
			return;
		}
		for (const tr of tbody.rows) {
			if (tr.dataset.row === undefined) {
				continue;
			}
			const row = Number(tr.dataset.row);
			if (sel.mode !== "col" && row !== sel.row) {
				continue;
			}
			tr.querySelector("th.row-num")?.classList.add("head-active");
			if (sel.mode === "row") {
				for (const td of tr.querySelectorAll("td[data-col]")) {
					td.classList.add("in-range");
				}
			} else {
				tr.querySelector(`td[data-col="${sel.col}"]`)?.classList.add(sel.mode === "cell" ? "selected" : "in-range");
			}
		}
	}

	/**
	 * Numbers are right-aligned: optional sign and currency symbol, no leading zeros (codes like 0042 are text),
	 * thousands separators only in groups of three, optional decimals, exponent and percent.
	 * @param {unknown} value
	 */
	function isNumeric(value) {
		return /^[-+]?[$€£¥]?(?:(?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?%?$/.test(
			String(value).trim()
		);
	}

	function renderTabs() {
		tabs.textContent = "";
		state.sheets.forEach((sheet, index) => {
			const tab = document.createElement("button");
			tab.className = "tab" + (index === state.sheetIndex ? " active" : "");
			tab.textContent = sheet.name;
			tab.title = sheet.name;
			tab.addEventListener("click", () => {
				selectSheet(index);
				// The clicked button may be gone after the re-render: keep the keyboard working in the grid.
				grid.focus({ preventScroll: true });
			});
			tabs.appendChild(tab);
		});
		// A single CSV sheet does not need tabs.
		tabs.hidden = state.sheets.length <= 1;
		tabs.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}

	/** @param {number} index */
	function selectSheet(index) {
		if (index === state.sheetIndex) {
			return;
		}
		commitEdit();
		commitBar();
		discardDraft();
		saveView();
		state.sheetIndex = index;
		pinnedRows = new Set();
		renderTabs();
		renderTable();
		restoreView();
		renderBody(true);
		updateSelectionBar();
		persist();
	}

	function updateStatus() {
		const sheet = currentSheet();
		if (!sheet) {
			status.textContent = "";
			return;
		}
		if (sheet.colCount === 0) {
			status.textContent = "0 rows";
			return;
		}
		const dataRows = Math.max(0, sheet.rows.length - (state.header ? 1 : 0));
		const shown = state.filter.trim() ? `${state.visibleRows.length.toLocaleString()} of ` : "";
		const sort = currentSort();
		const sorted = sort ? ` · sorted by ${columnName(sort.col + sheet.colOffset)} ${sort.dir === "asc" ? "↑" : "↓"}` : "";
		status.textContent = `${shown}${dataRows.toLocaleString()} rows × ${sheet.colCount.toLocaleString()} columns${sorted}`;
	}

	/**
	 * Quote a value for a tab-separated clipboard text like Excel does, when it holds a tab, a line break or a quote.
	 * @param {string} value
	 * @param {boolean} [quoteQuotes] whether a lone quote also needs quoting (not for a single cell)
	 */
	function quoteValue(value, quoteQuotes = true) {
		return (quoteQuotes ? /[\t\r\n"]/ : /[\t\r\n]/).test(value) ? `"${value.replace(/"/g, '""')}"` : value;
	}

	/**
	 * Values of the selected row or column.
	 * @param {Selection} sel
	 * @returns {string[]}
	 */
	function selectedValues(sel) {
		const sheet = currentSheet();
		if (sel.mode === "row") {
			const row = sheet.rows[state.visibleRows[sel.row]];
			return Array.from({ length: sheet.colCount }, (_, c) => String(row[c] ?? ""));
		}
		return state.visibleRows.map(r => String(sheet.rows[r][sel.col] ?? ""));
	}

	/** Text of the selection: one value, a tab-separated row, or one value per line for a column. */
	function selectionText() {
		const sheet = currentSheet();
		const sel = state.selection;
		if (!sheet || !sel) {
			return "";
		}
		if (sel.mode === "row") {
			return selectedValues(sel).map(v => quoteValue(v)).join("\t");
		}
		if (sel.mode === "col") {
			return selectedValues(sel).map(v => quoteValue(v)).join("\n");
		}
		return quoteValue(String(sheet.rows[state.visibleRows[sel.row]][sel.col] ?? ""), false);
	}

	/** Grow the top bar to its content, up to a few lines. */
	function fitBar() {
		cellValue.style.height = "auto";
		cellValue.style.height = `${Math.min(MAX_BAR_HEIGHT, cellValue.scrollHeight + 2)}px`;
	}

	function updateSelectionBar() {
		const sheet = currentSheet();
		const sel = state.selection;
		updateHeadHighlight();
		if (!sheet || !sel) {
			setCellRef("");
			cellValue.value = "";
			cellValue.readOnly = true;
			fitBar();
			return;
		}
		cellValue.readOnly = !state.editable || sel.mode !== "cell";
		const rowNumber = state.visibleRows[sel.row] + sheet.rowOffset + 1;
		const colName = columnName(sel.col + sheet.colOffset);
		if (sel.mode === "row") {
			setCellRef(`${rowNumber}:${rowNumber}`);
			cellValue.value = selectedValues(sel).join(" | ").replace(/\r?\n/g, "⏎");
		} else if (sel.mode === "col") {
			setCellRef(`${colName}:${colName}`);
			cellValue.value = selectedValues(sel).join(" | ").replace(/\r?\n/g, "⏎");
		} else {
			setCellRef(colName + rowNumber);
			cellValue.value = String(sheet.rows[state.visibleRows[sel.row]][sel.col] ?? "");
		}
		fitBar();
	}

	/**
	 * @param {number} row
	 * @param {number} col
	 * @param {"cell" | "row" | "col"} [mode]
	 */
	function select(row, col, mode = "cell") {
		commitEdit();
		commitBar();
		const sheet = currentSheet();
		if (!sheet || !state.visibleRows.length || !sheet.colCount) {
			return;
		}
		row = Math.max(0, Math.min(state.visibleRows.length - 1, row));
		if (draft && (mode === "col" || state.visibleRows[row] !== draft.row)) {
			discardDraft();
			row = Math.min(state.visibleRows.length - 1, row);
		}
		col = Math.max(0, Math.min(sheet.colCount - 1, col));
		tabLeaves = false;
		state.selection = { mode, row, col };
		scrollIntoView(mode === "col" ? null : row, mode === "row" ? null : col);
		// Only rebuilds the rows when the scroll moved to another window: the clicked cell must stay in the DOM,
		// or the second click of a double click would hit a detached element.
		renderBody();
		updateSelectionClasses();
		updateSelectionBar();
		persist();
	}

	/**
	 * @param {number | null} row null to leave the vertical scroll alone
	 * @param {number | null} col null to leave the horizontal scroll alone
	 */
	function scrollIntoView(row, col) {
		if (row !== null) {
			const { viewHeight, scale } = bodyMetrics();
			const top = row * ROW_HEIGHT;
			const position = grid.scrollTop / scale;
			if (top < position) {
				grid.scrollTop = top * scale;
			} else if (top + ROW_HEIGHT > position + viewHeight) {
				grid.scrollTop = (top + ROW_HEIGHT - viewHeight) * scale;
			}
		}
		if (col === null || col >= colLefts.length - 1) {
			return;
		}
		const left = colLefts[col];
		const width = colLefts[col + 1] - left;
		const viewWidth = grid.clientWidth - rowNumWidth;
		if (left < grid.scrollLeft) {
			grid.scrollLeft = left;
		} else if (left + width > grid.scrollLeft + viewWidth) {
			grid.scrollLeft = left + width - viewWidth;
		}
	}

	let scrollFrame = 0;
	grid.addEventListener("scroll", () => {
		if (scrollFrame) {
			return;
		}
		scrollFrame = requestAnimationFrame(() => {
			scrollFrame = 0;
			renderBody();
			persist();
		});
	});

	// The window size, but also the toolbar wrapping, changes how many rows and columns fit.
	new ResizeObserver(() => renderBody()).observe(grid);

	grid.addEventListener("focusout", () => {
		tabLeaves = false;
	});

	grid.addEventListener("mousedown", event => {
		const target = /** @type {HTMLElement} */ (event.target);
		const sel = state.selection;

		// Right edge of a column letter: resize the column.
		const resizer = /** @type {HTMLElement | null} */ (target.closest(".col-resizer"));
		if (resizer) {
			event.preventDefault();
			if (event.button === 0) {
				startResize(Number(/** @type {HTMLElement} */ (resizer.parentElement).dataset.col), event.clientX);
			}
			return;
		}

		// Sort button in a column letter: sort the rows by that column, without changing the selection.
		const sortButton = /** @type {HTMLElement | null} */ (target.closest(".sort-button"));
		if (sortButton) {
			// Keep the focus (and the keyboard) in the grid.
			event.preventDefault();
			const th = /** @type {HTMLElement | null} */ (sortButton.closest("th[data-col]"));
			if (th) {
				toggleSort(Number(th.dataset.col));
			}
			return;
		}

		// Column letter (or header-row cell): select the whole column.
		const colHead = /** @type {HTMLElement | null} */ (target.closest("thead th[data-col]"));
		if (colHead) {
			select(sel ? sel.row : 0, Number(colHead.dataset.col), "col");
			return;
		}

		const tr = /** @type {HTMLElement | null} */ (target.closest("tbody tr[data-row]"));
		if (!tr) {
			return;
		}
		const row = Number(tr.dataset.row);

		// Row number: select the whole row.
		if (target.closest("th.row-num")) {
			select(row, sel ? sel.col : 0, "row");
			return;
		}

		const td = /** @type {HTMLElement | null} */ (target.closest("td[data-col]"));
		if (td) {
			select(row, Number(td.dataset.col));
		}
	});

	/**
	 * Drag the edge of a column letter to resize the column, until the mouse button is released.
	 * @param {number} col
	 * @param {number} startX
	 */
	function startResize(col, startX) {
		// The cell editor is positioned over its cell: a resize would leave it in the wrong place.
		commitEdit();
		const startWidth = colLefts[col + 1] - colLefts[col];
		document.body.classList.add("resizing");
		/** @param {MouseEvent} event */
		const move = event => {
			if (!(event.buttons & 1)) {
				// Released outside the webview, where the mouseup was not seen.
				end();
				return;
			}
			setColumnWidth(col, startWidth + event.clientX - startX);
		};
		const end = () => {
			window.removeEventListener("mousemove", move);
			window.removeEventListener("mouseup", end);
			document.body.classList.remove("resizing");
			persist();
		};
		window.addEventListener("mousemove", move);
		window.addEventListener("mouseup", end);
	}

	/** @returns {CellTarget | null} the selected cell, when a single cell is selected */
	function selectedCell() {
		const sel = state.selection;
		if (!sel || sel.mode !== "cell" || !currentSheet()) {
			return null;
		}
		return { sheet: state.sheetIndex, row: state.visibleRows[sel.row], col: sel.col };
	}

	/** Add an empty row after the last one and select its cell in the same column. */
	function addDraftRow() {
		const sheet = currentSheet();
		const sel = state.selection;
		if (!state.editable || draft || !sheet || !sel) {
			return;
		}
		draft = { sheet: state.sheetIndex, row: sheet.rows.length };
		sheet.rows.push([]);
		state.visibleRows.push(draft.row);
		updateStatus();
		select(state.visibleRows.length - 1, sel.col);
	}

	/** Remove the draft row, unless a value was entered in it meanwhile. */
	function discardDraft() {
		if (!draft) {
			return;
		}
		const { sheet: sheetIndex, row } = draft;
		draft = null;
		const sheet = state.sheets[sheetIndex];
		if (!sheet || sheet.rows.length !== row + 1 || sheet.rows[row].some(v => v !== "")) {
			return;
		}
		sheet.rows.pop();
		if (sheetIndex === state.sheetIndex) {
			state.visibleRows = state.visibleRows.filter(r => r !== row);
			pinnedRows.delete(row);
			const sel = state.selection;
			if (sel && sel.row >= state.visibleRows.length) {
				state.selection = state.visibleRows.length ? { ...sel, row: state.visibleRows.length - 1 } : null;
			}
			renderBody(true);
			updateStatus();
		}
	}

	/**
	 * Store a value locally. Edits made here are also sent to the extension, which owns undo/redo and saving.
	 * @param {CellTarget} target
	 * @param {string} value
	 */
	function applyCell(target, value) {
		const sheet = state.sheets[target.sheet];
		if (!sheet) {
			return;
		}
		const needle = target.sheet === state.sheetIndex ? filterNeedle() : "";
		if (needle) {
			// A row that is shown stays shown after its edit, even when it stops matching the filter, until the
			// filter changes (like in a spreadsheet).
			if (positionOf(target.row) >= 0) {
				pinnedRows.add(target.row);
			}
		}
		const rowCount = sheet.rows.length;
		while (sheet.rows.length <= target.row) {
			sheet.rows.push([]);
		}
		const cells = sheet.rows[target.row];
		if (value !== "" || target.col < cells.length) {
			while (cells.length < target.col) {
				cells.push("");
			}
			cells[target.col] = value;
		}
		if (draft && draft.sheet === target.sheet && draft.row === target.row && value !== "") {
			// The draft row became a real row.
			draft = null;
		}
		// Undoing the first value of a new row removes the row again. Rows that exist on disk are kept.
		const loadedRows = loadedRowCounts[target.sheet] ?? 0;
		while (
			sheet.rows.length > loadedRows &&
			!(draft && draft.sheet === target.sheet && draft.row === sheet.rows.length - 1) &&
			sheet.rows[sheet.rows.length - 1].every(v => v === "")
		) {
			sheet.rows.pop();
		}
		if (target.sheet !== state.sheetIndex) {
			return;
		}
		const sel = state.selection;
		if (sheet.rows.length !== rowCount) {
			// Rows added (redo) or removed (undo) at the end of the sheet.
			state.visibleRows = state.visibleRows.filter(r => r < sheet.rows.length);
			for (const row of pinnedRows) {
				if (row >= sheet.rows.length) {
					pinnedRows.delete(row);
				}
			}
			const start = Math.max(rowCount, state.header ? 1 : 0);
			for (let r = start; r < sheet.rows.length; r++) {
				if (!needle || pinnedRows.has(r) || rowMatches(sheet.rows[r], needle)) {
					state.visibleRows.push(r);
				}
			}
			if (sel && sel.row >= state.visibleRows.length) {
				state.selection = state.visibleRows.length ? { ...sel, row: state.visibleRows.length - 1 } : null;
			}
			updateStatus();
		} else if (needle && target.row < sheet.rows.length && !(state.header && target.row === 0)) {
			// The edit may make a hidden row match (undo/redo, or an edit made in another view).
			if (positionOf(target.row) < 0 && rowMatches(sheet.rows[target.row], needle)) {
				const position = insertionPoint(target.row);
				state.visibleRows.splice(position, 0, target.row);
				if (sel && sel.row >= position) {
					state.selection = { ...sel, row: sel.row + 1 };
				}
				updateStatus();
			}
		}
		if (state.header && target.row === 0) {
			const th = table.querySelector(`thead tr.header-row th[data-col="${target.col}"]`);
			if (th) {
				// Only the header cell changed: keep the scroll position.
				th.textContent = value;
				/** @type {HTMLElement} */ (th).title = value;
			} else {
				// The sheet had no header row yet.
				const scrollTop = grid.scrollTop;
				renderTable();
				grid.scrollTop = scrollTop;
			}
			renderBody(true);
		} else {
			renderBody(true);
		}
		if (!editing && document.activeElement !== cellValue) {
			updateSelectionBar();
		}
	}

	/**
	 * @param {CellTarget} target
	 * @param {string} value
	 */
	function setCell(target, value) {
		const current = state.sheets[target.sheet]?.rows[target.row]?.[target.col] ?? "";
		if (current === value) {
			return;
		}
		applyCell(target, value);
		vscode.postMessage({ type: "edit", ...target, value });
	}

	/** @param {string} [initial] text that replaces the cell value (typing), or undefined to edit it (F2) */
	function startEdit(initial) {
		const sel = state.selection;
		const target = selectedCell();
		if (!state.editable || !sel || !target) {
			return;
		}
		scrollIntoView(sel.row, sel.col);
		renderBody();
		const td = /** @type {HTMLElement | null} */ (
			tbody?.querySelector(`tr[data-row="${sel.row}"] td[data-col="${sel.col}"]`) ?? null
		);
		if (!td) {
			return;
		}
		editing = target;
		editorDirty = false;
		if (!editor.isConnected) {
			grid.appendChild(editor);
		}
		editor.style.top = `${table.offsetTop + td.offsetTop}px`;
		editor.style.left = `${table.offsetLeft + td.offsetLeft}px`;
		editor.style.width = `${Math.max(td.offsetWidth, 120)}px`;
		editorCellHeight = td.offsetHeight;
		editor.value = initial === undefined ? String(currentSheet().rows[target.row]?.[target.col] ?? "") : "";
		editor.hidden = false;
		fitEditor();
		editor.focus();
		editor.setSelectionRange(editor.value.length, editor.value.length);
		if (initial) {
			// Typed like the following keys, so Ctrl+Z in the editor can undo it.
			if (!document.execCommand("insertText", false, initial)) {
				editor.value = initial;
				editorDirty = true;
			}
		}
	}

	let editorCellHeight = ROW_HEIGHT;
	/** Grow the cell editor for values with several lines. */
	function fitEditor() {
		editor.style.height = `${editorCellHeight}px`;
		editor.style.height = `${Math.max(editorCellHeight, Math.min(MAX_BAR_HEIGHT * 2, editor.scrollHeight + 4))}px`;
	}

	function commitEdit() {
		if (!editing) {
			return;
		}
		const target = editing;
		const dirty = editorDirty;
		editing = null;
		editorDirty = false;
		editor.hidden = true;
		if (dirty) {
			setCell(target, editor.value);
		}
	}

	function cancelEdit() {
		editing = null;
		editorDirty = false;
		editor.hidden = true;
		grid.focus();
	}

	/**
	 * @param {number} rowStep
	 * @param {number} colStep
	 */
	function moveSelection(rowStep, colStep) {
		const sel = state.selection;
		if (sel) {
			select(sel.row + rowStep, sel.col + colStep);
		}
	}

	/** @param {KeyboardEvent} event key of an input method (IME) composition: it belongs to the IME */
	function isComposing(event) {
		return event.isComposing || event.keyCode === 229;
	}

	editor.addEventListener("input", () => {
		editorDirty = true;
		fitEditor();
	});
	editor.addEventListener("keydown", event => {
		if (isComposing(event)) {
			return;
		}
		if (event.key === "Enter" && (event.altKey || event.shiftKey)) {
			// New line inside the value.
			event.preventDefault();
			document.execCommand("insertText", false, "\n");
		} else if (event.key === "Enter" || event.key === "Tab") {
			event.preventDefault();
			commitEdit();
			grid.focus();
			if (event.key === "Enter") {
				if (isLastRowSelected()) {
					addDraftRow();
				} else {
					moveSelection(1, 0);
				}
			} else {
				moveSelection(0, event.shiftKey ? -1 : 1);
			}
		} else if (event.key === "Escape") {
			event.preventDefault();
			cancelEdit();
		}
	});
	editor.addEventListener("blur", () => commitEdit());

	function isLastRowSelected() {
		const sel = state.selection;
		return !!sel && sel.mode === "cell" && sel.row === state.visibleRows.length - 1;
	}

	// Undo/redo of cell edits. Handled here rather than left to VS Code's forwarding of the key, so it does not
	// depend on which element has the focus.
	window.addEventListener(
		"keydown",
		event => {
			const ctrl = event.ctrlKey || event.metaKey;
			if (!ctrl || event.altKey) {
				return;
			}
			const key = event.key.toLowerCase();
			const target = /** @type {HTMLElement} */ (event.target);
			const typing =
				(target instanceof HTMLInputElement && target.type !== "checkbox" && !target.readOnly) ||
				(target instanceof HTMLTextAreaElement && !target.readOnly);
			if (key === "s") {
				// Save what is being typed before VS Code saves the file.
				if (editing) {
					commitEdit();
					grid.focus();
				}
				if (barTarget) {
					commitBar();
					barTarget = selectedCell();
				}
				return;
			}
			const undo = key === "z" && !event.shiftKey;
			const redo = key === "y" || (key === "z" && event.shiftKey);
			if (!undo && !redo) {
				return;
			}
			// Keep the key away from VS Code, which would block it and undo the last cell edit instead.
			event.stopPropagation();
			if (typing) {
				// Undo the text being typed in the input.
				return;
			}
			event.preventDefault();
			discardDraft();
			vscode.postMessage({ type: undo ? "undo" : "redo" });
		},
		true
	);
	editor.addEventListener("mousedown", event => event.stopPropagation());

	// The top bar works as a formula bar: edit the selected cell there and press Enter.
	function commitBar() {
		if (!barTarget) {
			return;
		}
		const target = barTarget;
		const dirty = barDirty;
		barTarget = null;
		barDirty = false;
		if (dirty) {
			setCell(target, cellValue.value);
		}
	}
	cellValue.addEventListener("focus", () => {
		barTarget = cellValue.readOnly ? null : selectedCell();
		barDirty = false;
	});
	cellValue.addEventListener("blur", () => commitBar());
	cellValue.addEventListener("input", () => {
		barDirty = true;
		fitBar();
	});
	cellValue.addEventListener("keydown", event => {
		if (isComposing(event)) {
			return;
		}
		if (event.key === "Enter" && (event.altKey || event.shiftKey)) {
			if (!cellValue.readOnly) {
				event.preventDefault();
				document.execCommand("insertText", false, "\n");
			}
		} else if (event.key === "Enter") {
			event.preventDefault();
			commitBar();
			grid.focus();
		} else if (event.key === "Escape") {
			event.preventDefault();
			barTarget = null;
			barDirty = false;
			updateSelectionBar();
			grid.focus();
		}
	});

	// The cell reference box: shows the selection, and goes to a cell, row or column typed in it.
	/** @param {string} text reference of the selection */
	function setCellRef(text) {
		cellRefText = text;
		// Not while the user is typing a reference.
		if (document.activeElement !== cellRef) {
			cellRef.value = text;
		}
	}

	/** @param {string} letters column letters, e.g. "AB" */
	function columnIndex(letters) {
		let index = 0;
		for (const char of letters) {
			index = index * 26 + (char.charCodeAt(0) - 64);
		}
		return index - 1;
	}

	/**
	 * Select the cell (`C120`), row (`5:5`) or column (`D:D`) of a reference, as labelled in the sheet.
	 * @param {string} text
	 * @returns {boolean} false when the reference is invalid, or not shown (outside the sheet, hidden by the filter)
	 */
	function goToReference(text) {
		const sheet = currentSheet();
		if (!sheet || !sheet.colCount || !state.visibleRows.length) {
			return false;
		}
		const ref = text.trim().toUpperCase().replace(/\$/g, "");
		/** @param {string} number row number as labelled; returns its position in visibleRows, or -1 */
		const rowPosition = number => {
			const row = Number(number) - 1 - sheet.rowOffset;
			return row >= 0 ? positionOf(row) : -1;
		};
		/** @param {string} letters column letters as labelled; returns the column index, or -1 */
		const colPosition = letters => {
			const col = columnIndex(letters) - sheet.colOffset;
			return col >= 0 && col < sheet.colCount ? col : -1;
		};
		const sel = state.selection;
		let match;
		if ((match = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref))) {
			const col = colPosition(match[1]);
			const row = rowPosition(match[2]);
			if (col < 0 || row < 0) {
				return false;
			}
			select(row, col);
		} else if ((match = /^(\d{1,7}):(\d{1,7})$/.exec(ref)) && match[1] === match[2]) {
			const row = rowPosition(match[1]);
			if (row < 0) {
				return false;
			}
			select(row, sel ? sel.col : 0, "row");
		} else if ((match = /^([A-Z]{1,3}):([A-Z]{1,3})$/.exec(ref)) && match[1] === match[2]) {
			const col = colPosition(match[1]);
			if (col < 0) {
				return false;
			}
			select(sel ? sel.row : 0, col, "col");
		} else {
			return false;
		}
		return true;
	}

	cellRef.addEventListener("focus", () => cellRef.select());
	cellRef.addEventListener("input", () => cellRef.classList.remove("invalid"));
	cellRef.addEventListener("blur", () => {
		cellRef.classList.remove("invalid");
		cellRef.value = cellRefText;
	});
	cellRef.addEventListener("keydown", event => {
		if (isComposing(event)) {
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			const text = cellRef.value;
			// Leave the box first, so the selection it goes to is shown in it.
			grid.focus({ preventScroll: true });
			if (!goToReference(text)) {
				cellRef.focus();
				cellRef.value = text;
				cellRef.select();
				cellRef.classList.add("invalid");
			}
		} else if (event.key === "Escape") {
			event.preventDefault();
			grid.focus({ preventScroll: true });
		}
	});

	grid.addEventListener("dblclick", event => {
		const target = /** @type {HTMLElement} */ (event.target);
		const resizer = target.closest(".col-resizer");
		if (resizer) {
			// Fit the column to its content.
			const col = Number(/** @type {HTMLElement} */ (resizer.parentElement).dataset.col);
			setColumnWidth(col, fittedWidth(col));
			persist();
			return;
		}
		// Not limited to tbody: the cell may have been replaced by a re-render since the click.
		if (target.closest("td[data-col]")) {
			startEdit();
		}
	});

	openText.addEventListener("click", () => vscode.postMessage({ type: "openAsText" }));

	// Input methods (IME) start composing in the focused element: move to the editor before the first character.
	grid.addEventListener("compositionstart", event => {
		if (event.target !== editor && !editing && state.selection?.mode === "cell") {
			startEdit("");
		}
	});

	// Copy from the Edit or context menu, which does not go through the Ctrl+C key handled below.
	document.addEventListener("copy", event => {
		if (document.activeElement !== grid || editing || !state.selection) {
			return;
		}
		event.clipboardData?.setData("text/plain", selectionText());
		event.preventDefault();
	});

	const NAVIGATION_KEYS = new Set([
		"ArrowUp",
		"ArrowDown",
		"ArrowLeft",
		"ArrowRight",
		"PageUp",
		"PageDown",
		"Home",
		"End",
		"Enter",
	]);

	grid.addEventListener("keydown", event => {
		const sheet = currentSheet();
		if (!sheet || event.target === editor || event.isComposing) {
			return;
		}
		const ctrl = event.ctrlKey || event.metaKey;
		if (ctrl && (event.key === "c" || event.key === "C")) {
			if (state.selection) {
				vscode.postMessage({ type: "copy", text: selectionText() });
				event.preventDefault();
			}
			return;
		}
		if (event.key === "Escape") {
			// Escape then Tab leaves the grid, since Tab otherwise moves between cells.
			tabLeaves = true;
			return;
		}
		const sel = state.selection;
		if (!sel) {
			// The first move selects the first cell.
			if (NAVIGATION_KEYS.has(event.key) && !ctrl) {
				event.preventDefault();
				select(0, 0);
			} else if (ctrl && (event.key === "Home" || event.key === "End" || event.key.startsWith("Arrow"))) {
				event.preventDefault();
				select(0, 0);
			}
			return;
		}
		const page = Math.max(1, Math.floor(grid.clientHeight / ROW_HEIGHT) - 2);
		if (sel.mode === "cell" && state.editable) {
			if (event.key === "F2") {
				event.preventDefault();
				startEdit();
				return;
			}
			if (event.key === "Delete" || event.key === "Backspace") {
				event.preventDefault();
				const target = selectedCell();
				if (target) {
					setCell(target, "");
				}
				return;
			}
			if (event.key === "Process" || event.keyCode === 229) {
				// An input method starts composing: its keys must go to the editor, so do not cancel this one.
				startEdit("");
				return;
			}
			// AltGr (reported as Ctrl+Alt on Windows) produces characters on many keyboard layouts.
			const altGr = event.getModifierState("AltGraph") || (event.ctrlKey && event.altKey);
			if (event.key.length === 1 && !event.metaKey && ((!event.ctrlKey && !event.altKey) || altGr)) {
				// Typing replaces the cell value, like in Excel.
				event.preventDefault();
				startEdit(event.key);
				return;
			}
		}
		if (event.key === "Enter" && !event.shiftKey && isLastRowSelected() && state.editable) {
			event.preventDefault();
			addDraftRow();
			return;
		}
		if (event.key.startsWith("Arrow")) {
			const arrow = arrowToRowOrColumn(sel, event.key, ctrl);
			if (arrow) {
				event.preventDefault();
				select(...arrow);
				return;
			}
		}
		/** @type {[number, number] | null} */
		let next = null;
		switch (event.key) {
			case "ArrowUp": next = [ctrl ? 0 : sel.row - 1, sel.col]; break;
			case "ArrowDown": next = [ctrl ? Infinity : sel.row + 1, sel.col]; break;
			case "ArrowLeft": next = [sel.row, ctrl ? 0 : sel.col - 1]; break;
			case "ArrowRight": next = [sel.row, ctrl ? Infinity : sel.col + 1]; break;
			case "Tab": {
				const lastRow = state.visibleRows.length - 1;
				const atEdge = event.shiftKey
					? sel.row === 0 && sel.col === 0
					: sel.row === lastRow && sel.col === sheet.colCount - 1;
				if (tabLeaves || atEdge) {
					// Let the focus move on, so the grid is not a keyboard trap.
					return;
				}
				next = [sel.row, sel.col + (event.shiftKey ? -1 : 1)];
				break;
			}
			case "Enter": next = [sel.row + (event.shiftKey ? -1 : 1), sel.col]; break;
			case "PageUp": next = [sel.row - page, sel.col]; break;
			case "PageDown": next = [sel.row + page, sel.col]; break;
			case "Home": next = [ctrl ? 0 : sel.row, 0]; break;
			case "End": next = [ctrl ? Infinity : sel.row, Infinity]; break;
			default:
				return;
		}
		event.preventDefault();
		// A whole row keeps moving up/down and a whole column left/right; any other move goes back to one cell.
		const rowMove = next[0] !== sel.row && next[1] === sel.col;
		const colMove = next[1] !== sel.col && next[0] === sel.row;
		const mode = (sel.mode === "row" && rowMove) || (sel.mode === "col" && colMove) ? sel.mode : "cell";
		select(next[0], next[1], mode);
	});

	/**
	 * Arrow moves that go between a cell and a whole row or column: past the top edge selects the column, past
	 * the left edge the row, and moving back in from there selects the first cell again.
	 * @param {{mode: "cell" | "row" | "col", row: number, col: number}} sel
	 * @param {string} key
	 * @param {boolean} ctrl
	 * @returns {[number, number, "cell" | "row" | "col"] | null}
	 */
	function arrowToRowOrColumn(sel, key, ctrl) {
		if (sel.mode === "cell") {
			if (key === "ArrowUp" && sel.row === 0) {
				return [sel.row, sel.col, "col"];
			}
			if (key === "ArrowLeft" && sel.col === 0) {
				return [sel.row, sel.col, "row"];
			}
		} else if (sel.mode === "col") {
			if (key === "ArrowUp") {
				return [sel.row, sel.col, "col"];
			}
			if (key === "ArrowDown") {
				return [ctrl ? Infinity : 0, sel.col, "cell"];
			}
		} else if (sel.mode === "row") {
			if (key === "ArrowLeft") {
				return [sel.row, sel.col, "row"];
			}
			if (key === "ArrowRight") {
				return [sel.row, ctrl ? Infinity : 0, "cell"];
			}
		}
		return null;
	}

	/** Selections remembered for the sheets are positions in the rows shown: they do not survive a filter change. */
	function forgetViews() {
		for (const name of Object.keys(views)) {
			delete views[name];
		}
	}

	let filterTimer = 0;
	search.addEventListener("input", () => {
		clearTimeout(filterTimer);
		filterTimer = setTimeout(() => {
			discardDraft();
			state.filter = search.value;
			state.selection = null;
			pinnedRows = new Set();
			forgetViews();
			grid.scrollTop = 0;
			renderTable();
			updateSelectionBar();
			persist();
		}, 150);
	});

	/**
	 * Sort the rows of the current sheet by a column: ascending, then descending, then back to the file order.
	 * Only the view changes. Edited rows keep their place until the next sort, like in a spreadsheet.
	 * @param {number} col
	 */
	function toggleSort(col) {
		const sheet = currentSheet();
		if (!sheet) {
			return;
		}
		commitEdit();
		commitBar();
		discardDraft();
		const current = currentSort();
		if (!current || current.col !== col) {
			sorts[sheet.name] = { col, dir: "asc" };
		} else if (current.dir === "asc") {
			sorts[sheet.name] = { col, dir: "desc" };
		} else {
			delete sorts[sheet.name];
		}
		// The selection follows its row to its new position.
		const sel = state.selection;
		const selectedRow = sel ? state.visibleRows[sel.row] : undefined;
		const { scrollTop, scrollLeft } = grid;
		renderTable();
		grid.scrollTop = scrollTop;
		grid.scrollLeft = scrollLeft;
		if (sel && selectedRow !== undefined) {
			const position = state.visibleRows.indexOf(selectedRow);
			state.selection = position >= 0 ? { ...sel, row: position } : null;
		}
		const moved = state.selection;
		if (moved && moved.mode !== "col") {
			scrollIntoView(moved.row, null);
		}
		renderBody(true);
		updateSelectionBar();
		persist();
	}

	headerToggle.addEventListener("change", () => {
		discardDraft();
		state.header = headerToggle.checked;
		state.selection = null;
		pinnedRows = new Set();
		forgetViews();
		renderTable();
		updateSelectionBar();
		persist();
		grid.focus({ preventScroll: true });
	});

	/**
	 * Select the cell changed by an undo/redo, switching sheet if needed.
	 * @param {number} sheetIndex
	 * @param {number} row index in sheet.rows
	 * @param {number} col
	 */
	function revealCell(sheetIndex, row, col) {
		if (editing || document.activeElement === cellValue) {
			return;
		}
		selectSheet(sheetIndex);
		const position = positionOf(row);
		if (position >= 0) {
			select(position, col);
		}
	}

	window.addEventListener("message", event => {
		const message = event.data;
		if (message.type === "cell") {
			if (message.echo) {
				// The host echoing an edit made here: it is already applied, and applying it again could overwrite
				// what has been typed since.
				return;
			}
			// Undo/redo, or an edit made in another view of the same file.
			applyCell({ sheet: message.sheet, row: message.row, col: message.col }, message.value);
			if (message.reveal) {
				revealCell(message.sheet, message.row, message.col);
			}
			return;
		}
		if (message.type === "saved") {
			// Rows that exist on disk now are no longer removed when they become empty.
			if (Array.isArray(message.rowCounts)) {
				loadedRowCounts = message.rowCounts.slice();
			}
			return;
		}
		editing = null;
		editorDirty = false;
		draft = null;
		barTarget = null;
		barDirty = false;
		editor.hidden = true;
		if (message.type === "error") {
			state.sheets = [];
			state.selection = null;
			state.visibleRows = [];
			loadedRowCounts = [];
			tbody = undefined;
			lettersRow = undefined;
			windowKey = "";
			table.textContent = "";
			tabs.textContent = "";
			status.textContent = "";
			updateSelectionBar();
			const error = document.createElement("div");
			error.className = "error";
			error.textContent = message.message;
			table.replaceChildren();
			grid.replaceChildren(error, table, editor);
			return;
		}
		if (message.type !== "load") {
			return;
		}
		grid.querySelector(".error")?.remove();
		const previousName = currentSheet()?.name;
		saveView();
		state.sheets = message.sheets;
		loadedRowCounts = state.sheets.map(sheet => sheet.rows.length);
		pinnedRows = new Set();
		state.editable = !!message.editable;
		openText.hidden = !message.isCsv;
		// Keep the same sheet across reloads when it still exists.
		const byName = state.sheets.findIndex(s => s.name === previousName);
		if (byName >= 0) {
			state.sheetIndex = byName;
		} else if (state.sheetIndex >= state.sheets.length) {
			state.sheetIndex = 0;
		}
		renderTabs();
		renderTable();
		// Selection and scroll position are kept where they are still valid in the new data.
		restoreView();
		renderBody(true);
		updateSelectionBar();
		if (!state.sheets.length) {
			status.textContent = "Empty file";
		}
	});

	vscode.postMessage({ type: "ready" });
})();
