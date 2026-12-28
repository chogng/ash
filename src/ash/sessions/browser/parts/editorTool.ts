import { SIDE_CHAT_EDITOR_INPUT_ID } from '../../../workbench/services/sessions/common/chatWorkspace.js';
import { isArtifactEditorInput } from '../../common/artifactEditors.js';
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
