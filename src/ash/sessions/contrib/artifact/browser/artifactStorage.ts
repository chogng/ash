import { artifactFilesRoot } from '../../../../platform/artifactCatalog/common/artifactFiles.js';
import { basename, dirname, extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { isUuid } from '../../../../base/common/uuid.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

/** Persistent identities are profile-relative, even when the desktop storage directory moves. */
export function getArtifactDraftHome(profileLocation: URI): URI {
	return artifactFilesRoot(profileLocation);
}

export function isBoundDocsDraft(profileLocation: URI, resource: URI): boolean {
	const documentId = basename(dirname(resource));
	return isUuid(documentId) && extUri.isEqual(resource,
		URI.joinPath(getArtifactDraftHome(profileLocation), 'docs', documentId, 'document.docx'));
}

/** Migrate state keys on read; all current writers use the Artifacts namespace. */
export function readArtifactState(storage: IStorageService, key: string): string | undefined {
	const legacy = key.replace(/^sessions\.artifacts\./u, 'sessions.creator.').replace(/^artifacts\./u, 'creator.');
	const current = storage.get(key, StorageScope.WORKSPACE);
	const value = current ?? storage.get(legacy, StorageScope.WORKSPACE);
	if (value !== undefined && current === undefined) storage.store(key, value, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	if (legacy !== key) storage.remove(legacy, StorageScope.WORKSPACE);
	return value;
}
