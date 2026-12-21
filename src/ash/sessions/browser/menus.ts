import { isMacintosh } from '../../base/common/platform.js';
import { MenuId } from '../../platform/actions/common/actions.js';
import { RawContextKey } from '../../platform/contextkey/common/contextkey.js';

export const menuDeleteKey = isMacintosh ? 'Backspace' : 'Delete';

export const Menus = {
	ActivityBar: new MenuId('SessionsActivityBar'),
	ActivityBarItemToolbar: new MenuId('SessionsActivityBarItemToolbar'),
	ActivityBarContext: new MenuId('SessionsActivityBarContext'),
	SessionActivityBar: new MenuId('SessionActivityBar'),
	SessionActivityBarContext: new MenuId('SessionActivityBarContext'),
	ScheduledNewTask: new MenuId('ScheduledNewTask'),
	CustomViewCanvas: new MenuId('CustomViewCanvas'),
	SidebarBotContext: new MenuId('SidebarBotContext'),
	SidebarChatSessionContext: new MenuId('SidebarChatSessionContext'),
	SidebarCodeSessionContext: new MenuId('SidebarCodeSessionContext'),
	ProjectSort: new MenuId('ProjectSort'),
	ProjectItemToolbar: new MenuId('ProjectItemToolbar'),
	ProjectCardContext: new MenuId('ProjectCardContext'),
	ProjectTitleContext: new MenuId('ProjectTitleContext'),
	SidebarChatProjectContext: new MenuId('SidebarChatProjectContext'),
	ProjectFileContext: new MenuId('ProjectFileContext'),
	SidebarCodeProjectContext: new MenuId('SidebarCodeProjectContext'),
	SymphonyProjectContext: new MenuId('SymphonyProjectContext'),
	SymphonyProjectRowToolbar: new MenuId('SymphonyProjectRowToolbar'),
	SymphonyProjectsToolbar: new MenuId('SymphonyProjectsToolbar'),
	SymphonyProjectSort: new MenuId('SymphonyProjectSort'),
	SessionSectionToolbar: new MenuId('SessionSectionToolbar'),
	SidebarTitle: new MenuId('SessionsSidebarTitle'),
	SidebarFooter: new MenuId('SessionsSidebarFooter'),
	AccountMenu: new MenuId('SessionsAccountMenu'),
	AccountHelp: new MenuId('SessionsAccountHelp'),
	SessionsViewFilter: new MenuId('SessionsViewPaneFilterSubMenu'),
	NewSessionChatInputToolbar: new MenuId('NewSessionChatInputToolbar'),
	ArtifactToolbar: new MenuId('ArtifactToolbar'),
	ArtifactContext: new MenuId('ArtifactContext'),
	AddArtifactToChat: new MenuId('SessionsAddArtifactToChat'),
	NewArtifact: new MenuId('SessionsNewArtifact'),
	ArtifactTitleBar: new MenuId('ArtifactTitleBar'),
	MenubarMainMenu: new MenuId('SessionsMenubarMainMenu'),
	MenubarFileMenu: new MenuId('SessionsMenubarFileMenu'),
	TitleBarLeftLayout: new MenuId('SessionsTitleBarLeftLayout'),
	TitleBarContext: new MenuId('SessionsTitleBarContext'),
	CommandCenter: new MenuId('SessionsCommandCenter'),
	TitleBarCenterLeft: new MenuId('SessionsTitleBarCenterLeft'),
	TitleBarRightLayout: new MenuId('SessionsTitleBarRightLayout'),
	TitleBarSidePane: new MenuId('SessionsTitleBarSidePane'),
	SessionTitleBar: new MenuId('SessionsSessionTitleBar'),
	EditorPartLayout: new MenuId('SessionsEditorPartLayout'),
	EmptyFileEditorActions: new MenuId('SessionsEmptyFileEditorActions'),
	EditorAddTab: new MenuId('SessionsEditorTabsBarAddTab'),
	SessionsEditorHeaderPrimary: new MenuId('SessionsEditorHeaderPrimary'),
	SessionsEditorHeaderLayout: new MenuId('SessionsEditorHeaderLayout'),
	DetailsToggle: new MenuId('SessionsDetailsToggle'),
	SessionsChangesScope: new MenuId('SessionsChangesScope'),
	SessionsTerminalSplit: new MenuId('SessionsTerminalSplit'),
	SessionsEditorTitle: new MenuId('SessionsEditorTitle'),
	SessionsEditorTabsBarAddTabCanvas: new MenuId('SessionsEditorTabsBarAddTabCanvas'),
} as const;


export const SessionActivityBarVisibleContext = new RawContextKey<boolean>('sessions.sessionActivityBarVisible', false);
export const EditorHasMultipleToolsContext = new RawContextKey<boolean>('sessions.editorHasMultipleTools', false);
