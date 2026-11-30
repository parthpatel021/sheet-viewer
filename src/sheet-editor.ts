import * as vscode from "vscode";
import * as path from "path";
import { SheetDocument } from "./sheet-document";

export const WORKBOOK_VIEW_TYPE = "sheetViewer.workbook";
export const CSV_VIEW_TYPE = "sheetViewer.csv";

const RELOAD_DELAY_MS = 300;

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
		return document;
	}

	saveCustomDocument(document: SheetDocument): Thenable<void> {
		return document.save();
	}

	saveCustomDocumentAs(document: SheetDocument, destination: vscode.Uri): Thenable<void> {
		return document.saveAs(destination);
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
		document.onDidChangeCell(change => panel.webview.postMessage({ type: "cell", ...change }), null, disposables);

		// Reload when the file changes on disk (e.g. saved from Excel), unless it has unsaved edits here.
		let reloadTimer: NodeJS.Timeout | undefined;
		const scheduleReload = () => {
			if (document.justSaved) {
				return;
			}
			clearTimeout(reloadTimer);
			reloadTimer = setTimeout(() => {
				if (!document.isDirty && !document.justSaved) {
					document.reload();
				}
			}, RELOAD_DELAY_MS);
		};
		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(vscode.Uri.joinPath(document.uri, ".."), path.posix.basename(document.uri.path))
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
		<span class="cell-ref" id="cell-ref"></span>
		<input class="cell-value" id="cell-value" readonly placeholder="Select a cell">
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
