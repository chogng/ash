import { generateUuid } from '../../../../base/common/uuid.js';
import { Emitter } from '../../../../base/common/event.js';
import { combinedDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { derived, observableSignalFromEvent, type IObservable } from '../../../../base/common/observable.js';
import { forgetArtifactSelection, isUntitledArtifact, onDidResolveUntitledArtifact, rememberArtifact, selectedArtifact } from './untitledArtifact.js';
import { extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { isRecord } from '../../../../base/common/types.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../../platform/storage/common/storage.js';
import { isChatCreationKind, type ChatCreationKind } from '../../../services/sessions/common/session.js';

export const artifactSessionBindingKeyPrefix = 'sessions.artifacts.sessionBindings.';
export const EXTERNAL_DOCUMENT_SCHEME = 'ash-external-document';

export interface ArtifactSessionBinding {
	readonly resource: URI;
	readonly kind: ChatCreationKind;
	readonly sessionId: string;
	readonly threadId: string;
	readonly creation?: { readonly id: string; readonly title: string; readonly turnId: string; };
	readonly bindingId?: string;
}

type StoredArtifactBinding = ArtifactSessionBinding & { readonly bindingId: string; };

// Draft-only changes do not produce a workspace storage event.
const draftBindingsChanged = new Emitter<{ storage: IStorageService; key: string; }>();
export const onDidChangeDraftArtifactBindings = draftBindingsChanged.event;
const temporary = new WeakMap<IStorageService, Map<string, StoredArtifactBinding[]>>();

onDidResolveUntitledArtifact(({ storage, resource, saved }) => {
	for (const [key, pending] of temporary.get(storage) ?? []) {
		const binding = pending.find(item => extUri.isEqual(item.resource, resource));
		if (!binding) continue;
		if (saved) storeBindings(storage, key, readThreadBindings(storage, key));
		else removeArtifactSessionBindings(storage, binding.sessionId, new Set([resource.toString()]));
	}
});

/** Workspace-local associations. The editor owners retain all content and history. */
export function readArtifactSessionBindings(storage: IStorageService, sessionId?: string): readonly ArtifactSessionBinding[] {
	const prefix = sessionId === undefined ? artifactSessionBindingKeyPrefix : artifactSessionBindingKeyPrefix + '[' + JSON.stringify(sessionId) + ',';
	return [...new Set([...storage.keys(StorageScope.WORKSPACE, StorageTarget.MACHINE), ...temporary.get(storage)?.keys() ?? []])]
		.filter(key => key.startsWith(prefix))
		.flatMap(key => readThreadBindings(storage, key));
}

/** Share the lookup across tab switches while a standalone editor is active. */
export function observeArtifactSessionBindings(storage: IStorageService): IObservable<ReadonlyMap<URI, readonly ArtifactSessionBinding[]>> {
	const changed = observableSignalFromEvent(storage, listener => combinedDisposable(
		storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.WORKSPACE && event.key.startsWith(artifactSessionBindingKeyPrefix)) listener(undefined);
		}),
		onDidChangeDraftArtifactBindings(event => {
			if (event.storage === storage) listener(undefined);
		}),
	));
	return derived(reader => {
		changed.read(reader);
		const resources = new ResourceMap<ArtifactSessionBinding[]>(resource => extUri.getComparisonKey(resource));
		for (const binding of readArtifactSessionBindings(storage)) {
			const bindings = resources.get(binding.resource);
			if (bindings) bindings.push(binding);
			else resources.set(binding.resource, [binding]);
		}
		return resources;
	});
}

export function artifactBindingKey(sessionId: string, threadId: string): string {
	return artifactSessionBindingKeyPrefix + JSON.stringify([sessionId, threadId]);
}

export function artifactSelectionKey(sessionId: string, threadId: string): string {
	return 'sessions.artifacts.activeResource.' + JSON.stringify([sessionId, threadId]);
}

export function getThreadArtifactBindings(storage: IStorageService, sessionId: string, threadId: string): readonly StoredArtifactBinding[] {
	return readThreadBindings(storage, artifactBindingKey(sessionId, threadId));
}

export function getActiveArtifactBinding(storage: IStorageService, sessionId: string, threadId: string): StoredArtifactBinding | undefined {
	const bindings = getThreadArtifactBindings(storage, sessionId, threadId);
	const selected = selectedArtifact(storage, artifactSelectionKey(sessionId, threadId));
	return bindings.find(binding => binding.resource.toString() === selected) ?? bindings.at(-1);
}

export function selectArtifactBinding(storage: IStorageService, binding: ArtifactSessionBinding): void {
	rememberArtifact(storage, artifactSelectionKey(binding.sessionId, binding.threadId), binding.resource);
}

function readThreadBindings(storage: IStorageService, key: string): StoredArtifactBinding[] {
	const saved = readSavedBindings(storage, key);
	const bindings = [...saved.map(withBindingId), ...temporary.get(storage)?.get(key) ?? []];
	// Persist an opaque identity once for pre-existing associations, including uncreated drafts.
	if (saved.some(binding => !binding.bindingId)) storeBindings(storage, key, bindings);
	return bindings;
}

function withBindingId(binding: ArtifactSessionBinding): StoredArtifactBinding {
	return { ...binding, bindingId: binding.bindingId ?? generateUuid() };
}

function readSavedBindings(storage: IStorageService, key: string): ArtifactSessionBinding[] {
	const serialized = storage.get(key, StorageScope.WORKSPACE);
	if (!serialized) return [];
	try {
		const value: unknown = JSON.parse(serialized);
		return Array.isArray(value) ? value.flatMap(item => parseBinding(item, key) ?? []) : [];
	} catch { return []; }
}

function parseBinding(binding: unknown, key: string): ArtifactSessionBinding | undefined {
	try {
		if (!isRecord(binding) || !isChatCreationKind(binding.kind) || typeof binding.resource !== 'string'
			|| typeof binding.sessionId !== 'string' || !binding.sessionId || typeof binding.threadId !== 'string' || !binding.threadId
			|| key !== artifactBindingKey(binding.sessionId, binding.threadId)) return undefined;
		const resource = URI.parse(binding.resource);
		const creation = binding.creation;
		return {
			...(isRecord(creation) && typeof creation.id === 'string' && typeof creation.title === 'string' && typeof creation.turnId === 'string'
				&& { creation: { id: creation.id, title: creation.title, turnId: creation.turnId } }),
			resource, kind: binding.kind, sessionId: binding.sessionId, threadId: binding.threadId,
			...(typeof binding.bindingId === 'string' && /^[a-zA-Z0-9-]{1,128}$/u.test(binding.bindingId) && { bindingId: binding.bindingId }),
		};
	} catch { return undefined; }
}

/** A first request can target a local template. Remove its provisional binding if dispatch fails. */
export function prepareArtifactSessionBinding(storage: IStorageService, binding: ArtifactSessionBinding) {
	const key = artifactBindingKey(binding.sessionId, binding.threadId);
	if (readThreadBindings(storage, key).length) return undefined;
	const prepared = withBindingId(binding);
	storeBindings(storage, key, [prepared]);
	return {
		bindingId: prepared.bindingId,
		ready: storage.flush(),
		rollback: () => {
			const current = readThreadBindings(storage, key);
			const keep = current.filter(item => item.bindingId !== prepared.bindingId || item.creation);
			if (keep.length !== current.length) storeBindings(storage, key, keep);
		},
	};
}

export async function saveArtifactSessionBinding(storage: IStorageService, binding: ArtifactSessionBinding): Promise<void> {
	const key = artifactBindingKey(binding.sessionId, binding.threadId);
	const current = readThreadBindings(storage, key);
	const previous = current.find(item => extUri.isEqual(item.resource, binding.resource));
	const bindings = current.filter(item => item !== previous);
	bindings.push(withBindingId({ ...binding, bindingId: binding.bindingId ?? previous?.bindingId }));
	storeBindings(storage, key, bindings);
	selectArtifactBinding(storage, binding);
	await storage.flush();
}

function storeBindings(storage: IStorageService, key: string, bindings: readonly ArtifactSessionBinding[]): void {
	const previous = temporary.get(storage)?.get(key);
	const pending = bindings.filter(item => isUntitledArtifact(storage, item.resource)).map(withBindingId);
	if (pending.length) {
		let entries = temporary.get(storage);
		if (!entries) temporary.set(storage, entries = new Map());
		entries.set(key, pending);
	} else temporary.get(storage)?.delete(key);
	const saved = bindings.filter(item => !isUntitledArtifact(storage, item.resource)).map(withBindingId);
	if (!saved.length) storage.remove(key, StorageScope.WORKSPACE);
	else storage.store(key, JSON.stringify(saved.map(item => ({
		...item, resource: item.resource.toString(),
	}))), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	if (previous || pending.length) draftBindingsChanged.fire({ storage, key });
}

// A rename must not select a different tab or change the original creation identity.
export function updateCreatedArtifactTitle(storage: IStorageService, resource: URI, title: string): void {
	for (const binding of readArtifactSessionBindings(storage)) {
		if (!binding.creation || binding.creation.title === title || !extUri.isEqual(binding.resource, resource)) continue;
		const key = artifactBindingKey(binding.sessionId, binding.threadId);
		storeBindings(storage, key, readThreadBindings(storage, key).map(item =>
			item.creation && extUri.isEqual(item.resource, resource) ? { ...item, creation: { ...item.creation, title } } : item));
	}
}

/** Migrate single-thread records and retire obsolete Chat/Code ownership markers. */
export function migrateArtifactSessionBindings(storage: IStorageService): void {
	for (const key of storage.keys(StorageScope.WORKSPACE, StorageTarget.MACHINE)) {
		if (key.startsWith('sessions.artifacts.codeThread.')) {
			storage.remove(key, StorageScope.WORKSPACE);
			continue;
		}
		if (!key.startsWith(artifactSessionBindingKeyPrefix)) continue;
		let value: unknown;
		try { value = JSON.parse(storage.get(key, StorageScope.WORKSPACE, '')); } catch { continue; }
		if (Array.isArray(value)) {
			// Retire the old mode field without rewriting unrelated binding data.
			if (value.some(item => isRecord(item) && 'owner' in item)) {
				for (const item of value) if (isRecord(item)) delete item.owner;
				storage.store(key, JSON.stringify(value), StorageScope.WORKSPACE, StorageTarget.MACHINE);
			}
			continue;
		}
		if (!isRecord(value) || typeof value.sessionId !== 'string' || typeof value.threadId !== 'string'
			|| key !== artifactSessionBindingKeyPrefix + value.threadId) continue;
		const current = artifactBindingKey(value.sessionId, value.threadId);
		const binding = parseBinding(value, current);
		if (!binding) continue;
		const bindings = readThreadBindings(storage, current);
		if (!bindings.some(item => extUri.isEqual(item.resource, binding.resource))) storeBindings(storage, current, [binding, ...bindings]);
		storage.remove(key, StorageScope.WORKSPACE);
	}
}

export function removeArtifactSessionBindings(storage: IStorageService, sessionId: string, removed?: ReadonlySet<string>): void {
	const bindings = readArtifactSessionBindings(storage, sessionId);
	for (const threadId of new Set(bindings.map(binding => binding.threadId))) {
		const key = artifactBindingKey(sessionId, threadId);
		const current = readThreadBindings(storage, key);
		const keep = removed ? current.filter(item => !removed.has(item.resource.toString())) : [];
		if (keep.length === current.length) continue;
		storeBindings(storage, key, keep);
		forgetArtifactSelection(storage, artifactSelectionKey(sessionId, threadId), removed);
	}
}
