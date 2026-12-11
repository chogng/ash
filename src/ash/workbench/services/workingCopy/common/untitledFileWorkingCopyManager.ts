import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { extUri } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { IWorkingCopyService } from './workingCopyService.js';

/** Owns untitled identities and their model leases across editor views of the same type. */
export class UntitledFileWorkingCopyManager<M extends IDisposable & { readonly resource: URI; readonly onWillDispose: Event<void>; }> extends Disposable {
	private readonly drafts = this._register(new DisposableMap<string, DisposableStore & { readonly model: M; }>());
	private readonly willDispose = this._register(new Emitter<M>());
	readonly onWillDispose = this.willDispose.event;

	constructor(private readonly typeId: string, @IWorkingCopyService private readonly copies: IWorkingCopyService) {
		super();
		this._register(copies.onDidUnregister(copy => {
			if (copy.typeId !== this.typeId || copy.resource.scheme !== Schemas.untitled) return;
			const key = extUri.getComparisonKey(copy.resource);
			const model = this.drafts.get(key)?.model;
			if (model) this.discardIfUnattached(model.resource, model);
		}));
	}

	get(resource: URI): M | undefined {
		return this.drafts.get(extUri.getComparisonKey(resource))?.model;
	}

	isInUse(resource: URI): boolean {
		return !!this.get(resource) || this.copies.get(resource).length > 0;
	}

	add(model: M): void {
		this.assertNotDisposed();
		const key = extUri.getComparisonKey(model.resource);
		const entry = Object.assign(new DisposableStore(), { model });
		// The service always unpublishes the identity before disposing its shared model lease.
		entry.add(model.onWillDispose(() => this.release(key)));
		entry.add(model);
		this.drafts.set(key, entry);
	}

	discardIfUnattached(resource: URI, expected: IDisposable): void {
		const key = extUri.getComparisonKey(resource);
		if (this.drafts.get(key)?.model === expected && !this.copies.get({ resource, typeId: this.typeId })) this.release(key);
	}

	clear(): void {
		for (const key of [...this.drafts.keys()]) this.release(key);
	}

	protected override disposeCore(): void {
		this.clear();
		super.disposeCore();
	}

	private release(key: string): void {
		const entry = this.drafts.deleteAndLeak(key);
		if (entry) {
			this.willDispose.fire(entry.model);
			entry.dispose();
		}
	}
}
