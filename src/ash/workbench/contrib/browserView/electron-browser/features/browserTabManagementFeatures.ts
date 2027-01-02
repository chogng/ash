import { registerEditorToolAction } from '../../../../browser/actions/editorToolActions.js';
import { registerNewTabButtonAction } from '../../../../browser/parts/editor/newTabButton.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { WorkbenchEditorToolsAvailable } from '../../../../common/contextkeys.js';
import { Action2 } from '../../../../../platform/actions/common/actions.js';
import { BrowserViewStorageScope, BrowserViewCommandId, normalizeBrowserViewUrl } from '../../../../../platform/browserView/common/browserView.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { filterQuickPickItems } from '../../../../../platform/quickinput/browser/quickInputList.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IBrowserViewWorkbenchService } from '../../common/browserView.js';

interface BrowserTabPick extends IQuickPickItem { readonly viewId?: string; }

registerEditorToolAction(class QuickOpenBrowserAction extends Action2 {
	constructor() {
		super({
			id: BrowserViewCommandId.QuickOpen,
			title: localize2({ bundle: 'ash.workbench', key: 'browser.quickOpenAction' }, 'Browser: Quick Open Browser Tab…'),
			f1: true,
		});
	}

	public override async run(accessor: ServicesAccessor): Promise<void> {
		const contexts = accessor.get(IContextKeyService);
		const browsers = accessor.get(IBrowserViewWorkbenchService);
		const editors = accessor.get(IEditorService);
		const quickInput = accessor.get(IQuickInputService);
		await browsers.initialize();
		using picker = quickInput.createQuickPick<BrowserTabPick>();
		using listeners = new DisposableStore();
		using labels = new DisposableStore();
		picker.ariaLabel = localize({ bundle: 'ash.workbench', key: 'browser.tabs' }, 'Browser tabs');
		picker.placeholder = localize({ bundle: 'ash.workbench', key: 'browser.tabSearch' }, 'Search browser tabs by title or address');
		picker.sortByLabel = false;
		const newTab: BrowserTabPick = { label: localize({ bundle: 'ash.workbench', key: 'browser.newTab' }, 'Open new browser tab'), alwaysShow: true };
		const render = (): void => {
			const active = picker.activeItems[0];
			const items = [...browsers.getContextualBrowserViews().values()].map(input => ({
				viewId: input.id, label: input.label, description: input.model?.state.url ?? input.serialize().url,
			}));
			const picks: BrowserTabPick[] = [...filterQuickPickItems(items, picker.value), newTab];
			picker.items = picks;
			const retained = active && picks.find(item => item.viewId === active.viewId);
			if (retained) { picker.activeItems = [retained]; }
		};
		const refresh = (): void => {
			labels.clear();
			for (const input of browsers.getContextualBrowserViews().values()) { labels.add(input.onDidChangeLabel(render)); }
			render();
		};
		let request: BrowserTabPick | undefined;
		await new Promise<void>(resolve => {
			listeners.add(picker.onDidHide(() => resolve()));
			listeners.add(picker.onDidAccept(() => {
				request = picker.selectedItems[0];
				picker.hide();
			}));
			listeners.add(picker.onDidChangeValue(render));
			listeners.add(browsers.onDidChangeBrowserViews(refresh));
			refresh();
			picker.show();
		});
		if (!request || !contexts.contextMatchesRules(WorkbenchEditorToolsAvailable)) return;
		if (request.viewId) {
			// Selection may outlive a page close or a Session switch while the picker is being dismissed.
			const input = browsers.getContextualBrowserViews().get(request.viewId);
			if (input && !input.isDisposed) { await editors.openEditor(input, { pinned: true }); }
		} else {
			await browsers.createBrowserView({ initialUrl: 'about:blank', owner: { type: 'user' } });
		}
	}
});

import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { BrowserEditorInput } from '../../common/browserEditorInput.js';

registerNewTabButtonAction({
	id: `${BrowserViewCommandId.Open}.fromNewTabButton`,
	title: localize2('browser.newIntegratedBrowserFromNewTabButton', 'New Integrated Browser'),
	icon: Lxicon.browserExplore,
	order: 4,
	open: (accessor, group, options) => accessor.get(IBrowserViewWorkbenchService).createBrowserView(
		{ initialUrl: 'about:blank', owner: { type: 'user' } }, undefined, { target: { groupId: group.id }, index: options.index },
	),
});

for (const id of [BrowserViewCommandId.Open, BrowserViewCommandId.NewTab]) {
	registerEditorToolAction(class OpenBrowserAction extends Action2 {
		constructor() { super({ id, title: id === BrowserViewCommandId.Open ? localize2({ bundle: 'ash.workbench', key: 'command.OpenBrowser' }, 'Browser: Open Browser') : localize2({ bundle: 'ash.workbench', key: 'browser.newTabCommand' }, 'Browser: New Tab'), f1: true }); }
		override async run(accessor: ServicesAccessor, url?: unknown): Promise<void> {
			if (url !== undefined && typeof url !== 'string') { throw new TypeError('Invalid browser address'); }
			await accessor.get(IBrowserViewWorkbenchService).createBrowserView({ initialUrl: normalizeBrowserViewUrl(url ?? 'about:blank'), owner: { type: 'user' } });
		}
	});
}
registerEditorToolAction(class OpenBrowserFileAction extends Action2 {
	constructor() { super({ id: BrowserViewCommandId.OpenFile, title: localize2({ bundle: 'ash.workbench', key: 'browser.openFileCommand' }, 'Browser: Open File'), f1: true }); }
	override async run(accessor: ServicesAccessor): Promise<void> {
		const contexts = accessor.get(IContextKeyService);
		const browsers = accessor.get(IBrowserViewWorkbenchService);
		const files = await accessor.get(IFileDialogService).showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false, availableFileSystems: ['file'] });
		if (files?.[0] && contexts.contextMatchesRules(WorkbenchEditorToolsAvailable)) { await browsers.createBrowserView({ initialUrl: files[0].toString(), owner: { type: 'user' } }); }
	}
});
for (const id of [BrowserViewCommandId.CloseAll, BrowserViewCommandId.CloseAllInGroup]) {
	registerEditorToolAction(class CloseBrowserTabsAction extends Action2 {
		constructor() { super({ id, title: id === BrowserViewCommandId.CloseAll ? localize2({ bundle: 'ash.workbench', key: 'browser.closeAllCommand' }, 'Browser: Close All Tabs') : localize2({ bundle: 'ash.workbench', key: 'browser.closeGroupCommand' }, 'Browser: Close Tabs in Group'), f1: true }); }
		override async run(accessor: ServicesAccessor): Promise<void> {
			const part = accessor.get(IEditorPart);
			const allInScope = id === BrowserViewCommandId.CloseAll;
			const groups = allInScope ? [...part.groups] : [part.activeGroup];
			const scopedTabs = allInScope ? accessor.get(IBrowserViewWorkbenchService).getContextualBrowserViews() : undefined;
			for (const group of groups) {
				for (const input of [...group.inputs]) {
					if (input instanceof BrowserEditorInput && (!scopedTabs || scopedTabs.has(input.id))) await group.closeEditor(input);
				}
			}
		}
	});
}

import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { URI } from '../../../../../base/common/uri.js';
import { OpenSettingsCommandId } from '../../../../contrib/preferences/common/preferences.js';
registerEditorToolAction(class OpenBrowserExternallyAction extends Action2 {
	constructor() { super({ id: BrowserViewCommandId.OpenExternal, title: localize2({ bundle: 'ash.workbench', key: 'browser.externalCommand' }, 'Browser: Open in System Browser'), f1: true }); }
	override async run(accessor: ServicesAccessor): Promise<void> {
		const input = accessor.get(IEditorService).activeEditor;
		if (input instanceof BrowserEditorInput && input.model && /^https?:/u.test(input.model.state.url)) { await accessor.get(IOpenerService).open(URI.parse(input.model.state.url), { openExternal: true, allowContributedOpeners: false, allowCommands: false }); }
	}
});
registerEditorToolAction(class OpenBrowserSettingsAction extends Action2 {
	constructor() { super({ id: BrowserViewCommandId.OpenSettings, title: localize2({ bundle: 'ash.workbench', key: 'browser.settingsCommand' }, 'Browser: Open Settings'), f1: true }); }
	override async run(accessor: ServicesAccessor): Promise<void> { await accessor.get(ICommandService).executeCommand(OpenSettingsCommandId, 'Browser'); }
});

import { MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { resolveCommandsContext } from '../../../../browser/parts/editor/editorCommandsContext.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ActiveEditorFirstInGroupContext, ActiveEditorLastInGroupContext, ActiveEditorStickyContext, EditorGroupEditorsCountContext } from '../../../../common/contextkeys.js';
import { CLOSE_EDITOR_COMMAND_ID, PIN_EDITOR_COMMAND_ID, UNPIN_EDITOR_COMMAND_ID } from '../../../../browser/parts/editor/editorCommands.js';
import { ReopenClosedEditorCommandId } from '../../../../browser/parts/editor/editorActions.js';

for (const [operation, title, group, order, when] of [
	['reload', localize2({ bundle: 'ash.workbench', key: 'browser.reload' }, 'Reload'), '1_page', 1, undefined],
	['hardReload', localize2({ bundle: 'ash.workbench', key: 'browser.tab.hardReload' }, 'Reload Without Cache'), '1_page', 2, undefined],
	['copyUrl', localize2({ bundle: 'ash.workbench', key: 'browser.tab.copyUrl' }, 'Copy URL'), '1_page', 3, undefined],
	['openExternal', localize2({ bundle: 'ash.workbench', key: 'browser.tab.openExternal' }, 'Open in System Browser'), '1_page', 4, undefined],
	['duplicate', localize2({ bundle: 'ash.workbench', key: 'browser.tab.duplicate' }, 'Duplicate Tab'), '1_page', 5, undefined],
	['closeOthers', localize2({ bundle: 'ash', key: 'workbench.closeOtherEditors' }, 'Close Others'), '2_close', 2, ContextKeyExpr.greater(EditorGroupEditorsCountContext.key, 1)],
	['closeLeft', localize2({ bundle: 'ash', key: 'workbench.closeEditorsToTheLeft' }, 'Close to the Left'), '2_close', 3, ActiveEditorFirstInGroupContext.isEqualTo(false)],
	['closeRight', localize2({ bundle: 'ash', key: 'workbench.closeEditorsToTheRight' }, 'Close to the Right'), '2_close', 4, ActiveEditorLastInGroupContext.isEqualTo(false)],
] as const) {
	registerAction2(class BrowserTabAction extends Action2 {
		constructor() {
			super({ id: `workbench.action.browser.tab.${operation}`, title, menu: { id: MenuId.BrowserTabContext, group, order, when } });
		}
		override async run(accessor: ServicesAccessor, argument: unknown): Promise<void> {
			const resolved = resolveCommandsContext([argument], accessor.get(IEditorGroupsService)).groupedEditors[0];
			const clicked = typeof argument === 'object' && argument !== null && 'editor' in argument ? argument.editor : resolved?.editors[0];
			if (!resolved || !(clicked instanceof BrowserEditorInput) || !resolved.group.inputs.includes(clicked)) { return; }
			const { group } = resolved;
			const url = clicked.model?.state.url ?? clicked.serialize().url;
			switch (operation) {
				case 'reload': await clicked.model?.reload(); break;
				case 'hardReload': await clicked.model?.reload(true); break;
				case 'copyUrl': await accessor.get(IClipboardService).writeText(url); break;
				case 'openExternal':
					if (/^https?:/u.test(url)) {
						await accessor.get(IOpenerService).open(URI.parse(url), { openExternal: true, allowContributedOpeners: false, allowCommands: false });
					}
					break;
				case 'duplicate':
					await accessor.get(IBrowserViewWorkbenchService).createBrowserView({
						initialUrl: url, owner: { type: 'user' }, session: clicked.serialize().session,
					}, 'duplicateTab', { target: { groupId: group.id }, index: group.inputs.indexOf(clicked) + 1 });
					break;
				default: {
					const index = group.inputs.indexOf(clicked);
					const targets = [...group.inputs].filter((input, candidate) => input instanceof BrowserEditorInput && input !== clicked
						&& !group.isSticky(input) && (operation === 'closeOthers' || operation === 'closeLeft' && candidate < index || operation === 'closeRight' && candidate > index));
					for (const input of targets) { if (!await group.closeEditor(input)) { break; } }
				}
			}
		}
	});
}
for (const [id, title, group, order, when] of [
	[CLOSE_EDITOR_COMMAND_ID, localize2({ bundle: 'ash', key: 'workbench.closeEditor' }, 'Close'), '2_close', 1, undefined],
	[PIN_EDITOR_COMMAND_ID, localize2({ bundle: 'ash', key: 'workbench.pinEditor' }, 'Pin'), '3_pin', 1, ActiveEditorStickyContext.isEqualTo(false)],
	[UNPIN_EDITOR_COMMAND_ID, localize2({ bundle: 'ash', key: 'workbench.unpinEditor' }, 'Unpin'), '3_pin', 1, ActiveEditorStickyContext.isEqualTo(true)],
	[ReopenClosedEditorCommandId, localize2({ bundle: 'ash', key: 'workbench.reopenClosedEditor' }, 'Reopen Closed Tab'), '4_history', 1, undefined],
] as const) {
	MenuRegistry.appendMenuItem(MenuId.BrowserTabContext, { command: { id, title }, group, order, when });
}
