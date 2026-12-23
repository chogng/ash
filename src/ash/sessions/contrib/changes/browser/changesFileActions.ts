import { addDisposableListener, getWindow } from '../../../../base/browser/dom.js';
import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { Action, Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isMacintosh, isWeb } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { INativeHostService } from '../../../../workbench/common/services.js';
import { IChatAttachmentResolveService } from '../../../../workbench/contrib/chat/browser/attachments/chatAttachmentResolveService.js';
import { IChatSideChatService } from '../../../../workbench/contrib/chat/common/chatSideChatService.js';
import { LocalChatSessionUri } from '../../../../workbench/contrib/chat/common/model/chatUri.js';
import type { MultiDiffEditorInputItem } from '../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorInput.js';
import { IChangesViewService } from '../../../../workbench/contrib/sessions/common/changesViewService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { getChangePath } from './changesFileList.js';

interface FileActionsTarget {
	readonly root?: URI;
	readonly session?: { id: string; thread: string; };
	showWholeFile(): void;
	setCollapsed(collapsed: boolean): void;
	canReview(): Promise<boolean>;
}

export function createChangesFileActions(services: IInstantiationService, container: HTMLElement, item: MultiDiffEditorInputItem, target: FileActionsTarget): DisposableStore {
	const store = new DisposableStore();
	const header = container.parentElement!;
	const path = getChangePath(item);
	const git = !!item.contextKeys?.['sessions.changesGitFile'];
	const resource = git ? item.modified.preferredResource : target.root && URI.joinPath(target.root, path);
	const live = git ? item.goToFile?.resource : resource;
	const state = services.get(IChangesViewService);
	const query = new URLSearchParams(item.modified.resource.query);
	query.delete('side');
	const key = item.modified.resource.with({ query: query.toString() });
	const viewed = () => state.reviewedFilesObs.get().has(key.toString());
	const label = () => viewed() ? localize('sessions.changes.markUnviewed', 'Mark as unviewed') : localize('sessions.changes.markViewed', 'Mark as viewed');
	const toggle = async () => {
		const next = !viewed();
		if (!git && !await target.canReview()) return;
		if (store.isDisposed || next === viewed()) return;
		state.setChangesetFilesReviewState([key], next);
		target.setCollapsed(next);
	};
	const mark = store.add(new Action('sessions.changes.file.mark', label(), '', !item.unavailableMessage && (git || !!item.contextKeys?.['sessions.changesCanReview']), toggle));
	const update = () => {
		const checked = viewed();
		if (mark.checked === checked) return;
		header.classList.toggle('ash-change-reviewed', checked);
		mark.checked = checked;
		mark.label = mark.tooltip = label();
		mark.icon = checked ? Lxicon.check : Lxicon.circle;
	};
	update();
	store.add(state.reviewedFilesObs.onDidChange(update));
	const open = async () => {
		if (live) await services.get(IEditorService).openEditor({ resource: live }, { pinned: true, revealIfOpened: true });
	};
	const go = store.add(new Action('sessions.changes.file.goto', localize('sessions.changes.goToFile', 'Go to File'), '', !!live, open));
	go.icon = Lxicon.goToFile;
	go.tooltip = go.label;
	const more = store.add(new Action('sessions.changes.file.more', localize('sessions.changes.fileMore', 'More')));
	more.icon = Lxicon.ellipsis;
	more.tooltip = more.label;

	function actions(): IAction[] {
		const action = (id: string, label: string, run: () => unknown, enabled = true): IAction => ({
			id: 'sessions.changes.file.' + id, label, tooltip: label, enabled, run: async () => { await run(); },
		});
		const copy = (id: string, label: string, value: string | undefined) => action(id, label, () => services.get(IClipboardService).writeText(value!), !!value);
		const source = target.session && LocalChatSessionUri.forSession(target.session.id, target.session.thread);
		const sideChats = services.getOptional(IChatSideChatService);
		const ask = async () => {
			if (!source || !live || !sideChats) return;
			const question = await services.get(IQuickInputService).input({ placeHolder: localize('sessions.changes.sideQuestion', 'Ask about {0}', path) });
			if (!question?.trim()) return;
			const attachment = await services.get(IChatAttachmentResolveService).resolveEditorAttachContext({ resource: live });
			if (attachment) await sideChats.askInSideChat(source, question.trim(), undefined, { attachedContext: [attachment] });
		};
		const snapshot = (side: 'original' | 'modified', title: string) => action(side, title,
			() => services.get(IEditorService).openEditor(item[side], { pinned: true }), !item.binary && !item.unavailableMessage);
		return Separator.join([
			action('attach', localize('sessions.changes.attach', 'Attach as context'), () => services.get(ICommandService).executeCommand('workbench.action.agentSessions.addFileAsContext', live), !!live),
			action('ask', localize('sessions.changes.askSide', 'Ask in side chat'), ask, !!live && !!source && !!sideChats?.canAskInSideChat(source)),
			new SubmenuAction('changes.copy', localize('sessions.changes.copyFile', 'Copy'), [
				copy('absolute', localize('sessions.changes.absolutePath', 'Absolute path'), resource?.scheme === 'file' ? resource.fsPath : resource?.path),
				copy('relative', localize('sessions.changes.relativePath', 'Relative path'), path),
				copy('name', localize('sessions.changes.filename', 'Filename'), path.split('/').at(-1)),
			]),
		], [
			action('whole', localize('sessions.changes.whole', 'Show whole file'), target.showWholeFile, !item.binary && !item.unavailableMessage),
			action('mark', label(), toggle, mark.enabled),
		], [
			action('open', localize('sessions.changes.openRowFile', 'Open file'), open, !!live),
			new SubmenuAction('changes.openIn', localize('sessions.changes.openIn', 'Open in'), [
				snapshot('original', localize('sessions.changes.originalVersion', 'Original version')),
				snapshot('modified', localize('sessions.changes.modifiedVersion', 'Modified version')),
			]),
			action('reveal', isMacintosh ? localize('sessions.changes.finder', 'Show in Finder') : localize('sessions.changes.explorer', 'Show in Explorer'),
				() => services.get(INativeHostService).revealFile(live!.fsPath), !isWeb && live?.scheme === 'file' && !live.authority),
		]);
	}

	const menus = services.get(IContextMenuService);
	const toolbar = store.add(new WorkbenchToolBar(container, menus, {
		ariaLabel: localize('multiDiff.fileActions', '{0} actions', item.label),
		presentation: 'inherit-foreground',
		highlightToggledItems: false,
		actionViewItemProvider: (action, options) => action === more
			? new DropdownMenuActionViewItem(action, actions, {
				showContextMenu: delegate => menus.showContextMenu({ ...delegate, iconPlacement: 'none' }),
			}, { ...options, iconOnly: true })
			: new ButtonActionViewItem(action, { ...options, iconOnly: true }),
	}));
	toolbar.setActions([mark, go, more]);
	store.add(addDisposableListener(header, 'contextmenu', event => {
		event.preventDefault();
		event.stopPropagation();
		const anchor = event.clientX || event.clientY
			? { x: event.clientX, y: event.clientY, targetWindow: getWindow(header) } : toolbar.element;
		menus.showContextMenu({ getAnchor: () => anchor, getActions: actions, iconPlacement: 'none' });
	}));
	return store;
}
