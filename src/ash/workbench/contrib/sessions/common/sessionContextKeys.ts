import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { SessionsCodeEditorContext } from '../../../common/contextkeys.js';
import type { ChatCreationKind } from '../../../services/sessions/common/session.js';
import type { AgentWindowMode } from '../../../services/sessions/common/agentWindowService.js';

/** The artifact owning a toolbar or context menu, scoped to its editor rather than global focus. */
export const ArtifactKindContext = new RawContextKey<ChatCreationKind | undefined>('sessions.artifacts.kind', undefined);

/** The desktop window's fixed role, or the active role in an embedded Workbench. */
export const AgentWindowModeContext = new RawContextKey<AgentWindowMode>('sessions.agentWindowMode', 'chat');

export const SessionsSettingsVisibleContext = new RawContextKey<boolean>('sessionsSettingsVisible', false);
export const SessionsEntryDetailsContext = new RawContextKey<string | undefined>('sessions.entryDetails', undefined);
/** The active product editor entry supports a conversation beside it. */
export const SessionsEditorPageHasConversationContext = new RawContextKey<boolean>('sessions.editorPageHasConversation', false);
export const SessionsPartHiddenContext = new RawContextKey<boolean>('sessions.sessionPartHidden', false);
export const ConversationCoveredContext = new RawContextKey<boolean>('sessions.conversationCovered', false);

export const DiscussionsPageContext = new RawContextKey<boolean>('sessions.activity.discussionsSelected', false);
/** The Code conversation page is active. Other pages can use Code window mode. */
export const CodeConversationPageContext = new RawContextKey<boolean>('sessions.activity.codeSelected', false);
export const ChatConversationPageContext = new RawContextKey<boolean>('sessions.chatConversationPage', false);
/** The window can toggle the editor even when its tab strip is hidden. */
export const SessionsSidePaneAvailable = ContextKeyExpr.or(
	ChatConversationPageContext.isEqualTo(true),
	SessionsCodeEditorContext.isEqualTo(true),
	SessionsEditorPageHasConversationContext.isEqualTo(true),
)!;
/** The ordinary Chat page owns the Activity Bar selection for both saved conversations and drafts. */
export const ChatNavigationSelectedContext = new RawContextKey<boolean>('sessions.activity.chatNavigationSelected', false);
export const SessionsListFocusContext = new RawContextKey<boolean>('sessions.listFocus', false);
export const SessionsSidebarFocusContext = new RawContextKey<boolean>('sessions.sidebarFocus', false);
export const SessionsSidebarCustomizationContext = new RawContextKey<boolean>('sessions.sidebarCustomization', false);
export const EmptyFileEditorFocusedContext = new RawContextKey<boolean>('emptyFileEditorFocused', false);
export const SessionBrowserTabsAvailableContext = new RawContextKey<boolean>('sessions.browserTabsAvailable', false);

/** The navigation action whose context menu is being resolved. */
export const ActivityBarItemContext = new RawContextKey<string>('sessions.activityBar.actionId', '');


/** Capabilities of the session or chat targeted by a menu. */
export const SessionsMenuActiveConversationContext = new RawContextKey<boolean>('sessions.menu.activeConversation', false);
export const SessionsMenuDraftContext = new RawContextKey<boolean>('sessions.menu.draft', false);
export const SessionsMenuConversationPinnedContext = new RawContextKey<boolean>('sessions.menu.conversationPinned', false);
export const SessionsMenuCanSetFolderContext = new RawContextKey<boolean>('sessions.menu.canSetFolder', false);
export const SessionsMenuCanClearFolderContext = new RawContextKey<boolean>('sessions.menu.canClearFolder', false);
export const SessionsMenuWorkspaceIdleContext = new RawContextKey<boolean>('sessions.menu.workspaceIdle', false);
export const CanContinueInPrimaryFolderContext = new RawContextKey<boolean>('sessions.menu.canContinueInPrimaryFolder', false);
export const SessionsMenuCanMoveConversationContext = new RawContextKey<boolean>('sessions.menu.canMoveConversation', false);

export const desktopEditorTools = ['files', 'browser', 'terminal', 'chat', 'search', 'artifacts'] as const;
export type DesktopEditorTool = typeof desktopEditorTools[number];

export const SessionsEditorToolContext = new RawContextKey<DesktopEditorTool | undefined>('sessions.editorTool', undefined);

/** The active draft has selected a workspace and the window has a folder it can use. */
export const NewSessionHasUsableWorkspaceContext = new RawContextKey<boolean>('sessions.newSessionHasUsableWorkspace', false);
