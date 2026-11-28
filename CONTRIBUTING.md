# Contributing

Thanks for helping! Bug reports, ideas and pull requests are all welcome.

## How to help

- **Found a bug?** Open an [issue](https://github.com/parthpatel021/sheet-viewer/issues/new/choose) with
  steps and, if possible, a small sample file.
- **Want to code?** Issues labelled
  [good first issue](https://github.com/parthpatel021/sheet-viewer/labels/good%20first%20issue) are small
  and a good place to start. Comment on the issue so others know you are on it.
- **Have a question?** Ask in [Discussions](https://github.com/parthpatel021/sheet-viewer/discussions).

## Set up

You need Node.js 20+ and VS Code.

```sh
git clone https://github.com/<your-user>/sheet-viewer.git   # your fork
cd sheet-viewer
npm install
```

Or open the repo in a GitHub Codespace, which installs everything for you.

## Run and check

- Press **F5** in VS Code. It compiles the extension and opens an Extension Development Host with the
  files in `samples/`. Open `sales.xlsx` or `customers.csv` to try your change.
- Before opening a pull request, run:

  ```sh
  npm run compile
  npm run lint
  ```

  CI runs the same commands and also builds the `.vsix` package.

## Where things are

| Path | What |
| --- | --- |
| `src/extension.ts` | Commands and the text/grid switch |
| `src/sheet-editor.ts` | Custom editor provider: webview, file watching, save/undo plumbing |
| `src/sheet-document.ts` | Loaded file, edits, save, backup |
| `src/csv.ts` | CSV/TSV reader and writer |
| `src/xlsx-patch.ts` | Writes edited cells into `.xlsx`/`.xlsm` files |
| `media/viewer.js`, `media/viewer.css` | The grid (runs in the webview) |

## Open a pull request

1. Create a branch: `git checkout -b fix-short-name`.
2. Keep the change focused, and add a line to `CHANGELOG.md` under **Unreleased**.
3. Push to your fork and open a pull request against `main`. The template lists what to include.
