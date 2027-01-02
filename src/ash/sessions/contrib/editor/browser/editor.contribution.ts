import '../../../../workbench/browser/parts/partGrid/partGridActions.js';
import { NewSearchTabAction } from './addTabActions.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { runWithBufferedEvents } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { URI } from '../../../../base/common/uri.js';
import { Schemas } from '../../../../base/common/network.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuRegistry, MenuId, isIMenuItem, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { IEditorGroupViewOptions } from '../../../../workbench/browser/parts/editor/editor.js';
import { TOGGLE_MAXIMIZE_EDITOR_GROUP } from '../../../../workbench/browser/parts/editor/editorCommands.js';
import { resolveCommandsContext } from '../../../../workbench/browser/parts/editor/editorCommandsContext.js';
import { EmptyEditorGroupAddTab } from '../../../../workbench/browser/parts/sessions/emptyEditorGroupAddTab.js';
import { EditorAreaVisibleContext, EditorPartMaximizedEditorGroupContext, EditorPartModalCanMoveToEditorAreaContext, EditorPartModalVisibleContext, EditorPartMultipleEditorGroupsContext, IsSessionsWindowContext, ResourceSchemeContext, SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { IChatAttachmentResolveService } from '../../../../workbench/contrib/chat/browser/attachments/chatAttachmentResolveService.js';
import { registerWorkbenchContribution2, WorkbenchPhase, type IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { IEditorGroupsService } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { TOGGLE_SESSION_PART_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { ArtifactKindContext, SessionsEditorPageHasConversationContext, SessionsPartHiddenContext, SessionsSidePaneAvailable } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import type { SessionsGridContent } from '../../../../workbench/contrib/sessions/browser/parts/sessionsGridContent.js';
import { SessionsCategories } from '../../../../workbench/contrib/sessions/common/categories.js';

registerAction2(NewSearchTabAction);

// Each tab row owns one maximize slot. A single group expands the whole panel.
const restorePanel = localize2('sessions.layout.restoreSidePane', 'Restore Side Panel Size');
const restoreGroup = localize2('sessions.layout.restoreGroup', 'Restore group');
MenuRegistry.appendMenuItem(Menus.SessionsEditorHeaderLayout, {
	command: {
		id: TOGGLE_SESSION_PART_COMMAND_ID,
		title: localize2('sessions.layout.maximizeSidePane', 'Maximize Side Panel'),
		icon: Lxicon.maximize,
		toggled: { condition: SessionsPartHiddenContext.isEqualTo(true), title: restorePanel, tooltip: restorePanel, icon: Lxicon.minimize },
	},
	when: ContextKeyExpr.and(SessionsSidePaneAvailable, EditorAreaVisibleContext.isEqualTo(true),
		SessionsEditorPageHasConversationContext.isEqualTo(false), EditorPartMultipleEditorGroupsContext.isEqualTo(false)),
	group: 'navigation', order: 1,
});
MenuRegistry.appendMenuItem(Menus.SessionsEditorHeaderLayout, {
	command: {
		id: TOGGLE_MAXIMIZE_EDITOR_GROUP,
		title: localize2('sessions.layout.maximizeGroup', 'Maximize group'),
		icon: Lxicon.maximize,
		toggled: { condition: EditorPartMaximizedEditorGroupContext.isEqualTo(true), title: restoreGroup, tooltip: restoreGroup, icon: Lxicon.minimize },
	},
	when: ContextKeyExpr.and(SessionsCodeEditorContext.isEqualTo(true), EditorPartMultipleEditorGroupsContext.isEqualTo(true)),
	group: 'navigation', order: 1,
});

export const createSessionsEditorEmptyState: NonNullable<IEditorGroupViewOptions['createEmptyState']> =
	(context, instantiation) => instantiation.createInstance(EmptyEditorGroupAddTab, context, Menus.EditorAddTab);

// Sessions supplies its own navigation and editor-specific split actions.
const editorTitleCommandsHandledBySessions = new Set([
	'multiDiffEditor.goToPreviousChange',
	'multiDiffEditor.goToNextChange',
	'workbench.action.splitEditor',
]);

/** Projects shared Workbench and extension editor-title placements into the Agent Window. */
export class EditorTitleMenuBridgeContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.sessions.editorTitleMenuBridge';

	constructor() {
		super();
		const projection = this._register(new MutableDisposable());
		const update = (): void => runWithBufferedEvents(() => {
			const items = MenuRegistry.getMenuItems(MenuId.EditorTitle)
				.filter(item => !isIMenuItem(item) || !editorTitleCommandsHandledBySessions.has(item.command.id));
			// Projected Workbench commands expect a group argument. Document commands use the pane's target.
			projection.value = MenuRegistry.appendMenuItems(items.map(item => ({
				id: Menus.SessionsEditorTitle,
				item: { ...item, when: ContextKeyExpr.and(ContextKeyExpr.not(ArtifactKindContext.key), item.when) },
			})));
		});
		this._register(MenuRegistry.onDidChangeMenu(event => {
			if (event.has(MenuId.EditorTitle)) update();
		}));
		update();
	}
}

registerWorkbenchContribution2(EditorTitleMenuBridgeContribution.ID, EditorTitleMenuBridgeContribution, WorkbenchPhase.BlockStartup);

/** Binds modal editor actions to the current Code entry. */
export function registerSessionsModalEditorActions(editor: EditorParts, isDocumentContent: () => boolean): IDisposable {
	const disposables = new DisposableStore();
	const codeWhen = SessionsCodeEditorContext.isEqualTo(true);
	const modalVisible = EditorPartModalVisibleContext.isEqualTo(true);
	const modalToEditor = ContextKeyExpr.and(codeWhen, modalVisible, EditorPartModalCanMoveToEditorAreaContext.isEqualTo(true));
	disposables.add(registerAction2(class OpenModalEditorInEditorAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.agentSessions.openModalEditorInEditor',
				title: localize2({ bundle: 'ash.workbench', key: 'sessions.editor.openModalInEditor' }, 'Open in Editor Area'),
				icon: Lxicon.linkExternal,
				precondition: modalToEditor,
				menu: { id: MenuId.ModalEditorTitle, group: 'navigation', order: 98, when: modalToEditor },
			});
		}
		override async run(): Promise<void> {
			if (isDocumentContent()) await editor.moveModalEditorToMain();
		}
	}));
	const openInModal = ContextKeyExpr.and(codeWhen, EditorPartModalVisibleContext.isEqualTo(false),
		ContextKeyExpr.or(...[Schemas.file, Schemas.ashRemote, Schemas.untitled, 'ash-session-changes'].map(scheme => ResourceSchemeContext.isEqualTo(scheme))));
	disposables.add(registerAction2(class OpenActiveEditorInModalAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.agentSessions.openEditorInModal',
				title: localize2({ bundle: 'ash.workbench', key: 'sessions.editor.openInModal' }, 'Open in Modal Editor'),
				f1: true,
				precondition: openInModal,
			});
		}
		override async run(): Promise<void> {
			if (isDocumentContent()) await editor.openActiveEditorInModal();
		}
	}));
	return disposables;
}

/** Adds the selected editor contents to the draft that was active when invoked. */
export function registerAddFileAsContextAction(sessions: Pick<SessionsGridContent, 'acquireContext'>) {
	const schemes: ReadonlySet<string> = new Set([Schemas.file, Schemas.ashRemote, Schemas.untitled]);
	const when = ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), ContextKeyExpr.notEquals('config.chat.disableAIFeatures', true),
		ContextKeyExpr.or(...Array.from(schemes, scheme => ResourceSchemeContext.isEqualTo(scheme))));
	return registerAction2(class AddFileAsContextAction extends Action2 {
		constructor() {
			super({
				id: 'workbench.action.agentSessions.addFileAsContext',
				title: localize2({ bundle: 'ash.workbench', key: 'sessions.editor.addFileAsContext' }, 'Add File as Context'),
				category: SessionsCategories.Sessions,
				icon: Lxicon.paperclip,
				f1: true,
				precondition: when,
				menu: [
					{ id: Menus.SessionsEditorTitle, when, group: 'navigation', order: 100 },
					{ id: MenuId.EditorTitleContext, when, group: 'z_chat' },
				],
			});
		}

		override async run(accessor: ServicesAccessor, ...args: readonly unknown[]): Promise<void> {
			const inputs = args[0] instanceof URI
				? (schemes.has(args[0].scheme) ? [{ resource: args[0] }] : [])
				: resolveCommandsContext(args, accessor.get(IEditorGroupsService)).groupedEditors
					.flatMap(({ editors }) => editors).filter(input => schemes.has(input.resource.scheme));
			if (!inputs.length) return;
			const resolver = accessor.get(IChatAttachmentResolveService);
			const accepted = await sessions.acquireContext(async signal => {
				const attachments = await Promise.all(inputs.map(input => resolver.resolveEditorAttachContext(input, signal)));
				return attachments.filter(attachment => attachment !== undefined);
			}).catch(error => {
				if (!isCancellationError(error)) throw error;
				return [];
			});
			if (accepted.length) status(localize({ bundle: 'ash.workbench', key: 'sessions.editor.filesAttached' }, 'Added {0} file(s) to the session draft.', accepted.length));
		}
	});
}
