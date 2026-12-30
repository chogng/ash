import { Emitter } from '../../../../base/common/event.js';
import { DisposableMap, Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { type URI } from '../../../../base/common/uri.js';
import { type IWorkingCopyService } from '../common/workingCopyService.js';
import type { IWorkingCopy, IWorkingCopyIdentifier } from '../common/workingCopy.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';

/** Browser registry for editor-domain working copies. */
export class BrowserWorkingCopyService extends Disposable implements IWorkingCopyService {
	declare readonly _serviceBrand: undefined;
	private readonly autoSaveOwners = new Map<IWorkingCopy, number>();
	private readonly autoSaveChanged = this._register(new Emitter<void>());
	readonly onDidChangeAutoSave = this.autoSaveChanged.event;
	private readonly registrations = this._register(new DisposableMap<IWorkingCopy>());
	private resourceIndex: Map<string, Set<IWorkingCopy>> | undefined;
	private readonly _onDidRegister = this._register(new Emitter<IWorkingCopy>());
	private readonly _onDidUnregister = this._register(new Emitter<IWorkingCopy>());
	private readonly _onDidChangeDirty = this._register(new Emitter<IWorkingCopy>());
	private readonly _onDidChangeContent = this._register(new Emitter<IWorkingCopy>());

	readonly onDidRegister = this._onDidRegister.event;
	readonly onDidUnregister = this._onDidUnregister.event;
	readonly onDidChangeDirty = this._onDidChangeDirty.event;
	readonly onDidChangeContent = this._onDidChangeContent.event;

	constructor(@IUriIdentityService private readonly uriIdentity: IUriIdentityService) {
		super();
		this._register(uriIdentity.onDidChangeIdentity(() => { this.resourceIndex = undefined; }));
		this._register(toDisposable(() => { this.resourceIndex = undefined; this.autoSaveOwners.clear(); }));
	}

	register(workingCopy: IWorkingCopy): ReturnType<typeof toDisposable> {
		this.assertNotDisposed();
		validateWorkingCopy(workingCopy);
		if (this.registrations.has(workingCopy)) throw new Error(`Working copy is already registered: ${workingCopy.resource}`);
		const lifetime = new DisposableStore();
		lifetime.add(this.uriIdentity.retainUri(workingCopy.resource));
		lifetime.add(workingCopy.onDidChangeDirty(() => this._onDidChangeDirty.fire(workingCopy)));
		lifetime.add(workingCopy.onDidChangeContent(() => this._onDidChangeContent.fire(workingCopy)));
		this.registrations.set(workingCopy, lifetime);
		if (this.resourceIndex) this.indexCopy(this.resourceIndex, workingCopy);
		this._onDidRegister.fire(workingCopy);
		if (workingCopy.isDirty) this._onDidChangeDirty.fire(workingCopy);
		let registered = true;
		return toDisposable(() => {
			if (!registered) return;
			registered = false;
			if (!this.registrations.has(workingCopy)) return;
			if (this.resourceIndex) {
				const key = this.uriIdentity.extUri.getComparisonKey(workingCopy.resource);
				const copies = this.resourceIndex.get(key);
				copies?.delete(workingCopy);
				if (copies?.size === 0) this.resourceIndex.delete(key);
			}
			this.registrations.deleteAndDispose(workingCopy);
			this._onDidUnregister.fire(workingCopy);
			if (workingCopy.isDirty) this._onDidChangeDirty.fire(workingCopy);
		});
	}

	registerAutoSave(copy: IWorkingCopy): ReturnType<typeof toDisposable> {
		this.autoSaveOwners.set(copy, (this.autoSaveOwners.get(copy) ?? 0) + 1);
		this.autoSaveChanged.fire();
		return toDisposable(() => {
			const count = (this.autoSaveOwners.get(copy) ?? 1) - 1;
			if (count) this.autoSaveOwners.set(copy, count);
			else this.autoSaveOwners.delete(copy);
			this.autoSaveChanged.fire();
		});
	}

	isAutoSaveManaged(copy: IWorkingCopy): boolean {
		return [...this.autoSaveOwners.keys()].some(owner => this.uriIdentity.extUri.isEqual(owner.resource, copy.resource));
	}

	get hasDirty(): boolean {
		for (const copy of this.registrations.keys()) {
			if (copy.isDirty) return true;
		}
		return false;
	}

	get dirtyCount(): number {
		return this.dirtyWorkingCopies.length;
	}

	get dirtyWorkingCopies(): readonly IWorkingCopy[] {
		// Several views can expose the same typed copy of a shared file model.
		const dirtyResources = new Map<string, Set<string>>();
		const copies: IWorkingCopy[] = [];
		for (const copy of this.registrations.keys()) {
			if (!copy.isDirty) continue;
			const key = this.uriIdentity.extUri.getComparisonKey(copy.resource);
			let types = dirtyResources.get(key);
			if (!types) dirtyResources.set(key, types = new Set());
			if (types.has(copy.typeId)) continue;
			types.add(copy.typeId);
			copies.push(copy);
		}
		return copies;
	}

	isDirty(resource: URI, typeId?: string): boolean {
		return this.get(resource).some(copy => (typeId === undefined || copy.typeId === typeId) && copy.isDirty);
	}

	get(identifier: IWorkingCopyIdentifier): IWorkingCopy | undefined;
	get(resource: URI): readonly IWorkingCopy[];
	get(resourceOrIdentifier: URI | IWorkingCopyIdentifier): IWorkingCopy | undefined | readonly IWorkingCopy[] {
		if (!this.resourceIndex) {
			this.resourceIndex = new Map();
			for (const copy of this.registrations.keys()) this.indexCopy(this.resourceIndex, copy);
		}
		if ('typeId' in resourceOrIdentifier) {
			const { resource, typeId } = resourceOrIdentifier;
			const matches = this.resourceIndex.get(this.uriIdentity.extUri.getComparisonKey(resource));
			let first: IWorkingCopy | undefined;
			for (const match of matches ?? []) {
				if (match.typeId !== typeId) continue;
				if (match.isDirty) return match;
				first ??= match;
			}
			return first;
		}
		const copies = this.resourceIndex.get(this.uriIdentity.extUri.getComparisonKey(resourceOrIdentifier));
		return copies ? [...copies] : [];
	}

	getAll(): readonly IWorkingCopy[] {
		return [...this.registrations.keys()];
	}

	private indexCopy(index: Map<string, Set<IWorkingCopy>>, copy: IWorkingCopy): void {
		const key = this.uriIdentity.extUri.getComparisonKey(copy.resource);
		const copies = index.get(key);
		if (copies) {
			copies.add(copy);
		} else {
			index.set(key, new Set([copy]));
		}
	}
}

function validateWorkingCopy(workingCopy: IWorkingCopy): void {
	if (!workingCopy || typeof workingCopy !== 'object' || !workingCopy.resource || typeof workingCopy.resource.toString !== 'function') {
		throw new TypeError('Working copy registration requires a resource');
	}
	if (typeof workingCopy.typeId !== 'string' || !workingCopy.typeId) {
		throw new TypeError('Working copy registration requires a type identifier');
	}
	if (typeof workingCopy.isDirty !== 'boolean' || typeof workingCopy.onDidChangeDirty !== 'function' || typeof workingCopy.onDidChangeContent !== 'function' || typeof workingCopy.backup !== 'function' || typeof workingCopy.restoreBackup !== 'function' || typeof workingCopy.save !== 'function' || typeof workingCopy.saveAs !== 'function' || typeof workingCopy.revert !== 'function') {
		throw new TypeError('Working copy registration requires content events, backup restoration, save, saveAs, and revert operations');
	}
}
