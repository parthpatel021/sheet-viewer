# Sheet Viewer

View and edit Excel and CSV files as a spreadsheet grid inside VS Code.

[![CI](https://github.com/parthpatel021/sheet-viewer/actions/workflows/ci.yml/badge.svg)](https://github.com/parthpatel021/sheet-viewer/actions/workflows/ci.yml)
[![VS Marketplace](https://img.shields.io/visual-studio-marketplace/v/ParthPatel.sheet-viewer?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=ParthPatel.sheet-viewer)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Try it in Codespaces](https://img.shields.io/badge/Try%20it-Codespaces-blue?logo=github)](https://codespaces.new/parthpatel021/sheet-viewer)

![Sheet Viewer demo](assets/demo.gif)

## Install

```sh
code --install-extension ParthPatel.sheet-viewer
```

Or search for **Sheet Viewer** in the Extensions view. To try it without installing, open the repo in
[Codespaces](https://codespaces.new/parthpatel021/sheet-viewer): sample files open in the grid.

## Features

- Open `.xlsx`, `.xls`, `.ods` and other Excel files in a grid view
- View `.csv` and `.tsv` files as a grid, and switch back to text in the same tab
- Edit cells, with undo/redo and save
- Sheet tabs, row filter, and copy of cells, rows or columns
- Smooth on large files and follows your VS Code theme

See [FEATURES.md](FEATURES.md) for the full list, keyboard shortcuts and limits.

## Usage

- **Excel files:** open them from the Explorer, they open in Sheet Viewer.
- **CSV / TSV files:** click the table icon in the editor title bar, or right-click the file and
  choose **Open as Spreadsheet**. Use **Open as Text** to go back to the text editor.

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

## Licensing

MIT. Spreadsheet parsing uses [SheetJS Community Edition](https://sheetjs.com) (Apache-2.0).
