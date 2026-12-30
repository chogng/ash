import { Emitter } from '../../../../base/common/event.js';
import type { URI } from '../../../../base/common/uri.js';
import { type IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

// Reserve the final URI up front so editor, backup and chat identities survive the first save.
const drafts = new WeakMap<IStorageService, Map<string, { discard(): boolean; isPristine(): boolean; }>>();
const resolved = new Emitter<{ storage: IStorageService; resource: URI; saved: boolean; }>();
export const onDidResolveUntitledArtifact = resolved.event;

export function registerUntitledArtifact(storage: IStorageService, resource: URI, discard: () => boolean, isPristine: () => boolean = () => true): void {
	let entries = drafts.get(storage);
	if (!entries) drafts.set(storage, entries = new Map());
	entries.set(resource.toString(), { discard, isPristine });
}

export function isUntitledArtifact(storage: IStorageService, resource: URI): boolean {
	return drafts.get(storage)?.has(resource.toString()) ?? false;
}

// Automatic cleanup must preserve edits even if the user has returned the draft to a blank state.
export function isPristineUntitledArtifact(storage: IStorageService, resource: URI): boolean {
	return drafts.get(storage)?.get(resource.toString())?.isPristine() ?? false;
}

// Do not replace a restorable tab or thread selection with a path that does not exist yet.
const selections = new WeakMap<IStorageService, Map<string, { resource: string; value: string; }>>();

export function rememberArtifact(storage: IStorageService, key: string, resource: URI, value = resource.toString()): void {
	let entries = selections.get(storage);
	if (isUntitledArtifact(storage, resource)) {
		if (!entries) selections.set(storage, entries = new Map());
		entries.set(key, { resource: resource.toString(), value });
	} else {
		entries?.delete(key);
		storage.store(key, value, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}
}

export function selectedArtifact(storage: IStorageService, key: string): string | undefined {
	return selections.get(storage)?.get(key)?.value ?? storage.get(key, StorageScope.WORKSPACE);
}

export function forgetArtifactSelection(storage: IStorageService, key: string, removed?: ReadonlySet<string>): void {
	const entries = selections.get(storage);
	const pending = entries?.get(key);
	if (pending && (!removed || removed.has(pending.resource))) entries?.delete(key);
	const saved = storage.get(key, StorageScope.WORKSPACE);
	if (saved && (!removed || removed.has(saved))) storage.remove(key, StorageScope.WORKSPACE);
}

export function resolveUntitledArtifact(storage: IStorageService, resource: URI, saved: boolean): void {
	if (!drafts.get(storage)?.delete(resource.toString())) return;
	const entries = selections.get(storage);
	if (entries) for (const [key, entry] of entries) {
		if (entry.resource !== resource.toString()) continue;
		entries.delete(key);
		if (saved) storage.store(key, entry.value, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}
	resolved.fire({ storage, resource, saved });
}

export function discardUntitledArtifact(storage: IStorageService, resource: URI): void {
	if (drafts.get(storage)?.get(resource.toString())?.discard()) resolveUntitledArtifact(storage, resource, false);
}
