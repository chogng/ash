import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { derived, observableValue, type ITransaction } from '../../../../base/common/observable.js';
import { registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { agentWindowStateKey, type AgentWindowMode } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ICustomViewService, type ICustomViewDescriptor, type ICustomViewOpenOptions, type ICustomViewOpenRequest } from '../../../../workbench/contrib/sessions/browser/customView.js';

const activeViewKey = 'sessions.activeCustomView';

export class CustomViewService extends Disposable implements ICustomViewService {
	declare readonly _serviceBrand: undefined;
	private readonly descriptors = new Map<string, { descriptor: ICustomViewDescriptor; restorable?: false; }>();
	private readonly opening = observableValue<ICustomViewOpenRequest | undefined>(this, undefined);
	readonly activeCustomViewOpen = this.opening;
	readonly activeCustomView = derived(reader => this.opening.read(reader)?.descriptor);
	private desired: string | undefined;

	constructor(legacyMode: AgentWindowMode | undefined, @ILogService private readonly log: ILogService, @IStorageService private readonly storage: IStorageService) {
		super();
		this.desired = storage.get(activeViewKey, StorageScope.WORKSPACE);
		if (legacyMode) {
			this.desired ??= storage.get(agentWindowStateKey(activeViewKey, legacyMode), StorageScope.WORKSPACE);
			storage.store(activeViewKey, this.desired, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			for (const mode of ['chat', 'code'] as const) storage.remove(agentWindowStateKey(activeViewKey, mode), StorageScope.WORKSPACE);
		}
	}

	registerCustomView(descriptor: ICustomViewDescriptor, options?: { readonly restore?: boolean; }): IDisposable {
		if (!descriptor.id.trim() || this.descriptors.has(descriptor.id)) throw new Error(`Invalid or duplicate custom view: ${descriptor.id}`);
		const registered = { descriptor, ...(options?.restore === false ? { restorable: false as const } : {}) };
		this.descriptors.set(descriptor.id, registered);
		if (this.desired === descriptor.id) {
			if (registered.restorable === false) this.hideCustomView();
			else this.opening.set({ descriptor, source: 'restore' }, undefined);
		}
		return toDisposable(() => {
			if (this.descriptors.get(descriptor.id) !== registered) return;
			this.descriptors.delete(descriptor.id);
			if (this.activeCustomView.get() === descriptor) this.opening.set(undefined, undefined);
		});
	}

	showCustomView(id: string, options?: ICustomViewOpenOptions): void {
		// A saved workspace command can itself resolve to a page after a migration.
		if (options?.source === 'restore' && this.opening.get()) return;
		const registered = this.descriptors.get(id);
		if (!registered) {
			this.log.warn(`Custom view is not registered: ${id}`);
			return;
		}
		const { descriptor, restorable } = registered;
		if (descriptor.acceptsState && (options?.state === undefined || !descriptor.acceptsState(options.state))) { return; }
		this.desired = id;
		this.storage.store(activeViewKey, id, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.opening.set({ descriptor, restorable, ...options, source: options?.source ?? 'explicit' }, undefined);
	}

	hideCustomView(tx?: ITransaction): void {
		this.desired = undefined;
		this.storage.remove(activeViewKey, StorageScope.WORKSPACE);
		this.opening.set(undefined, tx);
	}
}

registerSingleton(ICustomViewService, new SyncDescriptor(CustomViewService, [undefined], true));
