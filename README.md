# Sheet Viewer

View and edit Excel and CSV files as a spreadsheet grid inside VS Code.

## Features

- Opens `.xlsx`, `.xlsm`, `.xlsb`, `.xls` and `.ods` files directly in a grid view
- Edit cells of `.csv`, `.tsv`, `.xlsx` and `.xlsm` files, with undo/redo and `Ctrl+S`
- Switch a CSV between the text editor and the grid in the same tab
- Opens `.csv` and `.tsv` files as a grid on demand (they still open as text by default)
- Sheet tabs with full sheet names for workbooks with several sheets
- Excel-style column letters and row numbers, sticky while scrolling
- Smooth scrolling on large files (only the visible rows are rendered)
- Row filter: keep only the rows that contain some text
- "First row as header" toggle that pins the first row
- Cell selection with keyboard navigation, the cell value is shown in the top bar
- Click a row number or column letter to select the whole row or column
- `Ctrl+C` / `Cmd+C` copies the selection (a row as tab-separated values, a column one value per line)
- Reloads automatically when the file changes on disk
- Follows the current VS Code color theme

## Usage

- **Excel files:** open them from the Explorer, they open in Sheet Viewer.
- **CSV / TSV files:** click the table icon in the editor title bar, right-click the
  file in the Explorer and choose **Open as Spreadsheet**, or use **Reopen Editor With… →
  Sheet Viewer (CSV)**. The file switches to the grid in the same tab. Use the **Open as Text**
  button in the grid toolbar (or the icon in the title bar) to switch back to the text editor in the same tab.
  If the file has unsaved changes, you are asked to save them before switching.

### Editing

- Start typing on a selected cell to replace its value, or press `F2` / double-click to edit it.
- `Enter` / `Tab` saves the cell and moves down / right, `Escape` cancels.
- The top bar works as a formula bar: click it, change the value, press `Enter`.
- `Delete` / `Backspace` clears the selected cell.
- `Ctrl+Z` / `Ctrl+Y` undo and redo, `Ctrl+S` saves.

To always open CSV files in the grid, add to your settings:

```json
"workbench.editorAssociations": {
    "*.csv": "sheetViewer.csv"
}
```

### Keyboard

| Key | Action |
| --- | --- |
| Arrows | Move the selection |
| `Ctrl` + Arrows | Jump to the first/last row or column |
| `Tab` / `Shift+Tab` | Next / previous column |
| `Enter` / `Shift+Enter` | Next / previous row |
| `PageUp` / `PageDown` | Move one page |
| `Ctrl+C` | Copy the selected cell, row or column |
| Typing, `F2`, double-click | Edit the selected cell |
| `Delete` / `Backspace` | Clear the selected cell |

## Notes

- `.xls`, `.xlsb` and `.ods` files are read-only.
- Excel files are saved by changing only the edited cells inside the file, so formatting, other sheets,
  charts, pivot tables and macros are kept. Excel recalculates formulas when the file is next opened.
- A value that looks like a number is saved as a number in Excel files; anything else is saved as text.
  Formulas cannot be entered (a value starting with `=` is saved as text).
- Only cells inside the sheet's current range can be edited; rows and columns cannot be added or removed.
- CSV files keep their delimiter, line endings, BOM and quoting when saved.
- CSV values are shown exactly as written in the file (no number or date conversion).
  Excel values are shown with their cell formatting.
- CSV files are read as UTF-8.

## Licensing

Spreadsheet parsing uses [SheetJS Community Edition](https://sheetjs.com) (Apache-2.0).
