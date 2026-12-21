# Sheet Viewer features

## Opening files

- Opens `.xlsx`, `.xlsm`, `.xlsb`, `.xls` and `.ods` files directly in a grid view.
- Opens `.csv` and `.tsv` files as a grid on demand; they still open as text by default.
- Switch a CSV between the text editor and the grid in the same tab:
  - the table icon in the editor title bar, or **Open as Spreadsheet** in the Explorer context menu;
  - the **Open as Text** button in the grid toolbar, or the icon in the title bar, to go back.
  - If the file has unsaved changes, you are asked to save or discard them before switching.
- Reloads automatically when the file changes on disk. If it has unsaved edits, you choose to reload it or keep
  your edits, and saving over a file changed on disk asks first.
- Files from read-only sources (such as Git history) open read-only.

To always open CSV files in the grid, add to your settings:

```json
"workbench.editorAssociations": {
    "*.csv": "sheetViewer.csv"
}
```

## Viewing

- Sheet tabs with full sheet names for workbooks with several sheets.
- Excel-style column letters and row numbers, sticky while scrolling.
- Smooth scrolling on large and wide files (only the visible rows and columns are rendered).
- Row filter: keep only the rows that contain some text.
- "First row as header" toggle that pins the first row.
- Drag the right edge of a column letter to resize the column; double-click it to fit the content. Widths are
  kept per sheet.
- Sort the rows by a column: click the arrow at the right of its column letter to sort ascending, again for
  descending, and a third time to go back to the file order. Sorting only changes the view, never the file.
  - Numbers sort by value (`$1,200`, `50%` and `-3` included) before text; text sorts A to Z, ignoring case,
    with `item2` before `item10`; empty cells always go last; rows with equal values keep their file order.
  - Row numbers keep showing each row's place in the file, and the status bar shows the sorted column.
  - Works with the row filter and the header row. An edited row keeps its place until the next sort.
  - Each sheet keeps its own sort, also after reloading.
- Follows the current VS Code color theme, including high-contrast themes.
- Each sheet keeps its selection and scroll position when switching sheets or reloading.

## Selecting and copying

- Cell selection with keyboard navigation; the cell value is shown in the top bar.
- Click a row number or column letter to select the whole row or column.
- Type a cell reference such as `C120` in the box at the top left and press `Enter` to go to that cell; `5:5`
  selects a row and `D:D` a column. A reference outside the sheet or hidden by the row filter is marked
  invalid and the selection does not change.
- `Ctrl+C` / `Cmd+C`, or Copy from the Edit or context menu, copies the selection: a cell, a row as
  tab-separated values, or a column with one value per line. Values holding tabs, line breaks or quotes are
  quoted.

## Editing

Editing works for `.csv`, `.tsv`, `.xlsx` and `.xlsm` files.

- Start typing on a selected cell to replace its value, or press `F2` / double-click to edit it.
- `Enter` / `Tab` saves the cell and moves down / right, `Escape` cancels. `Shift+Enter` or `Alt+Enter`
  adds a line break inside the cell.
- `Enter` on the last row adds an empty row below it. The row is kept once one of its cells gets a value;
  selecting another row while it is still empty removes it.
- The top bar works as a formula bar: click it, change the value, press `Enter`. It shows line breaks.
- `Delete` / `Backspace` clears the selected cell.
- `Ctrl+Z` / `Ctrl+Y` (or `Ctrl+Shift+Z`) undo and redo, and select the cell that changed. While a cell is
  being edited, they undo the typing instead. `Ctrl+S` saves.
- Undoing the first value of a new row removes the row again.
- While the row filter is on, an edited row stays visible until the filter changes.

## Save As

- Save As converts to the format of the new file name: `.csv`, `.tsv`, `.xlsx` or `.xlsm`.
- `.xls`, `.xlsb` and `.ods` files can be saved as a copy in any of those formats.
- Saving a workbook as `.csv` or `.tsv` saves its first sheet.

## Keyboard

| Key | Action |
| --- | --- |
| Arrows | Move the selection; past the top edge selects the column, past the left edge the row |
| `Ctrl` + Arrows | Jump to the first/last row or column |
| `Tab` / `Shift+Tab` | Next / previous column; at the grid edge, after `Escape` or with no selection, leave the grid |
| `Enter` / `Shift+Enter` | Next / previous row; on the last row, add an empty row |
| `Shift+Enter` / `Alt+Enter` while editing | Add a line break in the cell |
| `PageUp` / `PageDown` | Move one page |
| `Ctrl+C` | Copy the selected cell, row or column |
| Typing, `F2`, double-click | Edit the selected cell |
| `Delete` / `Backspace` | Clear the selected cell |

## Notes and limits

- `.xls`, `.xlsb` and `.ods` files are read-only (Save As can convert them).
- Excel files are saved by changing only the edited cells inside the file, so formatting, other sheets,
  charts, pivot tables and macros are kept, and untouched parts of the file are copied byte for byte. Excel
  recalculates formulas when the file is next opened.
- A plain number is saved as a number in Excel files. Dates, percents, currency, booleans and `1,234` stay
  numbers when the cell already has that format. Values like `00123`, `+5` or long ID numbers are saved as
  text so no digits are lost. Formulas cannot be entered (a value starting with `=` is saved as text).
- New cells take the style of their row or column.
- Only cells inside the sheet's current range can be edited, plus new rows added at the end. Columns cannot
  be added, and rows cannot be removed.
- CSV files keep their delimiter, encoding and BOM when saved, and lines that were not edited are written
  back exactly as they were.
- CSV values are shown exactly as written in the file (no number or date conversion).
  Excel values are shown with their cell formatting.
- CSV files are read as UTF-8, UTF-16 or Windows-1252 (Latin-1), and saved in the same encoding. Saving
  fails with a message if a value cannot be written in that encoding.
- To read CSV files in another encoding (Windows-1250 to 1258, ISO 8859-2, ISO 8859-15), set
  `sheetViewer.csvEncoding`. A byte order mark in the file takes precedence. Open CSV files without unsaved
  edits are read again when the setting changes.
