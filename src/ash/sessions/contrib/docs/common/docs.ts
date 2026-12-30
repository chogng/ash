import { Schemas } from '../../../../base/common/network.js';
import type { URI } from '../../../../base/common/uri.js';
import type { Event } from '../../../../base/common/event.js';
import type { ArtifactResource, ArtifactSource } from '../../../../platform/artifactCatalog/common/artifactCatalog.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export const DOCS_EDITOR_ID = 'sessions.editor.docs';
export const DOCX_MAX_BYTES = 64 * 1024 * 1024;
export const DOCX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function isDocsResource(resource: URI): boolean {
	return isLocalDocx(resource) || resource.scheme === Schemas.vscodeUserData && !resource.authority
		&& !resource.query && !resource.fragment && /\.docx$/iu.test(resource.path);
}

export function isLocalDocx(resource: URI): boolean {
	return resource.scheme === Schemas.file && !resource.query && !resource.fragment && /\.docx$/iu.test(resource.path);
}

/** Docs creation and import recovery, independent of catalog membership and editor state. */
export interface IDocsService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly drafts: readonly URI[];
	refreshDrafts(): Promise<void>;
	readonly error: string | undefined;
	importMarkdown(source: ArtifactSource, markdown: string, title?: string): Promise<ArtifactResource>;
	recoverImports(): Promise<void>;
	isProfileDocumentPath(resource: URI): boolean;
}

export const IDocsService = createServiceIdentifier<IDocsService>('docsService');
