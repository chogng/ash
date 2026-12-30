import type { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { EditorResourceAccessor, SideBySideEditor } from '../../../../common/editor.js';
import type { IEditorService } from '../../../../services/editor/common/editorService.js';
import { selectionFromResource, type SessionExecutionTarget } from '../../../../services/sessions/common/workspaceSelection.js';

/** Resolve the primary editor's folder at draft creation. Existing drafts keep their chosen folder. */
export function getEditorWindowComposerTarget(workspace: IWorkspaceContextService, editors: IEditorService): SessionExecutionTarget | undefined {
	const resource = EditorResourceAccessor.getOriginalUri(editors.activeEditor, { supportSideBySide: SideBySideEditor.PRIMARY });
	const folder = (resource && workspace.getWorkspaceFolder(resource)) ?? workspace.getWorkspace().folders[0];
	return folder && selectionFromResource(folder.uri);
}
