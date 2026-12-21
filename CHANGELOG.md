# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.0] - 2026-12-21

### Added

- Sort the rows by a column, ascending or descending, from the arrow in its column letter. Only the view is sorted;
  the file is unchanged.

## [0.4.0] - 2026-12-13

### Added

- Resize a column by dragging the right edge of its letter; double-click the edge to fit the content.
- `sheetViewer.csvEncoding` setting to choose the encoding of CSV files (Windows-1250 to 1258, ISO 8859-2,
  ISO 8859-15, UTF-8, UTF-16); the file is saved in the same encoding.
- Go to a cell by typing its reference (e.g. `C120`, or `5:5` / `D:D` for a row or column) in the cell
  reference box and pressing `Enter`.

## [0.3.0] - 2026-12-05

### Added

- Save As converts between `.csv`, `.tsv`, `.xlsx` and `.xlsm`, and saves copies of `.xls`, `.ods` and `.xlsb` files.
- CSV files in Windows-1252 (Latin-1) and UTF-16 are read and saved in their own encoding.
- When a file changes on disk while it has unsaved edits, you choose to reload it or keep your edits, and saving
  over a changed file asks first. Unsaved edits backed up before the file changed are restored only if you agree.
- "Open as Text" with unsaved edits offers "Don't Save".
- Cell values can hold several lines: `Shift+Enter` or `Alt+Enter` adds a line break while editing.
- Copy from the Edit menu and the context menu; copied cells holding tabs, line breaks or quotes are quoted.
- The selection and scroll position of each sheet are kept when switching sheets and when the file reloads.
- Focus outlines and solid header colours in high-contrast themes.

### Changed

- Values like `00123`, `+5` or long ID numbers are saved to Excel files as text, so no digits are lost.
- Editing a date, percent, currency, boolean or `1,234` value keeps it a number in Excel files, with its format.
- New cells in Excel files take the style of their row or column.
- Unedited lines of a CSV file are saved exactly as they were (line endings, quoting).
- The zip structure of Excel files is kept: untouched parts are copied byte for byte.
- `Tab` leaves the grid at its edges, after `Escape`, or when no cell is selected.
- An edited row stays visible while the row filter is on, until the filter changes.
- Wide and very long sheets scroll smoothly: columns are rendered on demand, and the last row of sheets with over
  1.5 million rows can be reached.
- Saving many edits to large Excel sheets is much faster.

### Fixed

- Edits typed while a save was running were lost.
- `Ctrl+Z` / `Ctrl+Y` did not update the grid.
- The BOM of UTF-8 CSV files was dropped on save, and non-UTF-8 CSV files were corrupted.
- Changes made on disk while the file had unsaved edits were overwritten on the next save.
- Undo after the file reloaded from disk wrote back old values.
- Double-click did not start editing a cell.
- Line breaks in cell values were removed when the cell was edited or the top bar was focused.
- Empty or non-zip `.xlsx` files opened as editable and could never be saved.
- Files from read-only sources (such as Git history) could be edited.
- Rows added and then saved were removed again when cleared.
- Saving a sheet whose name contains `'` failed.
- Very large numbers wrote invalid Excel files, as did some characters not allowed in XML.
- Editing the source cell of a shared formula could break the workbook.
- Excel files with a stale used range hid some cells.
- Cells without a position in the Excel file were duplicated when edited.
- Clearing the last row of a CSV file without a final line break removed the row.
- The CSV delimiter was guessed wrong when the first line had a stray quote.
- The first arrow key with no cell selected skipped `A1`.
- Typing characters that need `AltGr`, or IME input, did not start editing; `Enter` in an IME committed early.
- An empty sheet broke keyboard navigation.
- The toolbar was cut off in narrow editors.
- Cells like `0042` or `1,2,3` were aligned as numbers.
- "Open as Spreadsheet" showed in the command palette when it could do nothing.

## [0.2.0] - 2026-11-30

### Added

- `Enter` on the last row adds an empty row, dropped again if you move away without filling it.
- Arrow keys past the top or left edge select the whole column or row.

### Fixed

- `Ctrl+Z` / `Ctrl+Y` undo and redo cell edits from the grid, and select the cell that changed. While a cell is
  being edited they undo the typing, and `Ctrl+S` keeps the value being typed.

## [0.1.1] - 2026-11-28

### Added

- `FEATURES.md` with the full feature list, keyboard shortcuts and limits.
- Contributing guide, issue and pull request templates, CI workflow, Codespaces setup and sample files.
- Demo GIF in the README, with a script to regenerate it (`scripts/demo/record.js`).

### Changed

- Shorter README focused on the main features.

### Fixed

- Marketplace version badge in the README (the shields.io badge was retired).
- Manifest lists its activation events, so older `vsce` versions can package and publish it.

## [0.1.0] - 2026-11-28

First release.

### Added

- Open `.xlsx`, `.xlsm`, `.xlsb`, `.xls` and `.ods` files in a grid view.
- Open `.csv` and `.tsv` files in the grid on demand, and switch between text and grid in the same tab.
- Sheet tabs with full names, sticky column letters and row numbers, smooth scrolling on large files.
- Row filter and "First row as header" toggle.
- Select a cell, a whole row or a whole column, and copy it with `Ctrl+C`.
- Edit cells in `.csv`, `.tsv`, `.xlsx` and `.xlsm` files, in the cell or in the top bar, with undo/redo and save.
- CSV files keep their delimiter, line endings, BOM and quoting when saved.
- Excel files are saved by changing only the edited cells, keeping formatting, charts and macros.
- Automatic reload when the file changes on disk.

[Unreleased]: https://github.com/parthpatel021/sheet-viewer/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/parthpatel021/sheet-viewer/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/parthpatel021/sheet-viewer/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/parthpatel021/sheet-viewer/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/parthpatel021/sheet-viewer/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/parthpatel021/sheet-viewer/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/parthpatel021/sheet-viewer/releases/tag/v0.1.0
