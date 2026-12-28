import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { IsSessionsWindowContext, SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { NEW_UNTITLED_FILE_COMMAND_ID, newUntitledFileTitle } from '../../../../workbench/contrib/files/browser/fileConstants.js';
import { EmptyFileEditorInput, EmptyFileEditorSerializer } from '../../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { EditorInputSerializers } from '../../../../workbench/services/editor/common/editorInputSerializer.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ChatConversationPageContext, EmptyFileEditorFocusedContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { OPEN_SESSION_FILE_COMMAND_ID } from '../../../common/sessionCommands.js';
import { EmptyFileEditor } from './emptyFileEditor.js';
import { ISessionFileSearchService, SessionFileSearchService, sessionFileSearchWhen } from './emptyFileEditorSearch.js';
import './emptyFileEditorAccessibility.js';

registerEditorPane({
	id: EmptyFileEditor.ID,
	get name() { return localize('sessions.files.title', 'Files'); },
	canOpen: input => input instanceof EmptyFileEditorInput ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(EmptyFileEditor),
});

const serializer = new EmptyFileEditorSerializer();
EditorInputSerializers.registerStatic(serializer);
registerSingleton(ISessionFileSearchService, SessionFileSearchService, InstantiationType.Delayed);

const code = SessionsCodeEditorContext.isEqualTo(true);

registerAction2(class SearchSessionFilesAction extends Action2 {
	constructor() {
		super({
			id: OPEN_SESSION_FILE_COMMAND_ID,
			title: localize2('sessions.emptyFileEditor.openFile', 'Search Session Files'),
			icon: Lxicon.searchLarge,
			f1: true,
			precondition: sessionFileSearchWhen,
			menu: [
				{ id: Menus.EmptyFileEditorActions, when: sessionFileSearchWhen, group: 'navigation', order: 0.25 },
				{ id: Menus.EditorAddTab, when: ChatConversationPageContext.isEqualTo(true), group: 'navigation', order: 0.25 },
			],
			keybinding: {
				weight: KeybindingWeight.SessionsContrib,
				primary: Keybinding.single(logicalKey('p', { primaryKey: true })),
				when: EmptyFileEditorFocusedContext.isEqualTo(true),
			},
		});
	}

	override run(accessor: ServicesAccessor, target?: unknown): void {
		const groupId = isRecord(target) && typeof target.groupId === 'number' ? target.groupId : undefined;
		accessor.get(ISessionFileSearchService).show({ groupId });
	}
});

const newFile = {
	command: {
		id: NEW_UNTITLED_FILE_COMMAND_ID,
		title: newUntitledFileTitle(),
		icon: Lxicon.addLarge,
		precondition: code,
	},
	when: code,
	group: 'navigation',
	order: 0.5,
};
MenusRegistry.appendMenuItems([
	{ id: Menus.EmptyFileEditorActions, item: newFile },
	{ id: MenuId.CommandPalette, item: { ...newFile, when: IsSessionsWindowContext.isEqualTo(true) } },
]);
