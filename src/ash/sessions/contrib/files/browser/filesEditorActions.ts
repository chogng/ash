import { IsNewChatSessionContext } from '../../../../workbench/contrib/sessions/common/contextkeys.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, type IObservable } from '../../../../base/common/observable.js';
import { localize2, type ILocalizedString } from '../../../../nls.js';
import { MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, RawContextKey, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ActiveEditorContext, EditorAreaVisibleContext, SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { MULTI_DIFF_EDITOR_ID } from '../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorInput.js';
import { NEW_FILE_TAB_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { Menus, SessionActivityBarVisibleContext } from '../../../browser/menus.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import type { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { SessionsConfiguration, type SessionsDetailsPosition } from '../../../common/configuration.js';
import { ChatConversationPageContext, NewSessionHasUsableWorkspaceContext, SessionsEditorToolContext } from '../../../common/contextkeys.js';
import { SessionChangesEditor } from '../../changes/browser/sessionChangesEditor.js';
import { registerEditorAddTabAction } from '../../editor/browser/addTabActions.js';

const editorVisibleContext = new RawContextKey<boolean>('sessions.editorContentVisible', false);
const detailsVisibleContext = new RawContextKey<boolean>('sessions.detailsVisible', false);
const filesVisibleContext = new RawContextKey<boolean>('sessions.filesVisible', false);
const supportedDetailsContext = new RawContextKey<boolean>('sessions.supportedDetails', false);
const filesTool = SessionsEditorToolContext.isEqualTo('files');

export function registerFilesEditorActions(
	editor: EditorParts,
	layout: IAgentWorkbenchLayoutService,
	contextKeys: IContextKeyService,
	configuration: IConfigurationService,
	documentContent: IObservable<boolean>,
	runOperation: (operation: () => Promise<void>) => Promise<void>,
	runCode: (operation: () => Promise<void>) => Promise<void> | false,
	showDocumentEditor: () => Promise<void>,
	openChatFiles: () => Promise<void>,
): IDisposable {
	const codeWhen = SessionsCodeEditorContext.isEqualTo(true);
	const chatTools = ChatConversationPageContext.isEqualTo(true);
	const openFiles = async (argument?: unknown): Promise<void> => {
		await editor.openFiles(editor.resolveAddTabTarget(argument));
		layout.showPart('editor');
	};
	const title = localize2({ bundle: 'ash', key: 'sessions.layout.openFiles' }, 'Files');
	const filesWhen = ContextKeyExpr.or(codeWhen, chatTools)!;
	const disposables = new DisposableStore();
	disposables.add(registerEditorAddTabAction({ id: NEW_FILE_TAB_COMMAND_ID, title, icon: Lxicon.folder }, title, filesWhen, 0, async (_accessor, argument) => {
		const inCode = documentContent.get();
		const mode = inCode ? codeWhen : chatTools;
		if (!contextKeys.contextMatchesRules(mode)) return;
		if (inCode) {
			await runCode(() => openFiles(argument));
		} else {
			await runOperation(async () => {
				if (contextKeys.contextMatchesRules(mode)) await openChatFiles();
			});
		}
	}));
	const editorVisible = editorVisibleContext.bindTo(contextKeys);
	const detailsVisible = detailsVisibleContext.bindTo(contextKeys);
	const fileEditorsVisible = filesVisibleContext.bindTo(contextKeys);
	const supportedDetails = supportedDetailsContext.bindTo(contextKeys);
	const updateContext = (): void =>
		contextKeys.bufferChangeEvents(() => {
			editorVisible.set(documentContent.get() && layout.isPartVisible('editor') &&
				(!editor.filesDetailsVisible || editor.filesPart.isEditorVisible));
			detailsVisible.set(documentContent.get() && layout.isPartVisible('editor') && editor.filesDetailsVisible);
			fileEditorsVisible.set(documentContent.get() && layout.isPartVisible('editor') && editor.fileEditorsVisible);
			supportedDetails.set(documentContent.get());
		});
	disposables.add(
		toDisposable(() => {
			for (const key of [editorVisible, detailsVisible, fileEditorsVisible, supportedDetails]) {
				key.reset();
			}
		}),
	);
	disposables.add(layout.onDidLayoutMainContainer(updateContext));
	disposables.add(editor.onDidChangeEditors(updateContext));
	disposables.add(editor.filesPart.onDidChangeDetailsVisibility(updateContext));
	disposables.add(
		autorun(reader => {
			documentContent.read(reader);
			updateContext();
		}),
	);
	const focus = (): void => {
		if (layout.isPartVisible('editor')) editor.focusDocuments();
		else layout.focus();
	};
	const toggleDetails = async (): Promise<void> => {
		if (!editor.fileEditorsVisible) return openFiles();
		editor.filesPart.toggleDetails();
		if (editor.filesDetailsOpen) layout.showPart('editor');
		focus();
	};
	const run = (operation: () => Promise<void>): Promise<void> | false =>
		runCode(async () => {
			await operation();
			updateContext();
		});
	for (const [id, operation] of [
		['ash.sessions.toggleDetails', toggleDetails],
		['ash.sessions.toggleFiles', async () => {
			if (!layout.isPartVisible('editor') || editor.activeGroup.activeInput?.resource.scheme !== 'ash-sessions-files' || !await editor.toggleFileEditors()) {
				return openFiles();
			}
			if (!editor.documentGroups.some(group => editor.isGroupVisible(group.id))) layout.hidePart('editor');
			layout.focus();
		}],
		['ash.sessions.closeDetails', async () => {
			if (editor.filesDetailsOpen) await toggleDetails();
		}],
		['ash.sessions.hideEditor', async () => {
			editor.filesPart.showDetails();
			layout.showPart('editor');
			editor.filesPart.setEditorVisible(false);
			focus();
		}],
		['ash.sessions.showEditor', showDocumentEditor],
	] as const) {
		disposables.add(CommandsRegistry.register(id, () => run(operation)));
	}
	const editorShown = ContextKeyExpr.and(codeWhen, editorVisibleContext.isEqualTo(true));
	const editorHidden = ContextKeyExpr.and(codeWhen, editorVisibleContext.isEqualTo(false));
	const toggleDetailsCommand = {
		id: 'ash.sessions.toggleDetails',
		title: localize2({ bundle: 'ash', key: 'sessions.layout.toggleDetails' }, 'Toggle File Tree'),
		toggled: detailsVisibleContext.isEqualTo(true),
		precondition: supportedDetailsContext.isEqualTo(true),
	};
	const detailsPosition = contextKeys.createKey<SessionsDetailsPosition>(`config.${SessionsConfiguration.detailsPosition}`, configuration.getValue<SessionsDetailsPosition>(SessionsConfiguration.detailsPosition));
	disposables.add(configuration.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration(SessionsConfiguration.detailsPosition)) detailsPosition.set(configuration.getValue<SessionsDetailsPosition>(SessionsConfiguration.detailsPosition));
	}));
	disposables.add(toDisposable(() => detailsPosition.reset()));
	const positions: readonly [SessionsDetailsPosition, ILocalizedString][] = [
		['top', localize2('sessions.layout.detailsAbove', 'Above Editor')],
		['bottom', localize2('sessions.layout.detailsBelow', 'Below Editor')],
		['left', localize2('workbench.sideBar.location.left', 'Left')],
		['right', localize2('workbench.sideBar.location.right', 'Right')],
		['floating', localize2('sessions.layout.detailsFloating', 'Floating')],
	];
	for (const [order, [position, title]] of positions.entries()) {
		const id = `ash.sessions.detailsPosition.${position}`;
		disposables.add(CommandsRegistry.register(id, () => run(() => configuration.updateValue(SessionsConfiguration.detailsPosition, position))));
		disposables.add(MenusRegistry.appendMenuItem(Menus.DetailsPosition, {
			command: { id, title, toggled: ContextKeyExpr.equals(`config.${SessionsConfiguration.detailsPosition}`, position) },
			group: '2_organize',
			order,
		}));
	}
	const hideEditor = {
		id: 'ash.sessions.hideEditor',
		title: localize2({ bundle: 'ash', key: 'sessions.layout.hideEditor' }, 'Hide editor'),
	};
	const showEditor = {
		id: 'ash.sessions.showEditor',
		title: localize2({ bundle: 'ash', key: 'sessions.layout.showEditor' }, 'Show editor'),
	};
	// Hidden Files groups retain their headers. Keep their menus empty until the area opens.
	const filesHeader = ContextKeyExpr.and(
		filesTool,
		EditorAreaVisibleContext.isEqualTo(true),
		ContextKeyExpr.notEquals(ActiveEditorContext.key, SessionChangesEditor.ID),
		ContextKeyExpr.notEquals(ActiveEditorContext.key, MULTI_DIFF_EDITOR_ID),
	);
	const detailsWhen = ContextKeyExpr.and(codeWhen, filesHeader);
	disposables.add(
		MenusRegistry.appendMenuItems([
			{
				id: Menus.SessionsEditorTitle,
				item: {
					command: { ...toggleDetailsCommand, icon: Lxicon.folders },
					when: detailsWhen,
					group: 'navigation',
					order: 101,
				},
			},
			{
				id: MenuId.AuxiliaryBarTitle,
				item: {
					command: {
						id: 'ash.sessions.closeDetails',
						title: localize2({ bundle: 'ash', key: 'sessions.layout.closeDetails' }, 'Close details'),
						icon: Lxicon.close,
					},
					when: codeWhen,
					group: 'navigation',
					order: 100,
				},
			},
			{
				id: Menus.SessionActivityBar,
				item: {
					command: {
						id: 'ash.sessions.toggleFiles',
						title: localize2({ bundle: 'ash', key: 'sessions.layout.toggleFiles' }, 'Toggle files'),
						icon: Lxicon.folder,
						toggled: filesVisibleContext.isEqualTo(true),
					},
					when: ContextKeyExpr.and(codeWhen, SessionActivityBarVisibleContext.isEqualTo(true), ContextKeyExpr.or(
						IsNewChatSessionContext.isEqualTo(false),
						NewSessionHasUsableWorkspaceContext.isEqualTo(true),
					)),
					group: 'navigation',
					order: 5,
				},
			},
			{
				id: Menus.SessionsEditorTitle,
				item: {
					command: { ...toggleDetailsCommand, icon: Lxicon.folders },
					when: detailsWhen,
					group: '9_layout',
					order: 89,
				},
			},
			{
				id: Menus.SessionsEditorTitle,
				item: {
					submenu: Menus.DetailsPosition,
					title: localize2('sessions.layout.detailsPosition', 'File Tree Position'),
					when: detailsWhen,
					group: '9_layout',
					order: 90,
				},
			},
			{
				id: Menus.SessionsEditorTitle,
				item: {
					command: { ...hideEditor, icon: Lxicon.layoutSidebarRightOff },
					when: ContextKeyExpr.and(editorShown, filesHeader),
					group: '9_layout',
					order: 91,
				},
			},
			{
				id: Menus.SessionsEditorTitle,
				item: {
					command: { ...showEditor, icon: Lxicon.layoutSidebarRight },
					when: ContextKeyExpr.and(editorHidden, filesHeader),
					group: '9_layout',
					order: 91,
				},
			},
		]),
	);
	const codeLayoutCommands = [
		{ command: toggleDetailsCommand, when: codeWhen, order: 1 },
		{ command: hideEditor, when: editorShown, order: 2 },
		{ command: showEditor, when: editorHidden, order: 2 },
	];
	disposables.add(
		MenusRegistry.appendMenuItems(
			codeLayoutCommands.flatMap(item =>
				[MenuId.CommandPalette, MenuId.MenubarViewMenu].map(id => ({
					id,
					item: { ...item, group: '2_code_layout' },
				})),
			),
		),
	);
	updateContext();
	return disposables;
}
