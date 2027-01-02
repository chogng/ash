import { URI } from '../../../../base/common/uri.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Schemas } from '../../../../base/common/network.js';
import { isWindows } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { getRemoteWorkspacePath, isRemoteResource } from '../../../../platform/remote/common/remote.js';
import { IWorkspaceContextService, workspaceRelativePath } from '../../../../platform/workspace/common/workspace.js';
import { type EditorOpenOptions, IEditorService } from '../../../services/editor/common/editorService.js';
import { type IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IUntitledTextEditorService } from '../../../services/untitled/common/untitledTextEditorService.js';
import { UntitledTextEditorInput } from '../../../services/untitled/common/untitledTextEditorInput.js';
import { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import { CODE_EDITOR_ID } from '../../../browser/parts/editor/textResourceEditor.js';
import { resolveCommandsContext } from '../../../browser/parts/editor/editorCommandsContext.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { IExplorerService } from './files.js';
import { VIEW_ID } from '../common/files.js';
import { EditorResourceAccessor, SideBySideEditor } from '../../../common/editor.js';
import { extractSelection } from '../../../../platform/opener/common/opener.js';

export async function openUntitledTextEditor(accessor: ServicesAccessor, group?: IEditorGroup, options: EditorOpenOptions & { readonly languageId?: string; } = {}): Promise<void> {
	const editors = accessor.get(IEditorService);
	const untitledEditors = accessor.get(IUntitledTextEditorService);
	const { languageId, preferredEditorId, ...openOptions } = options;
	const part = preferredEditorId && preferredEditorId !== CODE_EDITOR_ID ? accessor.get(IEditorPart) : undefined;
	const untitled = await untitledEditors.resolve({ languageId });
	try {
		const input = new UntitledTextEditorInput(untitled);
		const editorId = part && !part.getEditorPaneChoices(input).some(pane => pane.id === preferredEditorId) ? CODE_EDITOR_ID : preferredEditorId;
		await editors.openEditor(input, { ...openOptions, ignoreError: true, preferredEditorId: editorId }, group && { groupId: group.id });
	} catch (error) {
		untitledEditors.discardIfUnattached(untitled);
		if (!isCancellationError(error)) throw error;
	}
}

export async function copyFilePath(accessor: ServicesAccessor, resourceArgument?: unknown, selectedResources?: unknown): Promise<void> {
	const paths = resolveCopyResources(accessor, resourceArgument, selectedResources).map(resource => resource.scheme === Schemas.file ? resource.fsPath : getRemoteWorkspacePath(resource));
	await accessor.get(IClipboardService).writeText(paths.join(isWindows ? '\r\n' : '\n'));
}

export async function copyRelativeFilePath(accessor: ServicesAccessor, resourceArgument?: unknown, selectedResources?: unknown): Promise<void> {
	const workspace = accessor.get(IWorkspaceContextService);
	const paths = resolveCopyResources(accessor, resourceArgument, selectedResources).map(resource => {
		const folder = workspace.getWorkspaceFolder(resource);
		if (!folder) {
			throw new Error(localize({ bundle: 'ash', key: 'workbench.copyRelativePathOutsideWorkspace' }, 'The file is outside the current workspace.'));
		}
		return workspaceRelativePath(folder.uri, resource);
	});
	await accessor.get(IClipboardService).writeText(paths.join(isWindows ? '\r\n' : '\n'));
}

function resolveCopyResources(accessor: ServicesAccessor, argument: unknown, selectedResources: unknown): readonly URI[] {
	if (selectedResources !== undefined) {
		if (!Array.isArray(selectedResources) || !selectedResources.every(resource => resource instanceof URI)) throw new TypeError('File command requires resource URIs');
		return selectedResources.map(resource => resolveFileResource(accessor, resource));
	}
	if (argument === undefined || argument instanceof URI) {
		if (argument === undefined) {
			const explorer = accessor.get(IExplorerService);
			const selection = explorer.getContext();
			if (explorer.hasViewFocus() && selection.length) {
				return selection.map(item => resolveFileResource(accessor, item.resource));
			}
		}
		return [resolveFileResource(accessor, argument)];
	}
	const context = resolveCommandsContext([argument], accessor.get(IEditorGroupsService));
	if (context.groupedEditors.length === 0) throw new TypeError('File command requires a resource URI or editor context');
	return context.groupedEditors.flatMap(({ editors }) => editors.map(editor => resolveFileResource(accessor, EditorResourceAccessor.getOriginalUri(editor, { supportSideBySide: SideBySideEditor.PRIMARY }))));
}

export function resolveFileResource(accessor: ServicesAccessor, resourceArgument: unknown): URI {
	let resource: URI | undefined;
	if (resourceArgument instanceof URI) {
		resource = resourceArgument;
	} else if (resourceArgument === undefined) {
		resource = EditorResourceAccessor.getOriginalUri(accessor.get(IEditorService).activeEditor, { supportSideBySide: SideBySideEditor.PRIMARY });
	} else {
		resource = EditorResourceAccessor.getOriginalUri(resolveCommandsContext([resourceArgument], accessor.get(IEditorGroupsService)).groupedEditors[0]?.editors[0], { supportSideBySide: SideBySideEditor.PRIMARY });
		if (!resource) throw new TypeError('File command requires a resource URI or editor context');
	}
	if (!resource) {
		throw new Error(localize({ bundle: 'ash', key: 'workbench.copyPathNoFile' }, 'Open a file to copy its path.'));
	}
	if (resource.scheme !== Schemas.file && !isRemoteResource(resource)) {
		throw new Error(localize({ bundle: 'ash', key: 'workbench.copyPathUnsupported' }, 'This editor does not have a file path.'));
	}
	return extractSelection(resource).uri;
}

export async function revealInExplorer(accessor: ServicesAccessor, resourceArgument?: unknown): Promise<void> {
	const resource = resolveFileResource(accessor, resourceArgument);
	if (!accessor.get(IWorkspaceContextService).getWorkspaceFolder(resource)) return;
	const view = await accessor.get(IViewsService).openView(VIEW_ID);
	if (!view) return;
	await accessor.get(IExplorerService).select(resource, 'force');
	view.focus();
}
