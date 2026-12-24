import { SIDE_CHAT_EDITOR_INPUT_ID } from '../../../workbench/services/sessions/common/chatWorkspace.js';
import { isArtifactEditorInput } from '../../common/artifactEditors.js';
import { isRecord } from '../../../base/common/types.js';
import type { IResourceEditorInput } from '../../../workbench/common/editor.js';
import type { EditorGroupWorkingSet } from '../../../workbench/services/editor/common/editorWorkingSet.js';
import { TerminalEditorInput } from '../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { isSearchEditorInput, SearchEditorID } from '../../../workbench/contrib/searchEditor/browser/constants.js';
import { URI } from '../../../base/common/uri.js';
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

export function serializedTool(entry: EditorGroupWorkingSet['editors'][number]): DesktopEditorTool {
	const tool = toolForType(entry.input.typeId);
	if (tool) return tool;
	if (entry.paneId === SearchEditorID) { return 'search'; }
	const resourceInput = entry.input.value;
	if (entry.input.typeId === 'workbench.editorInput.resource' && isRecord(resourceInput) && typeof resourceInput.resource === 'string'
		&& isSearchEditorInput({ resource: URI.parse(resourceInput.resource), editorId: typeof resourceInput.editorId === 'string' ? resourceInput.editorId : undefined })) {
		return 'search';
	}
	return 'files';
}
