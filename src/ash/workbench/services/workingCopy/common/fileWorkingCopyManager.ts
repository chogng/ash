import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';

/** Owns file-model identities and keeps each model alive until its last reference closes. */
export class FileWorkingCopyManager<T extends { readonly resource: URI; }> extends Disposable {
	private readonly entries = new Map<string, { readonly model: T; references: number; }>();

	constructor(
		private readonly isEqual: (left: URI, right: URI) => boolean,
		private readonly disposeModel: (model: T) => void,
	) { super(); }

	get size(): number { return this.entries.size; }

	*values(): IterableIterator<T> {
		for (const { model } of this.entries.values()) yield model;
	}

	get(resource: URI): T | undefined {
		let match: T | undefined;
		// Provider replacement may make two previously distinct models equivalent.
		for (const model of this.values()) {
			if (!this.isEqual(resource, model.resource)) continue;
			if (match) throw ambiguousIdentity(resource);
			match = model;
		}
		return match;
	}

	add(model: T): void {
		this.assertNotDisposed();
		const key = model.resource.toString();
		if (this.entries.has(key)) throw ambiguousIdentity(model.resource);
		this.entries.set(key, { model, references: 0 });
	}

	acquire(model: T): IDisposable {
		const key = model.resource.toString();
		const entry = this.entries.get(key);
		if (entry?.model !== model) throw new ReferenceError('File working copy is already disposed');
		entry.references++;
		return toDisposable(() => {
			if (this.entries.get(key) !== entry || --entry.references > 0) return;
			this.entries.delete(key);
			this.disposeModel(model);
		});
	}

	protected override disposeCore(): void {
		// Unpublish the entire index before notifying observers of disposal.
		const models = [...this.values()];
		this.entries.clear();
		for (const model of models) this.disposeModel(model);
		super.disposeCore();
	}
}

function ambiguousIdentity(resource: URI): Error {
	return new Error(localize('files.ambiguousIdentity', 'The file system identity for {0} matches multiple open documents. Close the duplicate documents before reopening.', resource.toString()));
}
