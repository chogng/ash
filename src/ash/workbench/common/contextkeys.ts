import { posix, win32 } from '../../base/common/path.js';
import type { URI } from '../../base/common/uri.js';
import { ContextKeyExpr, RawContextKey, type IContextKeyService } from '../../platform/contextkey/common/contextkey.js';
import type { WorkbenchStateValue } from '../../platform/workspace/common/workspace.js';

export const BannerFocused = new RawContextKey<boolean>('bannerFocused', false);
export const StatusBarFocused = new RawContextKey<boolean>('statusBarFocused', false);

/** Stable host capability for this window, independent of connection state. */
export const AppServerAvailableContext = new RawContextKey<boolean>('appServerAvailable', false);

export const IsPhoneLayoutContext = new RawContextKey<boolean>('sessions.isPhoneLayout', false);
export const IsSessionsWindowContext = new RawContextKey<boolean>('isSessionsWindow', false);

/** Whether the Sessions window is showing Code's document tools. */
export const SessionsCodeEditorContext = new RawContextKey<boolean>('sessions.desktopCode', false);

export const WorkbenchEditorToolsAvailable = ContextKeyExpr.or(ContextKeyExpr.not(IsSessionsWindowContext.key), SessionsCodeEditorContext.isEqualTo(true))!;

/** Whether this title bar belongs to an auxiliary editor window. */
export const IsAuxiliaryWindowContext = new RawContextKey<boolean>('isAuxiliaryWindow', false);

/** Whether this window's editor actions occupy its compact title bar. */
export const IsCompactTitleBarContext = new RawContextKey<boolean>('isCompactTitleBar', false);

/** Operating-system always-on-top state for this title bar's window. */
export const IsWindowAlwaysOnTopContext = new RawContextKey<boolean>('isWindowAlwaysOnTop', false);

/** Kind of workspace currently hosted by the window. */
export const WorkbenchStateContext = new RawContextKey<WorkbenchStateValue>('workbenchState', 'empty');

/** Number of root folders in the current workspace. */
export const WorkspaceFolderCountContext = new RawContextKey<number>('workspaceFolderCount', 0);
export const EnterMultiRootWorkspaceSupportContext = new RawContextKey<boolean>('enterMultiRootWorkspaceSupport', false);

/** Whether this window can open a folder as its workspace. */
export const OpenFolderWorkspaceSupportContext = new RawContextKey<boolean>('openFolderWorkspaceSupport', false);

/** Whether this browser window can access an authorized local directory handle. */
export const BrowserLocalFolderSupportContext = new RawContextKey<boolean>('browserLocalFolderSupport', false);

/** Whether any registered working copy has unsaved changes. */
export const DirtyWorkingCopiesContext = new RawContextKey<boolean>('dirtyWorkingCopies', false);

/** Whether the primary side bar is currently visible. */
export const SideBarVisibleContext = new RawContextKey<boolean>('sideBarVisible', true);

/** Identifier of the active primary side bar container. */
export const ActiveViewletContext = new RawContextKey<string>('activeViewlet', '');

/** Whether the auxiliary side bar is currently visible. */
export const AuxiliaryBarVisibleContext = new RawContextKey<boolean>('auxiliaryBarVisible', true);
/** Whether the auxiliary side bar has a container with active views. */
export const AuxiliaryBarHasActiveViewsContext = new RawContextKey<boolean>('auxiliaryBarHasActiveViews', false);
/** Whether the IDE title bar's right side bar control targets Chat. */
export const TitleBarRightSideBarShowsChatContext = new RawContextKey<boolean>('titleBarRightSideBarShowsChat', false);
export const ChatPartVisibleContext = new RawContextKey<boolean>('chatPartVisible', false);
export const EditorAreaHiddenByChatContext = new RawContextKey<boolean>('editorAreaHiddenByChat', false);

/** Whether the auxiliary side bar temporarily occupies the Workbench content area. */
export const AuxiliaryBarMaximizedContext = new RawContextKey<boolean>('auxiliaryBarMaximized', false);

/** Identifier of the active auxiliary bar container. */
export const ActiveAuxiliaryContext = new RawContextKey<string>('activeAuxiliary', '');

/** Whether the bottom panel is currently visible. */
export const PanelVisibleContext = new RawContextKey<boolean>('panelVisible', true);

/** Whether the bottom panel currently occupies the central editor region. */
export const PanelPositionContext = new RawContextKey<string>('panelPosition', 'bottom');
export const PanelMaximizedContext = new RawContextKey<boolean>('panelMaximized', false);

/** Identifier of the active bottom panel container. */
export const ActivePanelContext = new RawContextKey<string>('activePanel', '');

/** Whether the main editor area is currently visible. */
export const EditorAreaVisibleContext = new RawContextKey<boolean>('editorAreaVisible', true);

/** Identifier of the editor pane active in the current Workbench context. */
export const ActiveEditorContext = new RawContextKey<string>('activeEditor', '');

/** Whether the active editor has unsaved changes. */
export const ActiveEditorDirtyContext = new RawContextKey<boolean>('activeEditorIsDirty', false);

/** Whether the active editor is pinned instead of previewed. */
export const ActiveEditorPinnedContext = new RawContextKey<boolean>('activeEditorIsNotPreview', false);

/** Whether the target editor is fixed at the start of its tab strip. */
export const ActiveEditorStickyContext = new RawContextKey<boolean>('activeEditorIsPinned', false);

/** Scoped to tab labels so tab-only keybindings do not capture editor input. */
export const EditorTabsFocusContext = new RawContextKey<boolean>('editorTabsFocus', false);

/** Whether the active editor is first in its group. */
export const ActiveEditorFirstInGroupContext = new RawContextKey<boolean>('activeEditorIsFirstInGroup', false);

/** Whether the active editor is last in its group. */
export const ActiveEditorLastInGroupContext = new RawContextKey<boolean>('activeEditorIsLastInGroup', false);

/** Whether the active editor input is read-only. */
export const ActiveEditorReadonlyContext = new RawContextKey<boolean>('activeEditorIsReadonly', false);

/** Whether the active editor owns a working copy that can be reverted. */
export const ActiveEditorCanRevertContext = new RawContextKey<boolean>('activeEditorCanRevert', false);

/** Comma-separated editor pane identifiers that can open the active input. */
export const ActiveEditorAvailableEditorIdsContext = new RawContextKey<string>('activeEditorAvailableEditorIds', '');

/** Number of editors in the active editor group. */
export const EditorGroupEditorsCountContext = new RawContextKey<number>('groupEditorsCount', 0);

/** Whether a tab context menu targets multiple selected editors. */
export const MultipleEditorsSelectedInGroupContext = new RawContextKey<boolean>('multipleEditorsSelectedInGroup', false);

/** Whether the active editor group contains no editors. */
export const ActiveEditorGroupEmptyContext = new RawContextKey<boolean>('activeEditorGroupEmpty', false);

/** One-based index of the active editor group, or zero when unavailable. */
export const ActiveEditorGroupIndexContext = new RawContextKey<number>('activeEditorGroupIndex', 0);

/** Whether the active editor group is the last group. */
export const ActiveEditorGroupLastContext = new RawContextKey<boolean>('activeEditorGroupLast', false);

/** Whether more than one editor group is open. */
export const MultipleEditorGroupsContext = new RawContextKey<boolean>('multipleEditorGroups', false);

/** Lock state of the group whose title menu is open. */
export const ActiveEditorGroupLockedContext = new RawContextKey<boolean>('activeEditorGroupLocked', false);
/** Part-local group count; auxiliary windows have their own editor layout. */
export const EditorPartMultipleEditorGroupsContext = new RawContextKey<boolean>('editorPartMultipleEditorGroups', false);
export const EditorPartSupportsGroupSplittingContext = new RawContextKey<boolean>('editorPartSupportsGroupSplitting', false);
/** Whether the containing EditorPart temporarily displays one maximized group. */
export const EditorPartMovableContext = new RawContextKey<boolean>('editorPartMovable', false);
export const EditorPartInPartGridContext = new RawContextKey<boolean>('editorPartInPartGrid', false);
export const EditorPartMaximizedEditorGroupContext = new RawContextKey<boolean>('editorPartMaximizedEditorGroup', false);

/** Whether any Workbench editor is open. */
export const EditorsVisibleContext = new RawContextKey<boolean>('editorIsOpen', false);

/** Whether the modal editor host is visible. */
export const EditorPartModalVisibleContext = new RawContextKey<boolean>('editorPartModalVisible', false);
export const EditorPartModalCanMoveToEditorAreaContext = new RawContextKey<boolean>('editorPartModalCanMoveToEditorArea', true);

/** Identifier of the view that currently owns keyboard focus. */
export const FocusedViewContext = new RawContextKey<string>('focusedView', '');

/** Full URI of the active editor resource. */
export const ResourceContext = new RawContextKey<string | undefined>('resource', undefined);

/** URI scheme of the active editor resource. */
export const ResourceSchemeContext = new RawContextKey<string | undefined>('resourceScheme', undefined);

/** File name of the active editor resource. */
export const ResourceFilenameContext = new RawContextKey<string | undefined>('resourceFilename', undefined);

/** Parent path of the active editor resource. */
export const ResourceDirnameContext = new RawContextKey<string | undefined>('resourceDirname', undefined);

/** Path of the active editor resource. */
export const ResourcePathContext = new RawContextKey<string | undefined>('resourcePath', undefined);

/** Language identifier resolved for the active editor resource. */
export const ResourceLanguageIdContext = new RawContextKey<string | undefined>('resourceLangId', undefined);

/** File extension of the active editor resource. */
export const ResourceExtensionContext = new RawContextKey<string | undefined>('resourceExtname', undefined);

/** Whether an active editor resource is present. */
export const ResourceSetContext = new RawContextKey<boolean | undefined>('resourceSet', undefined);

/** A resource projection for a menu, toolbar or editor scope. Its owner supplies the current language. */
export class StaticResourceContextKey {
	private readonly keys;

	constructor(private readonly context: IContextKeyService) {
		this.keys = {
			resource: ResourceContext.bindTo(context),
			scheme: ResourceSchemeContext.bindTo(context),
			path: ResourcePathContext.bindTo(context),
			filename: ResourceFilenameContext.bindTo(context),
			dirname: ResourceDirnameContext.bindTo(context),
			extension: ResourceExtensionContext.bindTo(context),
			language: ResourceLanguageIdContext.bindTo(context),
			hasResource: ResourceSetContext.bindTo(context),
		};
	}

	set(resource: URI | undefined, languageId?: string): void {
		const path = resource?.scheme === 'file' ? resource.fsPath : resource?.path;
		const paths = resource?.scheme === 'file' && path?.includes('\\') ? win32 : posix;
		const filename = path && paths.basename(path);
		this.context.bufferChangeEvents(() => {
			this.keys.resource.set(resource?.toString());
			this.keys.hasResource.set(!!resource);
			this.keys.scheme.set(resource?.scheme);
			this.keys.path.set(path);
			this.keys.filename.set(filename || undefined);
			this.keys.dirname.set(path ? paths.dirname(path) : undefined);
			this.keys.extension.set(filename ? paths.extname(filename) : undefined);
			this.keys.language.set(languageId);
		});
	}

	reset(): void {
		this.context.bufferChangeEvents(() => {
			for (const key of Object.values(this.keys)) key.reset();
		});
	}
}

/** Returns the context key used to expose one view's visibility. */
export function getVisibleViewContextKey(viewId: string): string {
	if (!viewId.trim()) {
		throw new TypeError('View ID must not be empty');
	}
	return `view.${viewId}.visible`;
}
