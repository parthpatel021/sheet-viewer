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

	// The other editor reads the file from disk, so unsaved changes must be saved first.
	if (oldTab?.isDirty) {
		const choice = await vscode.window.showWarningMessage(
			`Save changes to ${oldTab.label} before switching editor?`,
			{ modal: true },
			"Save"
		);
		if (choice !== "Save") {
			return;
		}
		if (!toText) {
			await vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString())?.save();
		} else {
			// The grid is the active editor when this runs from its title bar or toolbar.
			await vscode.commands.executeCommand("workbench.action.files.save");
		}
	}

	const viewColumn = oldTab?.group.viewColumn ?? vscode.window.tabGroups.activeTabGroup.viewColumn;
	await vscode.commands.executeCommand("vscode.openWith", uri, viewType, { viewColumn, preview: false });
	if (oldTab) {
		await vscode.window.tabGroups.close(oldTab, true);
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
			const input = tab.input;
			const matches =
				kind === "text"
					? input instanceof vscode.TabInputText && input.uri.toString() === uri.toString()
					: input instanceof vscode.TabInputCustom &&
						input.viewType === CSV_VIEW_TYPE &&
						input.uri.toString() === uri.toString();
			if (matches) {
				return tab;
			}
		}
	}
	return undefined;
}

export function deactivate() {}
