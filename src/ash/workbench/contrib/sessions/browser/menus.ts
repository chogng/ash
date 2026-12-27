import { isMacintosh } from '../../../../base/common/platform.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

export const menuDeleteKey = isMacintosh ? 'Backspace' : 'Delete';

export const Menus = {
	AgentsChangesToolbar: new MenuId('AgentsChangesToolbar'),
	ChangesOperationsDropdown: new MenuId('SessionsChangesOperationsDropdown'),
	EmptyChangesActions: new MenuId('SessionsEmptyChangesActions'),
	ActivityBar: new MenuId('SessionsActivityBar'),
	ActivityBarItemToolbar: new MenuId('SessionsActivityBarItemToolbar'),
	ActivityBarContext: new MenuId('SessionsActivityBarContext'),
	SessionActivityBar: new MenuId('SessionActivityBar'),
	SessionActivityBarContext: new MenuId('SessionActivityBarContext'),
	SessionActivityBarPosition: new MenuId('SessionActivityBarPosition'),
	ScheduledNewTask: new MenuId('ScheduledNewTask'),
	CustomViewCanvas: new MenuId('CustomViewCanvas'),
	SidebarBotContext: new MenuId('SidebarBotContext'),
	SidebarChatSessionContext: new MenuId('SidebarChatSessionContext'),
	SidebarCodeSessionContext: new MenuId('SidebarCodeSessionContext'),
	ProjectCatalogToolbar: new MenuId('ProjectCatalogToolbar'),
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
	/** Fixed editor actions below the artifact tabs. */
	ArtifactEditorToolbar: new MenuId('ArtifactEditorToolbar'),
	/** Editing tools floating over the artifact content. */
	ArtifactFloatingToolbar: new MenuId('ArtifactFloatingToolbar'),
	ArtifactContext: new MenuId('ArtifactContext'),
	ArtifactCatalogToolbar: new MenuId('ArtifactCatalogToolbar'),
	ArtifactCatalogLayout: new MenuId('ArtifactCatalogLayout'),
	ArtifactCardToolbar: new MenuId('ArtifactCardToolbar'),
	ArtifactCardContext: new MenuId('ArtifactCardContext'),
	ArtifactCardMoveTo: new MenuId('ArtifactCardMoveTo'),
	AddArtifactToChat: new MenuId('SessionsAddArtifactToChat'),
	NewArtifact: new MenuId('SessionsNewArtifact'),
	MenubarMainMenu: new MenuId('SessionsMenubarMainMenu'),
	MenubarFileMenu: new MenuId('SessionsMenubarFileMenu'),
	TitleBarLeftLayout: new MenuId('SessionsTitleBarLeftLayout'),
	TitleBarContext: new MenuId('SessionsTitleBarContext'),
	CommandCenter: new MenuId('SessionsCommandCenter'),
	TitleBarCenterLeft: new MenuId('SessionsTitleBarCenterLeft'),
	TitleBarRightLayout: new MenuId('SessionsTitleBarRightLayout'),
	TitleBarSidePane: new MenuId('SessionsTitleBarSidePane'),
	SessionTitleBar: new MenuId('SessionsSessionTitleBar'),
	EmptyFileEditorActions: new MenuId('SessionsEmptyFileEditorActions'),
	EditorAddTab: new MenuId('SessionsEditorTabsBarAddTab'),
	SessionsEditorHeaderPrimary: new MenuId('SessionsEditorHeaderPrimary'),
	SessionsEditorHeaderLayout: new MenuId('SessionsEditorHeaderLayout'),
	DetailsPosition: new MenuId('SessionsDetailsPosition'),
	SessionsTerminalSplit: new MenuId('SessionsTerminalSplit'),
	SessionsEditorTitle: new MenuId('SessionsEditorTitle'),
	SessionsEditorTabsBarAddTabCanvas: new MenuId('SessionsEditorTabsBarAddTabCanvas'),
} as const;


export const SessionActivityBarVisibleContext = new RawContextKey<boolean>('sessions.sessionActivityBarVisible', false);
export const EditorHasMultipleToolsContext = new RawContextKey<boolean>('sessions.editorHasMultipleTools', false);
