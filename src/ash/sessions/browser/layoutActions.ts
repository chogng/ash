import { IAgentWindowService } from '../../workbench/services/sessions/common/agentWindowService.js';
import type { ServicesAccessor } from '../../platform/instantiation/common/instantiation.js';
import { localize2 } from '../../nls.js';
import { KeyCode, KeyMod } from '../../base/common/keyCodes.js';
import { KeybindingWeight } from '../../platform/keybinding/common/keybindingsRegistry.js';
import { EditorContextKeys } from '../../editor/common/editorContextKeys.js';
import { TerminalContextKeys } from '../../workbench/contrib/terminal/common/terminalContextKey.js';
import { Lxicon } from '../../base/common/lxicons.js';
import { MenusRegistry, Action2, registerAction2 } from '../../platform/actions/common/actions.js';
import { ChatAIDisabledSettingId } from '../../platform/chat/common/chatSettings.js';
import { ContextKeyExpr, IContextKeyService } from '../../platform/contextkey/common/contextkey.js';
import {
	EditorAreaVisibleContext,
	EditorPartModalVisibleContext,
	SideBarVisibleContext,
	SessionsCodeEditorContext,
	IsSessionsWindowContext,
	IsAuxiliaryWindowContext,
} from '../../workbench/common/contextkeys.js';
import { IAgentWorkbenchLayoutService } from './workbench.js';
import { IEditorPartsService } from '../../workbench/browser/parts/editor/editorParts.js';
import { TOGGLE_SESSION_PART_COMMAND_ID } from '../../workbench/contrib/sessions/common/sessionCommands.js';
import type { EditorParts } from './parts/editorParts.js';
import { Menus } from '../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext, ConversationCoveredContext, SessionsEditorPageCanStartChatContext, SessionsEditorPageHasConversationContext, SessionsPartHiddenContext, SessionsSidePaneAvailable } from '../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { START_ARTIFACT_CHAT_COMMAND_ID } from '../common/sessionCommands.js';

const codeTools = SessionsCodeEditorContext.isEqualTo(true);
const outsideModalEditor = EditorPartModalVisibleContext.isEqualTo(false);
const conversationToggle = ContextKeyExpr.and(SessionsSidePaneAvailable, EditorAreaVisibleContext.isEqualTo(true));
const canStartChat = ContextKeyExpr.and(
	AgentWindowModeContext.isEqualTo('chat'), SessionsEditorPageCanStartChatContext.isEqualTo(true),
	SessionsPartHiddenContext.isEqualTo(true), ContextKeyExpr.not('config.' + ChatAIDisabledSettingId),
);

registerAction2(class ToggleSidebarVisibilityAction extends Action2 {
	constructor() {
		super({
			id: 'ash.sessions.toggleSidebar',
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.KeyB,
				// Editor formatting shortcuts take precedence over window navigation.
				weight: KeybindingWeight.WorkbenchContrib,
				when: ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), outsideModalEditor, ContextKeyExpr.not(TerminalContextKeys.focus.key)),
			},
			title: localize2({ bundle: 'ash', key: 'sessions.navigation.showSidebar' }, 'Show sidebar'),
			icon: Lxicon.layoutSidebarLeftOff,
			toggled: {
				condition: SideBarVisibleContext.isEqualTo(true),
				title: localize2({ bundle: 'ash', key: 'sessions.navigation.hideSidebar' }, 'Hide sidebar'),
				tooltip: localize2({ bundle: 'ash', key: 'sessions.navigation.hideSidebar' }, 'Hide sidebar'),
				icon: Lxicon.layoutSidebarLeft,
			},
			menu: [
				{ id: Menus.TitleBarLeftLayout, group: 'navigation', order: 0 },
				{ id: Menus.TitleBarContext, group: 'navigation', order: 0 },
			],
		});
	}

	override run(accessor: ServicesAccessor): void {
		if (!accessor.get(IContextKeyService).getValue(IsSessionsWindowContext.key)) return;
		accessor.get(IAgentWorkbenchLayoutService).toggleSidebar();
	}
});
registerAction2(class StartArtifactChatAction extends Action2 {
	constructor() {
		super({
			id: START_ARTIFACT_CHAT_COMMAND_ID,
			title: localize2('sessions.artifacts.startChat', 'Chat'),
			icon: Lxicon.chat,
			precondition: canStartChat,
			menu: { id: Menus.TitleBarSidePane, when: canStartChat, group: 'navigation', order: 1 },
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> | undefined {
		if (accessor.get(IContextKeyService).contextMatchesRules(canStartChat)) return accessor.get(IAgentWindowService).setConversationVisible(true);
	}
});
registerAction2(class ToggleSessionPartAction extends Action2 {
	constructor() {
		super({
			id: TOGGLE_SESSION_PART_COMMAND_ID,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Backslash,
				weight: KeybindingWeight.WorkbenchContrib,
				when: ContextKeyExpr.and(conversationToggle, outsideModalEditor, SessionsEditorPageHasConversationContext.isEqualTo(false),
					ContextKeyExpr.not(IsAuxiliaryWindowContext.key), ContextKeyExpr.not(EditorContextKeys.editorTextFocus.key)),
			},
			title: localize2('sessions.layout.maximizeEditor', 'Maximize editor'),
			tooltip: localize2('sessions.layout.expand', 'Expand'),
			icon: Lxicon.maximize,
			toggled: {
				condition: SessionsPartHiddenContext.isEqualTo(true),
				title: localize2('sessions.layout.restoreSplitView', 'Restore split view'),
				tooltip: localize2('sessions.layout.collapse', 'Collapse'),
				icon: Lxicon.minimize,
			},
			menu: {
				id: Menus.TitleBarSidePane,
				when: ContextKeyExpr.and(conversationToggle, SessionsEditorPageHasConversationContext.isEqualTo(true)),
				group: 'navigation', order: 1,
			},
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> | undefined {
		const contextKeys = accessor.get(IContextKeyService);
		if (!contextKeys.getValue(IsSessionsWindowContext.key)) return;
		const layout = accessor.get(IAgentWorkbenchLayoutService);
		if (!layout.isPartVisible('editor') || !contextKeys.contextMatchesRules(SessionsSidePaneAvailable)) return;
		return accessor.get(IAgentWindowService).setConversationVisible(!layout.isPartAvailable('sessions'), { preserveFocus: true });
	}
});
registerAction2(class CloseEditorPartAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.closeEditorPart',
			title: localize2('sessions.layout.closeEditor', 'Close editor'),
			tooltip: localize2('sessions.layout.closeEditorTooltip', 'Close'),
			icon: Lxicon.layoutSidebarRightOff,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> | undefined {
		const contextKeys = accessor.get(IContextKeyService);
		if (!contextKeys.getValue(IsSessionsWindowContext.key) || !contextKeys.getValue(SessionsEditorPageHasConversationContext.key)) return;
		const layout = accessor.get(IAgentWorkbenchLayoutService);
		const editor = accessor.get(IEditorPartsService) as EditorParts;
		if (!editor.mainPart.hasProductPage || !layout.isPartVisible('editor')) return;
		return accessor.get(IAgentWindowService).setConversationVisible(true, { hideEditor: true });
	}
});
registerAction2(class ShowConversationAction extends Action2 {
	constructor() {
		super({
			id: 'ash.sessions.showConversation',
			title: localize2({ bundle: 'ash', key: 'sessions.layout.showConversation' }, 'Show main chat'),
			icon: Lxicon.chat,
			f1: true,
			precondition: ConversationCoveredContext.isEqualTo(true),
			menu: { id: Menus.TitleBarRightLayout, when: ConversationCoveredContext.isEqualTo(true), group: 'navigation', order: 0 },
		});
	}

	override run(accessor: ServicesAccessor): void {
		const contextKeys = accessor.get(IContextKeyService);
		if (contextKeys.getValue(IsSessionsWindowContext.key) && contextKeys.getValue(ConversationCoveredContext.key)) {
			accessor.get(IAgentWorkbenchLayoutService).showPart('sessions');
		}
	}
});
MenusRegistry.appendMenuItem(Menus.EditorAddTab, {
	// Keep this entry disabled until a simulator host can open and own its view.
	command: {
		id: 'ash.sessions.openIOSSimulator',
		title: localize2({ bundle: 'ash', key: 'sessions.layout.iosSimulator' }, 'iOS Simulator'),
		icon: Lxicon.deviceMobile,
		precondition: ContextKeyExpr.false(),
	},
	when: codeTools,
	group: 'navigation',
	order: 5,
});
