import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { ISessionsProvider } from '../common/sessionsProvider.js';

export interface ISessionsProvidersChangeEvent {
	readonly added: readonly ISessionsProvider[];
	readonly removed: readonly ISessionsProvider[];
}

export interface ISessionsProvidersService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeProviders: Event<ISessionsProvidersChangeEvent>;
	/** Publishes net registration changes after the outermost synchronous update. */
	batchProviderChanges<T>(fn: () => T): T;
	registerProvider(provider: ISessionsProvider): IDisposable;
	getProviders(): ISessionsProvider[];
	getProvider(providerId: string): ISessionsProvider | undefined;
}

export const ISessionsProvidersService = createServiceIdentifier<ISessionsProvidersService>('sessionsProvidersService');

/** Registrations borrow providers. The host that creates each provider owns its disposal. */
export class SessionsProvidersService extends Disposable implements ISessionsProvidersService {
	declare readonly _serviceBrand: undefined;
	private readonly providers = new Map<string, ISessionsProvider>();
	private providersBeforeBatch: ReadonlyMap<string, ISessionsProvider> | undefined;
	private readonly changed = this._register(new Emitter<ISessionsProvidersChangeEvent>());
	readonly onDidChangeProviders = this.changed.event;

	public batchProviderChanges<T>(fn: () => T): T {
		if (this.providersBeforeBatch || this.isDisposed) {
			return fn();
		}

		const before = new Map(this.providers);
		this.providersBeforeBatch = before;
		try {
			return fn();
		} finally {
			this.providersBeforeBatch = undefined;
			if (!this.isDisposed) {
				const added = [...this.providers.values()].filter(provider => before.get(provider.id) !== provider);
				const removed = [...before.values()].filter(provider => this.providers.get(provider.id) !== provider);
				if (added.length || removed.length) {
					this.changed.fire({ added, removed });
				}
			}
		}
	}

	registerProvider(provider: ISessionsProvider): IDisposable {
		this.assertNotDisposed();
		if (this.providers.has(provider.id)) throw new Error(`Duplicate Sessions provider: ${provider.id}`);
		this.providers.set(provider.id, provider);
		if (!this.providersBeforeBatch) {
			this.changed.fire({ added: [provider], removed: [] });
		}
		return toDisposable(() => {
			if (this.isDisposed || this.providers.get(provider.id) !== provider) return;
			this.providers.delete(provider.id);
			if (!this.providersBeforeBatch) {
				this.changed.fire({ added: [], removed: [provider] });
			}
		});
	}

	getProviders(): ISessionsProvider[] { return [...this.providers.values()].sort((a, b) => a.order - b.order); }

	getProvider(providerId: string): ISessionsProvider | undefined { return this.providers.get(providerId); }

	protected override disposeCore(): void {
		this.providers.clear();
		super.disposeCore();
	}
}
