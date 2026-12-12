import { Schemas } from '../../../../base/common/network.js';
import type { URI } from '../../../../base/common/uri.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

export const DOCX_EDITOR_ID = 'sessions.editor.docs.docx';
export const DocxContentFocused = new RawContextKey<boolean>('docxContentFocus', false);
export const DOCX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function isLocalDocx(resource: URI): boolean {
	return resource.scheme === Schemas.file && !resource.query && !resource.fragment && /\.docx$/iu.test(resource.path);
}

/** Saved key for the initial formatted or source view of Markdown Docs. */
export const DOCS_DEFAULT_MODE_SETTING = 'sessions.docs.editor';
export type { ArkdownEditorMode as DocsEditorMode } from '../../../../workbench/contrib/markdown/common/arkdownEditor.js';

/** Persisted identity for Arkdown-backed Markdown Docs. */
export const DOCS_ARKDOWN_EDITOR_ID = 'sessions.editor.docs.markdown';
