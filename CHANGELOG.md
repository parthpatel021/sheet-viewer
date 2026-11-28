# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `FEATURES.md` with the full feature list, keyboard shortcuts and limits.
- Contributing guide, issue and pull request templates, CI workflow, Codespaces setup and sample files.
- Demo GIF in the README, with a script to regenerate it (`scripts/demo/record.js`).

### Changed

- Shorter README focused on the main features.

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

[Unreleased]: https://github.com/parthpatel021/sheet-viewer/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/parthpatel021/sheet-viewer/releases/tag/v0.1.0
