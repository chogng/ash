import { basename, dirname, extUri } from '../../../../base/common/resources.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { artifactFilesRoot } from '../../../../platform/artifactCatalog/common/artifactFiles.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';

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

export function isBoundDocsDraft(profileLocation: URI, resource: URI): boolean {
	const documentId = basename(dirname(resource));
	return isUUID(documentId) && extUri.isEqual(resource,
		URI.joinPath(artifactFilesRoot(profileLocation), 'docs', documentId, 'document.docx'));
}
