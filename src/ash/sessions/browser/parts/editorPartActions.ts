import { DisposableStore, type IDisposable } from '../../../base/common/lifecycle.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import type { IObservable } from '../../../base/common/observable.js';
import { isRecord } from '../../../base/common/types.js';
import { localize2 } from '../../../nls.js';
import { MenusRegistry } from '../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../platform/commands/common/commands.js';
import { ContextKeyExpr, type IContextKeyService } from '../../../platform/contextkey/common/contextkey.js';
import { SessionsCodeEditorContext } from '../../../workbench/common/contextkeys.js';
import { EditorInputCapabilities } from '../../../workbench/common/editor.js';
import { DockedEditorInput } from '../../../workbench/browser/parts/editor/dockedEditorInput.js';
import type { IEditorGroupView } from '../../../workbench/browser/parts/editor/editor.js';
import type { IEditorService } from '../../../workbench/services/editor/common/editorService.js';
import { ChatConversationPageContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { EditorHasMultipleToolsContext, Menus } from '../../../workbench/contrib/sessions/browser/menus.js';
import type { IAgentWorkbenchLayoutService } from '../workbench.js';
import type { EditorParts } from './editorParts.js';

export function registerHideEditorToolAction(
	editor: EditorParts,
	layout: IAgentWorkbenchLayoutService,
	contextKeys: IContextKeyService,
	documentContent: IObservable<boolean>,
	runOperation: (operation: () => Promise<void>) => Promise<void>,
): IDisposable {
	const disposables = new DisposableStore();
	const hideToolId = 'ash.sessions.hideTool';
	const chatTools = ChatConversationPageContext.isEqualTo(true);
	const codeWhen = SessionsCodeEditorContext.isEqualTo(true);
	const multipleTools = EditorHasMultipleToolsContext.isEqualTo(true);
	const hideToolWhen = ContextKeyExpr.and(ContextKeyExpr.or(codeWhen, chatTools), multipleTools);
	disposables.add(CommandsRegistry.register(hideToolId, (_accessor, arg) => {
		const code = documentContent.get();
		if (!code && !contextKeys.contextMatchesRules(hideToolWhen)) return;
		const groupId = isRecord(arg) && typeof arg.groupId === 'number' ? arg.groupId : editor.activeGroup.id;
		return runOperation(async () => {
			if (documentContent.get() !== code || !layout.isPartVisible('editor')) return;
			if (!editor.mainWindowGroups.some(group => group.id === groupId) || !editor.isGroupVisible(groupId)) return;
			if (code) {
				if (!editor.documentGroups.some(group => group.id === groupId)) return;
			} else if (!contextKeys.contextMatchesRules(hideToolWhen) || !editor.isWorkingSetGroup(groupId)) {
				return;
			}
			editor.hideTool(groupId);
			if (editor.mainWindowGroups.every(group => !editor.isGroupVisible(group.id))) layout.hidePart('editor');
		});
	}));
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorHeaderLayout, {
		command: { id: hideToolId, title: localize2('sessions.layout.hideTool', 'Hide tool'), icon: Lxicon.closeLarge },
		when: hideToolWhen, group: 'navigation', order: 3,
	}));
	return disposables;
}

/** Reveal Code's tab area and keep focus with the requested editor. */
export async function showDocumentEditor(editor: EditorParts, layout: IAgentWorkbenchLayoutService, reconcile: () => Promise<void>): Promise<void> {
	layout.showPart('editor');
	if (editor.showDocumentEditors()) await reconcile();
	if (!editor.isDisposed) editor.focus();
}

export async function refreshDockedEditors(
	editors: IEditorService,
	groups: readonly IEditorGroupView[],
	isCurrent: (group: IEditorGroupView) => boolean,
): Promise<void> {
	for (const group of groups) {
		if (!isCurrent(group)) return;
		for (const input of group.inputs) {
			if (!(input instanceof DockedEditorInput)) continue;
			input.capabilities = EditorInputCapabilities.None;
			await editors.openEditor(input, { pinned: true, preserveFocus: true, inactive: true }, { groupId: group.id });
			if (!isCurrent(group)) return;
		}
	}
}
