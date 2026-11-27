# Change Log

## 0.1.0

- Edit cells in `.csv`, `.tsv`, `.xlsx` and `.xlsm` files (in the cell or in the top bar), with undo/redo and save.
- Excel files are saved by patching only the edited cells, keeping formatting, charts and macros.
- "Open as Spreadsheet" / "Open as Text" switch a CSV between the text editor and the grid in the same tab.
- "Open as Text" button in the grid toolbar for CSV/TSV files.

## 0.0.2

- Sheet tabs show the full sheet name (the tab bar scrolls when there are many sheets).
- Click a row number or column letter to select the whole row or column; `Ctrl+C` copies it.
- Fix: the packaged extension failed to start because a SheetJS file was left out.

## 0.0.1

- Initial release: grid viewer for xlsx, xlsm, xlsb, xls, ods, csv and tsv files.
