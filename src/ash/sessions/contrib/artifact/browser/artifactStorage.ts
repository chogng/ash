import { draftCodec, type DraftKind } from '../common/artifactDraftService.js';
import { artifactFilesRoot } from '../../../../platform/artifactCatalog/common/artifactFiles.js';
import type { URI } from '../../../../base/common/uri.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

export const activeCanvasKey = 'sessions.artifacts.activeCanvas';
export function activeDraftKey(kind: DraftKind): string {
	return 'sessions.artifacts.active.' + kind;
}
export const activeDocsKey = 'sessions.docs.activeDocument';

/** Persistent identities are profile-relative, even when the desktop storage directory moves. */
export function getArtifactDraftHome(profileLocation: URI): URI {
	return artifactFilesRoot(profileLocation);
}

export function getRegisteredDraftHome(profileLocation: URI, kind: DraftKind): URI {
	return getArtifactDraftHome(profileLocation).joinPathSegment(draftCodec(kind).directory);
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
