// @ts-check
(function () {
	const vscode = acquireVsCodeApi();

	const ROW_HEIGHT = 22;
	const OVERSCAN = 10;
	const WIDTH_SAMPLE_ROWS = 500;
	const CHAR_WIDTH = 7.5;
	const MIN_COL_WIDTH = 48;
	const MAX_COL_WIDTH = 320;

	const grid = /** @type {HTMLDivElement} */ (document.getElementById("grid"));
	const table = /** @type {HTMLTableElement} */ (document.getElementById("table"));
	const tabs = /** @type {HTMLDivElement} */ (document.getElementById("tabs"));
	const status = /** @type {HTMLSpanElement} */ (document.getElementById("status"));
	const cellRef = /** @type {HTMLSpanElement} */ (document.getElementById("cell-ref"));
	const cellValue = /** @type {HTMLInputElement} */ (document.getElementById("cell-value"));
	const search = /** @type {HTMLInputElement} */ (document.getElementById("search"));
	const headerToggle = /** @type {HTMLInputElement} */ (document.getElementById("header-toggle"));
	const openText = /** @type {HTMLButtonElement} */ (document.getElementById("open-text"));

	// In-cell editor, positioned over the cell being edited. It lives inside the grid so it scrolls with it.
	const editor = document.createElement("input");
	editor.className = "cell-editor";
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
		restoreScroll: saved.scrollTop || 0,
		editable: false,
	};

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

	/** @type {HTMLTableSectionElement} */
	let tbody;

	function persist() {
		vscode.setState({
			sheetIndex: state.sheetIndex,
			filter: state.filter,
			header: state.header,
			scrollTop: grid.scrollTop,
		});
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

	function computeVisibleRows() {
		const sheet = currentSheet();
		const start = state.header ? 1 : 0;
		const needle = state.filter.trim().toLowerCase();
		const result = [];
		for (let i = start; i < sheet.rows.length; i++) {
			if (!needle || sheet.rows[i].some(v => String(v).toLowerCase().includes(needle))) {
				result.push(i);
			}
		}
		state.visibleRows = result;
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
		return widths.map(len => Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, len * CHAR_WIDTH + 16)));
	}

	/** Rebuild the whole table: used on load, sheet switch, header toggle and filter change. */
	function renderTable() {
		table.textContent = "";
		const sheet = currentSheet();
		if (!sheet || sheet.colCount === 0) {
			updateStatus();
			return;
		}
		computeVisibleRows();

		const colgroup = document.createElement("colgroup");
		const rowNumCol = document.createElement("col");
		rowNumCol.style.width = `${Math.max(40, String(sheet.rows.length + sheet.rowOffset).length * 8 + 16)}px`;
		colgroup.appendChild(rowNumCol);
		let totalWidth = 0;
		for (const width of columnWidths()) {
			const col = document.createElement("col");
			col.style.width = `${width}px`;
			totalWidth += width;
			colgroup.appendChild(col);
		}
		table.style.width = `${totalWidth + parseFloat(rowNumCol.style.width)}px`;
		table.appendChild(colgroup);

		const thead = document.createElement("thead");
		const letters = document.createElement("tr");
		letters.className = "letters";
		letters.appendChild(cornerCell());
		for (let c = 0; c < sheet.colCount; c++) {
			const th = document.createElement("th");
			th.textContent = columnName(c + sheet.colOffset);
			th.dataset.col = String(c);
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
		const activeCol = sel && sel.mode !== "row" ? sel.col : -1;
		const fullRow = !!sel && sel.mode === "row";
		table.querySelectorAll("thead tr.letters th[data-col]").forEach(th => {
			const col = Number(/** @type {HTMLElement} */ (th).dataset.col);
			th.classList.toggle("head-active", fullRow || col === activeCol);
		});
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

	/** Render only the rows inside the viewport, padded by spacers to keep the scrollbar size right. */
	function renderBody() {
		const sheet = currentSheet();
		if (!sheet || !tbody) {
			return;
		}
		const total = state.visibleRows.length;
		const first = Math.max(0, Math.floor(grid.scrollTop / ROW_HEIGHT) - OVERSCAN);
		const count = Math.ceil(grid.clientHeight / ROW_HEIGHT) + OVERSCAN * 2;
		const last = Math.min(total, first + count);

		const fragment = document.createDocumentFragment();
		if (first > 0) {
			fragment.appendChild(spacer(first * ROW_HEIGHT));
		}
		for (let i = first; i < last; i++) {
			const rowIndex = state.visibleRows[i];
			const row = sheet.rows[rowIndex];
			const tr = document.createElement("tr");
			tr.dataset.row = String(i);
			const sel = state.selection;
			const num = document.createElement("th");
			num.className = "row-num";
			num.textContent = String(rowIndex + sheet.rowOffset + 1);
			if (sel && (sel.mode === "col" || sel.row === i)) {
				num.classList.add("head-active");
			}
			tr.appendChild(num);
			for (let c = 0; c < sheet.colCount; c++) {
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
			fragment.appendChild(tr);
		}
		if (last < total) {
			fragment.appendChild(spacer((total - last) * ROW_HEIGHT));
		}
		tbody.replaceChildren(fragment);
	}

	/** @param {string} value */
	function isNumeric(value) {
		return /^[-+]?[\d,]*\.?\d+(?:[eE][-+]?\d+)?%?$/.test(value.trim());
	}

	function renderTabs() {
		tabs.textContent = "";
		state.sheets.forEach((sheet, index) => {
			const tab = document.createElement("button");
			tab.className = "tab" + (index === state.sheetIndex ? " active" : "");
			tab.textContent = sheet.name;
			tab.title = sheet.name;
			tab.addEventListener("click", () => selectSheet(index));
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
		state.sheetIndex = index;
		state.selection = null;
		grid.scrollTop = 0;
		grid.scrollLeft = 0;
		renderTabs();
		renderTable();
		updateSelectionBar();
		persist();
	}

	function updateStatus() {
		const sheet = currentSheet();
		if (!sheet) {
			status.textContent = "";
			return;
		}
		const dataRows = Math.max(0, sheet.rows.length - (state.header ? 1 : 0));
		const shown = state.filter.trim() ? `${state.visibleRows.length.toLocaleString()} of ` : "";
		status.textContent = `${shown}${dataRows.toLocaleString()} rows × ${sheet.colCount.toLocaleString()} columns`;
	}

	/** Text of the selection: one value, a tab-separated row, or one value per line for a column. */
	function selectionText() {
		const sheet = currentSheet();
		const sel = state.selection;
		if (!sheet || !sel) {
			return "";
		}
		if (sel.mode === "row") {
			const row = sheet.rows[state.visibleRows[sel.row]];
			return Array.from({ length: sheet.colCount }, (_, c) => row[c] ?? "").join("\t");
		}
		if (sel.mode === "col") {
			return state.visibleRows.map(r => sheet.rows[r][sel.col] ?? "").join("\n");
		}
		return sheet.rows[state.visibleRows[sel.row]][sel.col] ?? "";
	}

	function updateSelectionBar() {
		const sheet = currentSheet();
		const sel = state.selection;
		updateHeadHighlight();
		if (!sheet || !sel) {
			cellRef.textContent = "";
			cellValue.value = "";
			cellValue.readOnly = true;
			return;
		}
		cellValue.readOnly = !state.editable || sel.mode !== "cell";
		const rowNumber = state.visibleRows[sel.row] + sheet.rowOffset + 1;
		const colName = columnName(sel.col + sheet.colOffset);
		if (sel.mode === "row") {
			cellRef.textContent = `${rowNumber}:${rowNumber}`;
			cellValue.value = selectionText().replace(/\t/g, " | ");
		} else if (sel.mode === "col") {
			cellRef.textContent = `${colName}:${colName}`;
			cellValue.value = selectionText().replace(/\n/g, " | ");
		} else {
			cellRef.textContent = colName + rowNumber;
			cellValue.value = selectionText();
		}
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
		if (!sheet || !state.visibleRows.length) {
			return;
		}
		row = Math.max(0, Math.min(state.visibleRows.length - 1, row));
		if (draft && (mode === "col" || state.visibleRows[row] !== draft.row)) {
			discardDraft();
			row = Math.min(state.visibleRows.length - 1, row);
		}
		col = Math.max(0, Math.min(sheet.colCount - 1, col));
		state.selection = { mode, row, col };
		scrollIntoView(mode === "col" ? null : row, mode === "row" ? null : col);
		renderBody();
		updateSelectionBar();
	}

	/**
	 * @param {number | null} row null to leave the vertical scroll alone
	 * @param {number | null} col null to leave the horizontal scroll alone
	 */
	function scrollIntoView(row, col) {
		if (row !== null) {
			const headHeight = table.tHead ? table.tHead.offsetHeight : 0;
			const top = row * ROW_HEIGHT;
			const viewHeight = grid.clientHeight - headHeight;
			if (top < grid.scrollTop) {
				grid.scrollTop = top;
			} else if (top + ROW_HEIGHT > grid.scrollTop + viewHeight) {
				grid.scrollTop = top + ROW_HEIGHT - viewHeight;
			}
		}
		if (col === null) {
			return;
		}
		const cols = table.querySelectorAll("col");
		let left = 0;
		for (let c = 1; c <= col; c++) {
			left += parseFloat(cols[c].style.width);
		}
		const rowNumWidth = parseFloat(cols[0].style.width);
		const width = parseFloat(cols[col + 1].style.width);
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

	window.addEventListener("resize", () => renderBody());

	grid.addEventListener("mousedown", event => {
		const target = /** @type {HTMLElement} */ (event.target);
		const sel = state.selection;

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
			const sel = state.selection;
			if (sel && sel.row >= state.visibleRows.length) {
				state.selection = state.visibleRows.length ? { ...sel, row: state.visibleRows.length - 1 } : null;
			}
			renderBody();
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
		// Undoing the first value of a new row removes the row again.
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
		if (sheet.rows.length !== rowCount) {
			// Rows added (redo) or removed (undo) at the end of the sheet.
			state.visibleRows = state.visibleRows.filter(r => r < sheet.rows.length);
			const start = Math.max(rowCount, state.header ? 1 : 0);
			for (let r = start; r < sheet.rows.length; r++) {
				state.visibleRows.push(r);
			}
			const sel = state.selection;
			if (sel && sel.row >= state.visibleRows.length) {
				state.selection = state.visibleRows.length ? { ...sel, row: state.visibleRows.length - 1 } : null;
			}
			updateStatus();
		}
		if (state.header && target.row === 0) {
			renderTable();
		} else {
			renderBody();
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
			tbody.querySelector(`tr[data-row="${sel.row}"] td[data-col="${sel.col}"]`)
		);
		if (!td) {
			return;
		}
		editing = target;
		if (!editor.isConnected) {
			grid.appendChild(editor);
		}
		editor.style.top = `${table.offsetTop + td.offsetTop}px`;
		editor.style.left = `${table.offsetLeft + td.offsetLeft}px`;
		editor.style.width = `${Math.max(td.offsetWidth, 120)}px`;
		editor.style.height = `${td.offsetHeight}px`;
		editor.value = initial === undefined ? currentSheet().rows[target.row]?.[target.col] ?? "" : "";
		editor.hidden = false;
		editor.focus();
		editor.setSelectionRange(editor.value.length, editor.value.length);
		if (initial !== undefined) {
			// Typed like the following keys, so Ctrl+Z in the editor can undo it.
			document.execCommand("insertText", false, initial);
		}
	}

	function commitEdit() {
		if (!editing) {
			return;
		}
		const target = editing;
		editing = null;
		editor.hidden = true;
		setCell(target, editor.value);
	}

	function cancelEdit() {
		editing = null;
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

	editor.addEventListener("keydown", event => {
		if (event.key === "Enter" || event.key === "Tab") {
			event.preventDefault();
			commitEdit();
			grid.focus();
			if (event.key === "Enter") {
				if (!event.shiftKey && isLastRowSelected()) {
					addDraftRow();
				} else {
					moveSelection(event.shiftKey ? -1 : 1, 0);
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
			const typing = target instanceof HTMLInputElement && target.type !== "checkbox" && !target.readOnly;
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
		barTarget = null;
		setCell(target, cellValue.value);
	}
	cellValue.addEventListener("focus", () => {
		barTarget = cellValue.readOnly ? null : selectedCell();
	});
	cellValue.addEventListener("blur", () => commitBar());
	cellValue.addEventListener("keydown", event => {
		if (event.key === "Enter") {
			event.preventDefault();
			commitBar();
			grid.focus();
		} else if (event.key === "Escape") {
			event.preventDefault();
			barTarget = null;
			updateSelectionBar();
			grid.focus();
		}
	});

	grid.addEventListener("dblclick", event => {
		if (/** @type {HTMLElement} */ (event.target).closest("tbody td[data-col]")) {
			startEdit();
		}
	});

	openText.addEventListener("click", () => vscode.postMessage({ type: "openAsText" }));

	grid.addEventListener("keydown", event => {
		const sheet = currentSheet();
		if (!sheet || event.target === editor) {
			return;
		}
		const sel = state.selection || { mode: "cell", row: 0, col: 0 };
		const page = Math.max(1, Math.floor(grid.clientHeight / ROW_HEIGHT) - 2);
		const ctrl = event.ctrlKey || event.metaKey;
		if (ctrl && (event.key === "c" || event.key === "C")) {
			if (state.selection) {
				vscode.postMessage({ type: "copy", text: selectionText() });
				event.preventDefault();
			}
			return;
		}
		if (state.selection && state.selection.mode === "cell" && state.editable) {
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
			if (event.key.length === 1 && !ctrl && !event.altKey) {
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
		if (state.selection && event.key.startsWith("Arrow")) {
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
			case "Tab": next = [sel.row, sel.col + (event.shiftKey ? -1 : 1)]; break;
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

	let filterTimer = 0;
	search.addEventListener("input", () => {
		clearTimeout(filterTimer);
		filterTimer = setTimeout(() => {
			discardDraft();
			state.filter = search.value;
			state.selection = null;
			grid.scrollTop = 0;
			renderTable();
			updateSelectionBar();
			persist();
		}, 150);
	});

	headerToggle.addEventListener("change", () => {
		discardDraft();
		state.header = headerToggle.checked;
		state.selection = null;
		renderTable();
		updateSelectionBar();
		persist();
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
		const position = state.visibleRows.indexOf(row);
		if (position >= 0) {
			select(position, col);
		}
	}

	window.addEventListener("message", event => {
		const message = event.data;
		if (message.type === "cell") {
			// Undo/redo, or an edit made in another view of the same file.
			applyCell({ sheet: message.sheet, row: message.row, col: message.col }, message.value);
			if (message.reveal) {
				revealCell(message.sheet, message.row, message.col);
			}
			return;
		}
		editing = null;
		draft = null;
		barTarget = null;
		editor.hidden = true;
		if (message.type === "error") {
			state.sheets = [];
			table.textContent = "";
			tabs.textContent = "";
			status.textContent = "";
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
		state.sheets = message.sheets;
		loadedRowCounts = state.sheets.map(sheet => sheet.rows.length);
		state.editable = !!message.editable;
		openText.hidden = !message.isCsv;
		// Keep the same sheet across reloads when it still exists.
		const byName = state.sheets.findIndex(s => s.name === previousName);
		if (byName >= 0) {
			state.sheetIndex = byName;
		} else if (state.sheetIndex >= state.sheets.length) {
			state.sheetIndex = 0;
		}
		if (state.selection) {
			// Clamp selection to the new data size.
			state.selection = null;
		}
		const scrollTop = state.restoreScroll || grid.scrollTop;
		state.restoreScroll = 0;
		renderTabs();
		renderTable();
		grid.scrollTop = scrollTop;
		renderBody();
		updateSelectionBar();
		if (!state.sheets.length) {
			status.textContent = "Empty file";
		}
	});

	vscode.postMessage({ type: "ready" });
})();
