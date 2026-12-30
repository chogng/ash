import { encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import { basename, dirname, extUri } from '../../../../base/common/resources.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { artifactFilesRoot } from '../../../../platform/artifactCatalog/common/artifactFiles.js';
import { URI } from '../../../../base/common/uri.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

export const activeModeKey = 'sessions.artifacts.activeMode';
export const activeCanvasKey = 'sessions.artifacts.activeCanvas';
export const activeDocsKey = 'sessions.docs.activeDocument';

type StoredArtifactKind = ChatCreationKind | 'canvas';

export function activeArtifactKey(kind: StoredArtifactKind): string {
	if (kind === 'docs') return activeDocsKey;
	if (kind === 'sheet' || kind === 'data') return 'sessions.artifacts.active.' + kind;
	return activeCanvasKey;
}

/** Clear only the deleted document's restore pointer. A different open tab may have replaced it. */
export function clearActiveArtifact(storage: IStorageService, resource: URI, kind: StoredArtifactKind, id?: string): void {
	const key = activeArtifactKey(kind);
	const value = key === activeCanvasKey ? id : resource.toString();
	if (value !== undefined && storage.get(key, StorageScope.WORKSPACE) === value) storage.remove(key, StorageScope.WORKSPACE);
}

export async function artifactDigest(content: string | Uint8Array): Promise<string> {
	const bytes = typeof content === 'string' ? VSBuffer.fromString(content) : VSBuffer.wrap(content);
	const digest = await crypto.subtle.digest('SHA-256', bytes.buffer);
	return encodeHex(VSBuffer.wrap(new Uint8Array(digest)));
}

export function artifactDraftHome(profileLocation: URI, kind: 'sheet' | 'data' | 'docs'): URI {
	return artifactFilesRoot(profileLocation).joinPathSegment(kind === 'sheet' ? 'sheets' : kind);
}

/** Drafts remember a managed document ID, never an arbitrary path supplied by a composer. */
export function managedArtifactResource(kind: ChatCreationKind, id: string, profile?: URI): URI {
	if (!isUUID(id)) throw new TypeError('Invalid artifact document ID');
	if (kind === 'sheet' || kind === 'data' || kind === 'docs') {
		if (!profile) throw new Error('Missing artifact profile');
		const home = artifactDraftHome(profile, kind);
		return kind === 'docs' ? URI.joinPath(home, id, 'document.docx') : home.joinPathSegment(id + '.json');
	}
	return URI.from({ scheme: 'ash-artifacts', path: '/' + kind + '/' + id });
}

export function managedArtifactId(kind: ChatCreationKind, resource: URI, profile: URI): string | undefined {
	const id = kind === 'docs' ? basename(dirname(resource)) : basename(resource).replace(/\.json$/u, '');
	return isUUID(id) && extUri.isEqual(resource, managedArtifactResource(kind, id, profile)) ? id : undefined;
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

/** Archive membership is a snapshot, never a preference for the next operation. */
export const archivedArtifactsPrefix = 'sessions.artifacts.archived.';

export function archivedArtifactSessions(storage: IStorageService): string[] {
	return storage.keys(StorageScope.WORKSPACE, StorageTarget.MACHINE)
		.filter(key => key.startsWith(archivedArtifactsPrefix)).map(key => key.slice(archivedArtifactsPrefix.length));
}

export function archivedArtifactResources(storage: IStorageService): ReadonlySet<string> {
	const resources = new Set<string>();
	for (const id of archivedArtifactSessions(storage)) {
		try {
			const value: unknown = JSON.parse(storage.get(archivedArtifactsPrefix + id, StorageScope.WORKSPACE, '[]'));
			if (Array.isArray(value)) for (const key of value) if (typeof key === 'string') resources.add(key);
		} catch { /* A damaged archive entry must not hide other files. */ }
	}
	return resources;
}
