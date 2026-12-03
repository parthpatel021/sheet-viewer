import * as vscode from "vscode";
import { SheetEditorProvider, CSV_VIEW_TYPE } from "./sheet-editor";

export function activate(context: vscode.ExtensionContext) {
	context.subscriptions.push(SheetEditorProvider.register(context));

	context.subscriptions.push(
		vscode.commands.registerCommand("sheetViewer.openAsSheet", (uri?: vscode.Uri) => {
			const target = uri ?? vscode.window.activeTextEditor?.document.uri;
			return target && reopenInPlace(target, CSV_VIEW_TYPE);
		}),
		vscode.commands.registerCommand("sheetViewer.openAsText", (uri?: vscode.Uri) => {
			const target = uri ?? SheetEditorProvider.activeUri;
			return target && reopenInPlace(target, "default");
		})
	);
}

/**
 * Switch the editor of `uri` between the text editor and the grid in the same tab, like "Reopen Editor With…":
 * open the other editor in the same group, then close the old tab.
 */
async function reopenInPlace(uri: vscode.Uri, viewType: string) {
	const toText = viewType === "default";
	const oldTab = findTab(uri, toText ? "custom" : "text");

	// The other editor reads the file from disk, so unsaved changes must be saved (or discarded) first.
	if (oldTab?.isDirty) {
		const choice = await vscode.window.showWarningMessage(
			`Save changes to ${oldTab.label} before switching editor?`,
			{ modal: true },
			"Save",
			"Don't Save"
		);
		if (choice !== "Save" && choice !== "Don't Save") {
			return;
		}
		const fromKind = toText ? "custom" : "text";
		const textDocument = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
		if (choice === "Save" && !toText && textDocument) {
			await textDocument.save();
		} else {
			// Save/revert act on the active editor: make the old editor active first, so they reach this file.
			const command = choice === "Save" ? "workbench.action.files.save" : "workbench.action.files.revert";
			await runOnTab(oldTab, uri, toText ? CSV_VIEW_TYPE : "default", fromKind, command);
		}
		if (findTab(uri, fromKind)?.isDirty) {
			// Saving failed or was cancelled (VS Code reports why): keep the unsaved editor open.
			return;
		}
	}

	const viewColumn = oldTab?.group.viewColumn ?? vscode.window.tabGroups.activeTabGroup.viewColumn;
	await vscode.commands.executeCommand("vscode.openWith", uri, viewType, { viewColumn, preview: false });
	if (oldTab) {
		await vscode.window.tabGroups.close(oldTab, true);
	}
}

/** Run a command that acts on the active editor (save, revert) on the editor shown in `tab`. */
async function runOnTab(tab: vscode.Tab, uri: vscode.Uri, viewType: string, kind: "text" | "custom", command: string) {
	await vscode.commands.executeCommand("vscode.openWith", uri, viewType, {
		viewColumn: tab.group.viewColumn,
		preserveFocus: false,
		preview: false,
	});
	const active = vscode.window.tabGroups.activeTabGroup.activeTab;
	if (active && isTabOf(active, uri, kind)) {
		await vscode.commands.executeCommand(command);
	}
}

function findTab(uri: vscode.Uri, kind: "text" | "custom"): vscode.Tab | undefined {
	const groups = [
		vscode.window.tabGroups.activeTabGroup,
		...vscode.window.tabGroups.all.filter(g => g !== vscode.window.tabGroups.activeTabGroup),
	];
	for (const group of groups) {
		// Prefer the active tab of the group, in case the file is open in several tabs.
		const tabs = group.activeTab ? [group.activeTab, ...group.tabs] : group.tabs;
		for (const tab of tabs) {
			if (isTabOf(tab, uri, kind)) {
				return tab;
			}
		}
	}
	return undefined;
}

function isTabOf(tab: vscode.Tab, uri: vscode.Uri, kind: "text" | "custom"): boolean {
	const input = tab.input;
	return kind === "text"
		? input instanceof vscode.TabInputText && input.uri.toString() === uri.toString()
		: input instanceof vscode.TabInputCustom &&
				input.viewType === CSV_VIEW_TYPE &&
				input.uri.toString() === uri.toString();
}

export function deactivate() {}
