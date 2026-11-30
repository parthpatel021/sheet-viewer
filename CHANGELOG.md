# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/parthpatel021/sheet-viewer/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/parthpatel021/sheet-viewer/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/parthpatel021/sheet-viewer/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/parthpatel021/sheet-viewer/releases/tag/v0.1.0
