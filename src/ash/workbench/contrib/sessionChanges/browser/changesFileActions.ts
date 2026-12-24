import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { getContextMenuActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService, MenuId, MenusRegistry, registerAction2, Action2 } from '../../../../platform/actions/common/actions.js';
import type { ICommandAction } from '../../../../platform/action/common/action.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey, type ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import { ActiveEditorContext, ResourceContext } from '../../../common/contextkeys.js';
import { MultiDiffEditorFileIsBinaryContext } from '../../multiDiffEditor/common/multiDiffEditor.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { Action } from '../../../../base/common/actions.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isMacintosh, isWeb } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { INativeHostService } from '../../../common/services.js';
import { IChatAttachmentResolveService } from '../../chat/browser/attachments/chatAttachmentResolveService.js';
import { IChatSideChatService } from '../../chat/common/chatSideChatService.js';
import { LocalChatSessionUri } from '../../chat/common/model/chatUri.js';
import type { MultiDiffEditorInputItem } from '../../multiDiffEditor/browser/multiDiffEditorInput.js';
import { CHANGESET_REVIEW_ACTION_ID, OPEN_CHANGED_FILE_ACTION_ID, SESSION_CHANGES_EDITOR_ID } from '../../sessions/common/changes.js';
import { IChangesViewService } from '../../sessions/common/changesViewService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { getChangePath } from './changesFileList.js';

class MarkViewedActionViewItem extends ButtonActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		const preview = (hovered: boolean) => {
			if (this.action.enabled && !this.action.checked) {
				this.button.icon = hovered ? Lxicon.pass : Lxicon.circleLarge;
			}
		};
		this._register(addDisposableListener(this.button.element, 'mouseenter', () => preview(true)));
		this._register(addDisposableListener(this.button.element, 'mouseleave', () => preview(false)));
	}
}

interface ReviewTarget {
	setCollapsed(collapsed: boolean): void;
	canReview(): Promise<boolean>;
}

interface FileActionsTarget extends ReviewTarget {
	readonly root?: URI;
	readonly session?: { id: string; thread: string; };
	resolveSnapshot?(side: 'original' | 'modified'): Promise<MultiDiffEditorInputItem['modified']>;
	showWholeFile(): void;
}

function fileReview(store: DisposableStore, services: IInstantiationService, item: MultiDiffEditorInputItem, target: ReviewTarget) {
	const git = !!item.contextKeys?.['sessions.changesGitFile'];
	const state = services.get(IChangesViewService);
	const query = new URLSearchParams(item.modified.resource.query);
	query.delete('side');
	const key = item.modified.resource.with({ query: query.toString() });
	const id = key.toString();
	const viewed = () => state.reviewedFilesObs.get().has(id);
	const enabled = !item.unavailableMessage && (git || !!item.contextKeys?.[canReview.key]);
	const toggle = async () => {
		if (!enabled || store.isDisposed) return;
		const next = !viewed();
		if (!git && !await target.canReview()) return;
		if (store.isDisposed || next === viewed()) return;
		state.setChangesetFilesReviewState([key], next);
		target.setCollapsed(next);
	};
	const observe = (render: (checked: boolean) => void) => {
		let checked = viewed();
		render(checked);
		store.add(state.reviewedFilesObs.onDidChange(() => {
			const next = viewed();
			if (next === checked) return;
			checked = next;
			render(checked);
		}));
	};
	return { enabled, toggle, observe };
}

class FileListReviewActionViewItem extends ButtonActionViewItem {
	override render(row: HTMLElement): void {
		// ResourceLabel updates this node in place. Keep the button outside its hover target.
		const icon = row.querySelector<HTMLElement>('.ash-multi-diff-file-list-label .ash-icon-label-icon')!;
		const slot = h(row.ownerDocument, 'span', { className: 'ash-change-icon-slot' });
		row.prepend(slot);
		slot.append(icon);
		super.render(slot);
		// Activating the icon must not open the diff or change the tree selection.
		this._register(addDisposableListener(this.button.element, 'click', event => event.stopPropagation()));
		this._register(addDisposableListener(this.button.element, 'dblclick', event => event.stopPropagation()));
		this._register(addDisposableListener(this.button.element, 'keydown', event => event.stopPropagation()));
	}
}

export function createChangesFileListActions(services: IInstantiationService, row: HTMLElement, item: MultiDiffEditorInputItem, target: ReviewTarget): DisposableStore {
	const store = new DisposableStore();
	const review = fileReview(store, services, item, target);
	if (review.enabled) {
		const mark = store.add(new Action(CHANGESET_REVIEW_ACTION_ID, '', '', true, review.toggle));
		review.observe(checked => {
			mark.checked = checked;
			mark.label = mark.tooltip = checked ? markUnviewed.value : markViewed.value;
			mark.icon = checked ? Lxicon.passFilled : Lxicon.pass;
		});
		store.add(new FileListReviewActionViewItem(mark, { iconOnly: true, buttonClassName: 'ash-change-viewed-action' })).render(row);
	}
	return store;
}

export const ChangesFileHeader = new RawContextKey<boolean>('sessions.changes.fileHeader', false);
const canReview = new RawContextKey<boolean>('sessions.changesCanReview', false);
const reviewed = new RawContextKey<boolean>('sessions.changes.fileViewed', false);
const canOpen = new RawContextKey<boolean>('sessions.changes.canOpenFile', false);
const canAsk = new RawContextKey<boolean>('sessions.changes.canAskAboutFile', false);
const canReveal = new RawContextKey<boolean>('sessions.changes.canRevealFile', false);
const hasSnapshot = new RawContextKey<boolean>('sessions.changes.hasSnapshot', false);
const hasPath = new RawContextKey<boolean>('sessions.changes.hasFilePath', false);

/** Commands must still address this file when the active editor or selection changes. */
export class ChangesFileContext {
	readonly path: string;
	readonly absolutePath: string | undefined;
	readonly live: URI | undefined;
	readonly source: URI | undefined;

	constructor(
		readonly item: MultiDiffEditorInputItem,
		readonly target: FileActionsTarget,
		readonly toggleViewed: () => Promise<void>,
		private readonly store: DisposableStore,
	) {
		this.path = getChangePath(item);
		const git = !!item.contextKeys?.['sessions.changesGitFile'];
		const resource = git ? item.modified.preferredResource : target.root && URI.joinPath(target.root, this.path);
		this.live = git ? item.goToFile?.resource : resource;
		this.absolutePath = resource?.scheme === 'file' ? resource.fsPath : resource?.path;
		this.source = target.session && LocalChatSessionUri.forSession(target.session.id, target.session.thread);
	}

	get isDisposed(): boolean { return this.store.isDisposed; }

	async open(accessor: ServicesAccessor): Promise<void> {
		if (this.live && !this.store.isDisposed) {
			await accessor.get(IEditorService).openEditor({ resource: this.live }, { pinned: true, revealIfOpened: true });
		}
	}
}

export function createChangesFileActions(services: IInstantiationService, container: HTMLElement, item: MultiDiffEditorInputItem, target: FileActionsTarget): DisposableStore {
	const store = new DisposableStore();
	const header = container.parentElement!;
	const review = fileReview(store, services, item, target);
	const file = new ChangesFileContext(item, target, review.toggle, store);
	const scoped = store.add(services.get(IContextKeyService).createScoped(container));
	ActiveEditorContext.bindTo(scoped).set(SESSION_CHANGES_EDITOR_ID);
	for (const [key, value] of Object.entries(item.contextKeys ?? {})) scoped.createKey(key, value);
	ResourceContext.bindTo(scoped).set((file.live ?? item.modified.resource).toString());
	MultiDiffEditorFileIsBinaryContext.bindTo(scoped).set(!!item.binary);
	ChangesFileHeader.bindTo(scoped).set(true);
	canReview.bindTo(scoped).set(review.enabled);
	canOpen.bindTo(scoped).set(!!file.live);
	canAsk.bindTo(scoped).set(!!file.live && !!file.source && !!services.getOptional(IChatSideChatService)?.canAskInSideChat(file.source));
	canReveal.bindTo(scoped).set(!isWeb && file.live?.scheme === 'file' && !file.live.authority);
	hasSnapshot.bindTo(scoped).set(!item.binary && !item.unavailableMessage);
	hasPath.bindTo(scoped).set(!!file.absolutePath);
	const viewed = reviewed.bindTo(scoped);
	review.observe(checked => {
		header.classList.toggle('ash-change-reviewed', checked);
		viewed.set(checked);
	});

	const menus = services.get(IContextMenuService);
	const menuId = MenuId.MultiDiffEditorFileToolbar;
	const menuOptions = { arg: file };
	const toolbar = store.add(services.createInstance(MenuWorkbenchToolBar, container, menuId, {
		ariaLabel: localize('multiDiff.fileActions', '{0} actions', item.label),
		presentation: 'inherit-foreground',
		highlightToggledItems: false,
		contextKeyService: scoped,
		menuOptions,
		contextMenuProvider: { showContextMenu: delegate => menus.showContextMenu({ ...delegate, iconPlacement: 'none' }) },
		actionViewItemProvider: (action, options) => action.id === CHANGESET_REVIEW_ACTION_ID
			? new MarkViewedActionViewItem(action, { ...options, iconOnly: true })
			: undefined,
	} satisfies IMenuWorkbenchToolBarOptions));
	store.add(addDisposableListener(header, 'contextmenu', event => {
		event.preventDefault();
		event.stopPropagation();
		const anchor = event.clientX || event.clientY
			? { x: event.clientX, y: event.clientY, targetWindow: getWindow(header) } : toolbar.element;
		menus.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => getContextMenuActions(services.get(IMenuService).getMenuActions(menuId, menuOptions, scoped)).secondary,
			iconPlacement: 'none',
		});
	}));
	return store;
}

const copyMenu = new MenuId('SessionChangesFileCopy');
const openInMenu = new MenuId('SessionChangesFileOpenIn');
const fileToolbar = MenuId.MultiDiffEditorFileToolbar;
const when = ChangesFileHeader.isEqualTo(true);
const markViewed = localize2('sessions.changes.markViewed', 'Mark as viewed');
const markUnviewed = localize2('sessions.changes.markUnviewed', 'Mark as unviewed');
const markCommand = {
	id: CHANGESET_REVIEW_ACTION_ID, title: markViewed,
	icon: Lxicon.circleLarge, precondition: canReview.isEqualTo(true),
	toggled: {
		condition: reviewed.isEqualTo(true), icon: Lxicon.passFilled,
		title: markUnviewed,
		tooltip: markUnviewed,
	},
};
const openCommand = {
	id: OPEN_CHANGED_FILE_ACTION_ID, title: localize2('sessions.changes.goToFile', 'Go to File'),
	icon: Lxicon.goToFile, precondition: canOpen.isEqualTo(true),
};

MenusRegistry.appendMenuItems([
	{ id: fileToolbar, item: { command: markCommand, group: 'navigation', order: 1, when } },
	{ id: fileToolbar, item: { command: openCommand, group: 'navigation', order: 22, when } },
	{ id: fileToolbar, item: { submenu: copyMenu, title: localize2('sessions.changes.copyFile', 'Copy'), group: '1_context', order: 3, when } },
	{ id: fileToolbar, item: { command: markCommand, group: '2_review', order: 2, when } },
	{ id: fileToolbar, item: { command: { ...openCommand, title: localize2('sessions.changes.openRowFile', 'Open file') }, group: '3_open', order: 1, when } },
	{ id: fileToolbar, item: { submenu: openInMenu, title: localize2('sessions.changes.openIn', 'Open in'), group: '3_open', order: 2, when } },
]);

function registerFileAction(
	id: string, title: ICommandAction['title'], menu: MenuId, group: string, order: number,
	precondition: ContextKeyExpression | undefined,
	run: (accessor: ServicesAccessor, file: ChangesFileContext) => unknown,
): void {
	registerAction2(class extends Action2 {
		constructor() {
			super({ id: 'sessions.changes.file.' + id, title, precondition, menu: { id: menu, group, order, when } });
		}
		run(accessor: ServicesAccessor, file: unknown): unknown {
			if (file instanceof ChangesFileContext && !file.isDisposed) return run(accessor, file);
		}
	});
}

registerFileAction('attach', localize2('sessions.changes.attach', 'Attach as context'), fileToolbar, '1_context', 1, canOpen.isEqualTo(true),
	(accessor, file) => accessor.get(ICommandService).executeCommand('workbench.action.agentSessions.addFileAsContext', file.live));
registerFileAction('ask', localize2('sessions.changes.askSide', 'Ask in side chat'), fileToolbar, '1_context', 2, canAsk.isEqualTo(true),
	async (accessor, file) => {
		if (!file.source || !file.live) return;
		const question = await accessor.get(IQuickInputService).input({ placeHolder: localize('sessions.changes.sideQuestion', 'Ask about {0}', file.path) });
		if (!question?.trim()) return;
		const attachment = await accessor.get(IChatAttachmentResolveService).resolveEditorAttachContext({ resource: file.live });
		await accessor.get(IChatSideChatService).askInSideChat(file.source, question.trim(), undefined, { attachedContext: attachment ? [attachment] : [] });
	});
registerFileAction('absolute', localize2('sessions.changes.absolutePath', 'Absolute path'), copyMenu, 'copy', 1, hasPath.isEqualTo(true),
	(accessor, file) => accessor.get(IClipboardService).writeText(file.absolutePath!));
registerFileAction('relative', localize2('sessions.changes.relativePath', 'Relative path'), copyMenu, 'copy', 2, undefined,
	(accessor, file) => accessor.get(IClipboardService).writeText(file.path));
registerFileAction('name', localize2('sessions.changes.filename', 'Filename'), copyMenu, 'copy', 3, undefined,
	(accessor, file) => accessor.get(IClipboardService).writeText(file.path.split('/').at(-1)!));
registerFileAction('whole', localize2('sessions.changes.whole', 'Show whole file'), fileToolbar, '2_review', 1, hasSnapshot.isEqualTo(true),
	(_, file) => file.target.showWholeFile());
for (const [side, title, order] of [
	['original', localize2('sessions.changes.originalVersion', 'Original version'), 1],
	['modified', localize2('sessions.changes.modifiedVersion', 'Modified version'), 2],
] as const) {
	registerFileAction(side, title, openInMenu, 'open', order, hasSnapshot.isEqualTo(true), async (accessor, file) => {
		const input = await (file.target.resolveSnapshot?.(side) ?? file.item[side]);
		if (!file.isDisposed) await accessor.get(IEditorService).openEditor(input, { pinned: true });
	});
}
registerFileAction('reveal', isMacintosh ? localize2('sessions.changes.finder', 'Show in Finder') : localize2('sessions.changes.explorer', 'Show in Explorer'),
	fileToolbar, '3_open', 3, canReveal.isEqualTo(true), (accessor, file) => accessor.get(INativeHostService).revealFile(file.live!.fsPath));
