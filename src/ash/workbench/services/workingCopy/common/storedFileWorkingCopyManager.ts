import type { Event } from '../../../../base/common/event.js';
import { TernarySearchTree } from '../../../../base/common/ternarySearchTree.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IExtUri } from '../../../../base/common/resources.js';
import { FileWorkingCopyManager } from './fileWorkingCopyManager.js';

interface StoredModel {
	readonly resource: URI;
	readonly isSnapshot: boolean;
	readonly dirty: boolean;
	readonly disposed: boolean;
	readonly saveQueue: Promise<void>;
}

interface Refresh {
	controller: AbortController;
	invalidated: boolean;
	reconcile: boolean;
	promise: Promise<void>;
}

/** Owns stored model leases and orders provider invalidations against saves and local edits. */
export class StoredFileWorkingCopyManager<T extends StoredModel> extends FileWorkingCopyManager<T> {
	private readonly refreshing = new Map<T, Refresh>();

	constructor(
		private readonly identity: IExtUri,
		onDidChange: Event<{ readonly resources: readonly URI[] | undefined; }>,
		disposeModel: (model: T) => void,
		private readonly reload: (model: T, signal: AbortSignal, reconcile: boolean) => Promise<void>,
		private readonly canProbePresence: boolean,
	) {
		super((left, right) => identity.isEqual(left, right), disposeModel);
		this._register(onDidChange(({ resources }) => this.invalidate(resources)));
	}

	cancelRefresh(model: T): void {
		this.refreshing.get(model)?.controller.abort();
	}

	refresh(model: T, invalidated = false, reconcile = false): Promise<void> {
		const pending = this.refreshing.get(model);
		if (pending) {
			if (invalidated || reconcile) {
				pending.reconcile ||= reconcile;
				pending.invalidated = true;
				pending.controller.abort();
			}
			return pending.promise;
		}
		if (model.disposed || (model.dirty && !this.canProbePresence && !reconcile) || model.isSnapshot) return Promise.resolve();
		const saveQueue = model.saveQueue;
		const refresh: Refresh = { invalidated: false, reconcile, controller: new AbortController(), promise: Promise.resolve() };
		this.refreshing.set(model, refresh);
		refresh.promise = (async () => {
			do {
				refresh.invalidated = false;
				refresh.controller = new AbortController();
				try { await this.reload(model, refresh.controller.signal, refresh.reconcile); }
				catch (error) { if (!refresh.controller.signal.aborted) throw error; }
				// A provider burst can request another read, while a newly queued save owns its baseline.
			} while (refresh.invalidated && !model.disposed && (!model.dirty || this.canProbePresence || refresh.reconcile) && model.saveQueue === saveQueue);
		})().finally(() => {
			if (this.refreshing.get(model) === refresh) this.refreshing.delete(model);
		});
		return refresh.promise;
	}

	private invalidate(resources: readonly URI[] | undefined): void {
		if (!this.size) return;
		// Ancestor invalidations also cover open descendants, with the provider's casing rules.
		const tree = resources && TernarySearchTree.forUris<boolean>(resource => this.identity.ignorePathCasing(resource));
		if (tree && resources) for (const resource of resources) tree.set(resource, true);
		for (const model of this.values()) {
			if (tree && !tree.findSubstr(model.resource)) continue;
			void this.refresh(model, true).catch(error => console.error('Could not refresh open file', error));
		}
	}
}
