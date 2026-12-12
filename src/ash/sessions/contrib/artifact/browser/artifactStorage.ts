import { basename, dirname, extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { isUuid } from '../../../../base/common/uuid.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

function getArtifactDraftRoot(profileLocation: URI): URI {
	return URI.joinPath(profileLocation, 'creator');
}

/** The directory is a persisted file location, shared by existing document links and draft pointers. */
export function getArtifactDraftHome(profileLocation: URI, workspaceId: string): URI {
	return URI.joinPath(getArtifactDraftRoot(profileLocation), encodeURIComponent(workspaceId));
}

/** A bound file retains its original draft location when the Browser projects a Thread workspace. */
export function isBoundDocsDraft(profileLocation: URI, resource: URI): boolean {
	const directory = dirname(resource);
	const documentId = basename(directory);
	if (!isUuid(documentId)) return false;
	const workspaceKey = basename(dirname(dirname(directory)));
	return !!workspaceKey && extUri.isEqual(resource,
		URI.joinPath(getArtifactDraftRoot(profileLocation), workspaceKey, 'docs', documentId, 'document.docx'));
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
