import { draftCodec, type DraftKind } from '../common/artifactDraftService.js';
import { artifactFilesRoot } from '../../../../platform/artifactCatalog/common/artifactFiles.js';
import { URI } from '../../../../base/common/uri.js';
import { isUUID } from '../../../../base/common/uuid.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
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

/** Drafts remember a managed document ID, never an arbitrary path supplied by a composer. */
export function creationDocumentResource(kind: ChatCreationKind, id: string, profile?: URI): URI {
	if (!isUUID(id)) throw new TypeError('Invalid artifact document ID');
	if (kind === 'sheet' || kind === 'data' || kind === 'docs') {
		if (!profile) throw new Error('Missing artifact profile');
		return kind === 'docs' ? URI.joinPath(getArtifactDraftHome(profile), 'docs', id, 'document.docx')
			: getRegisteredDraftHome(profile, kind).joinPathSegment(id + '.json');
	}
	return URI.from({ scheme: 'ash-artifacts', path: '/' + kind + '/' + id });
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
