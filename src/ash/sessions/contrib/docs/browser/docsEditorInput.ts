import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { DOCS_ARKDOWN_EDITOR_ID, DOCX_CONTENT_TYPE, DOCX_EDITOR_ID } from '../common/docs.js';

export function createDocxInput(source: IResourceEditorInput): IResourceEditorInput {
	return {
		...source, editorId: DOCX_EDITOR_ID, contentType: DOCX_CONTENT_TYPE, showBreadcrumbs: false,
		rename: resource => createDocxInput({ resource }),
	};
}

/** Docs retains its product identity through Save As and working-set restoration. */
export function createArkdownDocsInput(source: IResourceEditorInput): IResourceEditorInput {
	if (source.editorId === DOCS_ARKDOWN_EDITOR_ID && source.rename) return source;
	return {
		...source, editorId: DOCS_ARKDOWN_EDITOR_ID, languageId: 'markdown', contentType: 'text/markdown', showBreadcrumbs: false,
		...(source.resource.scheme === 'untitled' ? { initialText: source.initialText ?? '' } : {}),
		rename: resource => createArkdownDocsInput({ resource }),
	};
}
