import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { creationIcons } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { DOCX_CONTENT_TYPE, DOCS_EDITOR_ID, isDocsResource } from '../common/docs.js';

/** Chat owns one Arkdown presentation. Only the working copy depends on the file format. */
export function createDocsInput(source: IResourceEditorInput): IResourceEditorInput {
	if (source.editorId === DOCS_EDITOR_ID && source.rename) return source;
	return {
		...source, editorId: DOCS_EDITOR_ID, showBreadcrumbs: false,
		getIcon: () => creationIcons.docs,
		...(isDocsResource(source.resource) ? { contentType: DOCX_CONTENT_TYPE } : {
			languageId: 'markdown', contentType: 'text/markdown',
			...(source.resource.scheme === 'untitled' ? { initialText: source.initialText ?? '' } : {}),
		}),
		rename: resource => createDocsInput({ resource }),
	};
}
