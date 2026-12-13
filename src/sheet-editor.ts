import * as vscode from "vscode";
import * as path from "path";
import { SheetDocument } from "./sheet-document";

export const WORKBOOK_VIEW_TYPE = "sheetViewer.workbook";
export const CSV_VIEW_TYPE = "sheetViewer.csv";

const RELOAD_DELAY_MS = 300;
const RELOAD_CHOICE = "Reload (discard my edits)";
const KEEP_CHOICE = "Keep mine";

type WebviewMessage =
	| { type: "ready" }
	| { type: "copy"; text: string }
	| { type: "edit"; sheet: number; row: number; col: number; value: string }
	| { type: "undo" | "redo" }
	| { type: "openAsText" };

export class SheetEditorProvider implements vscode.CustomEditorProvider<SheetDocument> {
	// Uri of the focused viewer, used by "Open as Text" when invoked from the command palette.
	static activeUri: vscode.Uri | undefined;

	private readonly onDidChangeEmitter = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<SheetDocument>>();
	readonly onDidChangeCustomDocument = this.onDidChangeEmitter.event;

	static register(context: vscode.ExtensionContext): vscode.Disposable {
		const provider = new SheetEditorProvider(context);
		const options = { webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: false };
		return vscode.Disposable.from(
			vscode.window.registerCustomEditorProvider(WORKBOOK_VIEW_TYPE, provider, options),
			vscode.window.registerCustomEditorProvider(CSV_VIEW_TYPE, provider, options)
		);
	}

	constructor(private readonly context: vscode.ExtensionContext) {}

	async openCustomDocument(
		uri: vscode.Uri,
		openContext: vscode.CustomDocumentOpenContext
	): Promise<SheetDocument> {
		const document = await SheetDocument.create(uri, openContext.backupId);
		document.onDidEdit(event => this.onDidChangeEmitter.fire(event));
		const staleBackup = document.staleBackup;
		if (staleBackup) {
			document.staleBackup = undefined;
			vscode.window
				.showWarningMessage(
					`${document.fileName} changed on disk since your unsaved edits were backed up. ` +
						"Restoring them may put values in the wrong cells.",
					"Restore Anyway",
					"Discard"
				)
				.then(choice => {
					if (choice === "Restore Anyway") {
						// As regular edits, so they can be undone and VS Code marks the file as modified.
						staleBackup.forEach(change => document.edit(change, false));
					}
				});
		}
		return document;
	}

	async saveCustomDocument(document: SheetDocument): Promise<void> {
		if (await document.changedOnDisk()) {
			const choice = await vscode.window.showWarningMessage(
				`${document.fileName} has changed on disk since it was opened here. Overwrite it with your version?`,
				{ modal: true },
				"Overwrite"
			);
			if (choice !== "Overwrite") {
				throw new Error(`Save cancelled: ${document.fileName} changed on disk.`);
			}
		}
		await document.save();
	}

	async saveCustomDocumentAs(document: SheetDocument, destination: vscode.Uri): Promise<void> {
		await document.saveAs(destination);
		if (document.kind !== "csv" && /\.(csv|tsv)$/i.test(destination.path) && document.sheets.length > 1) {
			vscode.window.showInformationMessage(
				`Only the first sheet, "${document.sheets[0].name}", was saved to ${path.posix.basename(destination.path)}.`
			);
		}
	}

	revertCustomDocument(document: SheetDocument): Thenable<void> {
		return document.revert();
	}

	backupCustomDocument(
		document: SheetDocument,
		context: vscode.CustomDocumentBackupContext
	): Thenable<vscode.CustomDocumentBackup> {
		return document.backup(context.destination);
	}

	resolveCustomEditor(document: SheetDocument, panel: vscode.WebviewPanel): void {
		const mediaRoot = vscode.Uri.joinPath(this.context.extensionUri, "media");
		panel.webview.options = { enableScripts: true, localResourceRoots: [mediaRoot] };
		panel.webview.html = this.getHtml(panel.webview, mediaRoot);

		const sendAll = () => {
			if (document.loadError) {
				panel.webview.postMessage({ type: "error", message: document.loadError });
				return;
			}
			panel.webview.postMessage({
				type: "load",
				fileName: document.fileName,
				sheets: document.sheets,
				editable: document.editable,
				isCsv: document.kind === "csv",
			});
		};

		const disposables: vscode.Disposable[] = [];
		document.onDidReload(sendAll, null, disposables);
		document.onDidChangeBaseline(rowCounts => panel.webview.postMessage({ type: "saved", rowCounts }), null, disposables);
		document.onDidChangeCell(change => panel.webview.postMessage({ ...change, type: "cell" }), null, disposables);

		// Discard the unsaved edits through VS Code's revert, so its undo stack and dirty state are reset too.
		// It acts on the active editor, so show this one first; fall back to reloading the document only.
		const discardEdits = async () => {
			if (!panel.active) {
				const activated = new Promise<void>(resolve => {
					const listener = panel.onDidChangeViewState(() => panel.active && done());
					const timer = setTimeout(() => done(), 1000);
					const done = () => {
						listener.dispose();
						clearTimeout(timer);
						resolve();
					};
				});
				panel.reveal(panel.viewColumn, false);
				await activated;
			}
			if (panel.active) {
				await vscode.commands.executeCommand("workbench.action.files.revert");
			} else {
				await document.revert();
			}
		};

		// Reload when the file changes on disk (e.g. saved from Excel). With unsaved edits here, ask first.
		let reloadTimer: NodeJS.Timeout | undefined;
		let asking = false;
		const checkDisk = async () => {
			// Our own saves leave the file as we wrote it, so they are not reloaded however late the event comes.
			if (!(await document.changedOnDisk())) {
				return;
			}
			if (!document.isDirty) {
				await document.reload();
				return;
			}
			if (asking || document.externalChangeIgnored) {
				return;
			}
			asking = true;
			const choice = await vscode.window.showWarningMessage(
				`${document.fileName} changed on disk, but has unsaved edits here.`,
				RELOAD_CHOICE,
				KEEP_CHOICE
			);
			asking = false;
			if (choice === RELOAD_CHOICE) {
				await discardEdits();
			} else {
				document.externalChangeIgnored = true;
			}
		};
		const scheduleReload = () => {
			clearTimeout(reloadTimer);
			reloadTimer = setTimeout(checkDisk, RELOAD_DELAY_MS);
		};
		// Edits kept over an external change: once they are all undone, show the file as it is on disk.
		document.onDidChangeCell(
			() => document.externalChangeIgnored && !document.isDirty && scheduleReload(),
			null,
			disposables
		);
		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(vscode.Uri.joinPath(document.uri, ".."), path.posix.basename(document.uri.path))
		);
		// A new CSV encoding setting reads the file again; unsaved edits are not thrown away for it.
		vscode.workspace.onDidChangeConfiguration(
			event => {
				if (document.kind !== "csv" || !event.affectsConfiguration("sheetViewer.csvEncoding", document.uri)) {
					return;
				}
				if (document.isDirty) {
					vscode.window.showInformationMessage(
						`${document.fileName} has unsaved edits, so it was not read again in the new encoding. ` +
							"Save or revert it, then reopen it."
					);
				} else {
					document.reload();
				}
			},
			null,
			disposables
		);
		watcher.onDidChange(scheduleReload, null, disposables);
		watcher.onDidCreate(scheduleReload, null, disposables);
		disposables.push(watcher);

		panel.webview.onDidReceiveMessage(
			(message: WebviewMessage) => {
				switch (message.type) {
					case "ready":
						sendAll();
						break;
					case "copy":
						vscode.env.clipboard.writeText(message.text);
						break;
					case "edit":
						document.edit(message);
						break;
					case "undo":
					case "redo":
						// Runs VS Code's own undo/redo, which owns the edit stack and the dirty state of the file.
						vscode.commands.executeCommand(message.type);
						break;
					case "openAsText":
						vscode.commands.executeCommand("sheetViewer.openAsText", document.uri);
						break;
				}
			},
			null,
			disposables
		);

		const trackActive = () => {
			if (panel.active) {
				SheetEditorProvider.activeUri = document.uri;
			} else if (SheetEditorProvider.activeUri?.toString() === document.uri.toString()) {
				SheetEditorProvider.activeUri = undefined;
			}
		};
		trackActive();
		panel.onDidChangeViewState(trackActive, null, disposables);

		panel.onDidDispose(() => {
			clearTimeout(reloadTimer);
			disposables.forEach(d => d.dispose());
			if (SheetEditorProvider.activeUri?.toString() === document.uri.toString()) {
				SheetEditorProvider.activeUri = undefined;
			}
		});
	}

	private getHtml(webview: vscode.Webview, mediaRoot: vscode.Uri): string {
		const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "viewer.js"));
		const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "viewer.css"));
		const nonce = getNonce();
		return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<link href="${styleUri}" rel="stylesheet">
	<title>Sheet Viewer</title>
</head>
<body>
	<div class="toolbar">
		<input class="cell-ref" id="cell-ref" type="text" spellcheck="false" autocomplete="off" placeholder="A1" aria-label="Cell reference" title="Type a cell (C120), row (5:5) or column (D:D) and press Enter to go to it">
		<textarea class="cell-value" id="cell-value" readonly rows="1" wrap="off" spellcheck="false" placeholder="Select a cell"></textarea>
		<input class="search" id="search" type="search" placeholder="Filter rows…">
		<label class="header-toggle"><input type="checkbox" id="header-toggle"> First row as header</label>
		<button class="toolbar-button" id="open-text" hidden title="Reopen this file in the text editor">Open as Text</button>
	</div>
	<div class="grid" id="grid" tabindex="0">
		<table id="table"></table>
	</div>
	<div class="footer">
		<div class="tabs" id="tabs"></div>
		<span class="status" id="status">Loading…</span>
	</div>
	<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
	}
}

function getNonce(): string {
	const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
	let nonce = "";
	for (let i = 0; i < 32; i++) {
		nonce += chars.charAt(Math.floor(Math.random() * chars.length));
	}
	return nonce;
}
