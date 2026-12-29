import { SIDE_CHAT_EDITOR_INPUT_ID } from '../../../workbench/services/sessions/common/chatWorkspace.js';
import { isArtifactEditorInput, libraryAssetScheme } from '../../common/artifactEditors.js';
import { EmptyFileEditorInput } from '../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import type { IResourceEditorInput } from '../../../workbench/common/editor.js';
import { TerminalEditorInput } from '../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { isSearchEditorInput } from '../../../workbench/contrib/searchEditor/browser/constants.js';
import { BrowserViewUri } from '../../../platform/browserView/common/browserViewUri.js';
import type { DesktopEditorTool } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';

function toolForType(typeId: unknown): DesktopEditorTool | undefined {
	if (typeId === SIDE_CHAT_EDITOR_INPUT_ID) return 'chat';
	if (typeId === TerminalEditorInput.ID) return 'terminal';
	if (typeId === 'workbench.editorInput.browser') return 'browser';
	return undefined;
}

export function editorTool(input: IResourceEditorInput): DesktopEditorTool {
	const tool = 'typeId' in input && toolForType(input.typeId);
	if (tool) return tool;
	if (input.resource.scheme === BrowserViewUri.scheme) { return 'browser'; }
	if (isSearchEditorInput(input)) { return 'search'; }
	if (isArtifactEditorInput(input)) { return 'artifacts'; }
	return 'files';
}

/** Tools declare which commands they need. The window decides where the rows fit. */
export function editorToolHeader(input: IResourceEditorInput | undefined, isCode: () => boolean): 'toolbar' | 'withTabs' | 'hidden' {
	if (!input || input.resource.scheme === libraryAssetScheme || (input instanceof EmptyFileEditorInput && !isCode())) return 'hidden';
	return input instanceof TerminalEditorInput ? 'withTabs' : 'toolbar';
}

/** Changes contributes its own list instead of sharing the workspace file tree. */
export function usesWorkspaceFileTree(input: IResourceEditorInput): boolean {
	return editorTool(input) === 'files' && input.resource.scheme !== 'ash-session-changes';
}
