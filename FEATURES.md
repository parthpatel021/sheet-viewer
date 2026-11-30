# Sheet Viewer features

## Opening files

- Opens `.xlsx`, `.xlsm`, `.xlsb`, `.xls` and `.ods` files directly in a grid view.
- Opens `.csv` and `.tsv` files as a grid on demand; they still open as text by default.
- Switch a CSV between the text editor and the grid in the same tab:
  - the table icon in the editor title bar, or **Open as Spreadsheet** in the Explorer context menu;
  - the **Open as Text** button in the grid toolbar, or the icon in the title bar, to go back.
  - If the file has unsaved changes, you are asked to save them before switching.
- Reloads automatically when the file changes on disk.

To always open CSV files in the grid, add to your settings:

```json
"workbench.editorAssociations": {
    "*.csv": "sheetViewer.csv"
}
```

## Viewing

- Sheet tabs with full sheet names for workbooks with several sheets.
- Excel-style column letters and row numbers, sticky while scrolling.
- Smooth scrolling on large files (only the visible rows are rendered).
- Row filter: keep only the rows that contain some text.
- "First row as header" toggle that pins the first row.
- Follows the current VS Code color theme.

## Selecting and copying

- Cell selection with keyboard navigation; the cell value is shown in the top bar.
- Click a row number or column letter to select the whole row or column.
- `Ctrl+C` / `Cmd+C` copies the selection: a cell, a row as tab-separated values, or a column with one
  value per line.

## Editing

Editing works for `.csv`, `.tsv`, `.xlsx` and `.xlsm` files.

- Start typing on a selected cell to replace its value, or press `F2` / double-click to edit it.
- `Enter` / `Tab` saves the cell and moves down / right, `Escape` cancels.
- `Enter` on the last row adds an empty row below it. The row is kept once one of its cells gets a value;
  selecting another row while it is still empty removes it.
- The top bar works as a formula bar: click it, change the value, press `Enter`.
- `Delete` / `Backspace` clears the selected cell.
- `Ctrl+Z` / `Ctrl+Y` (or `Ctrl+Shift+Z`) undo and redo, and select the cell that changed. While a cell is
  being edited, they undo the typing instead. `Ctrl+S` saves.
- Undoing the first value of a new row removes the row again.

## Keyboard

| Key | Action |
| --- | --- |
| Arrows | Move the selection; past the top edge selects the column, past the left edge the row |
| `Ctrl` + Arrows | Jump to the first/last row or column |
| `Tab` / `Shift+Tab` | Next / previous column |
| `Enter` / `Shift+Enter` | Next / previous row; on the last row, add an empty row |
| `PageUp` / `PageDown` | Move one page |
| `Ctrl+C` | Copy the selected cell, row or column |
| Typing, `F2`, double-click | Edit the selected cell |
| `Delete` / `Backspace` | Clear the selected cell |

## Notes and limits

- `.xls`, `.xlsb` and `.ods` files are read-only.
- Excel files are saved by changing only the edited cells inside the file, so formatting, other sheets,
  charts, pivot tables and macros are kept. Excel recalculates formulas when the file is next opened.
- A value that looks like a number is saved as a number in Excel files; anything else is saved as text.
  Formulas cannot be entered (a value starting with `=` is saved as text).
- Only cells inside the sheet's current range can be edited, plus new rows added at the end. Columns cannot
  be added, and rows cannot be removed.
- CSV files keep their delimiter, line endings, BOM and quoting when saved.
- CSV values are shown exactly as written in the file (no number or date conversion).
  Excel values are shown with their cell formatting.
- CSV files are read as UTF-8.
