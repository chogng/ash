import { status } from '../../../../base/browser/ui/aria/aria.js';
import { StringSHA1 } from '../../../../base/common/hash.js';
import { Event } from '../../../../base/common/event.js';
import { disposableTimeout, promiseWithResolvers, raceCancellationError } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsProvidersService } from '../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, observableFromEvent, observableValue, transaction, type IReader } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { CanvasesEnabledSettingId } from '../../../../platform/agentHost/common/agentService.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IAgentHostCanvasCollection } from '../../../../workbench/contrib/canvases/common/agentHostCanvas.js';
import type { CanvasDefinitionSnapshot } from '../../../../workbench/contrib/canvases/common/canvas.js';
import { getCanvasReferenceKey, type ICanvas, type ICanvasReference } from '../../../../workbench/common/canvasReference.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IPinnedCanvasService, MAX_PINNED_CANVASES, PINNED_CANVAS_PAGE_ID, PinnedCanvasState, type IPinnedCanvas, type IPinnedCanvasIdentity, type PinnedCanvasTarget } from '../../../../workbench/contrib/sessions/browser/pinnedCanvases.js';

const storageKey = 'sessions.pinnedCanvases';

class Pin implements IPinnedCanvas {
	readonly id: string;
	readonly canvas = observableValue<ICanvas | undefined>(this, undefined);
	readonly reference = derived<ICanvasReference | undefined>(reader => {
		const canvas = this.canvas.read(reader);
		return canvas ? { providerId: this.identity.providerId, session: this.identity.session, chat: this.identity.chat, canvas: canvas.resource } : undefined;
	});
	readonly title;
	readonly chatTitle = observableValue<string | undefined>(this, undefined);
	readonly state = observableValue(this, PinnedCanvasState.Pending);
	readonly reconnecting = observableValue(this, false);
	wasLive = false;
	wasInCatalog = false;
	reopenFailed = false;

	constructor(readonly identity: IPinnedCanvasIdentity, title: string) {
		const hash = new StringSHA1();
		hash.update(JSON.stringify([identity.providerId, identity.session.toString(), identity.chat.toString(), identity.extensionId, identity.canvasId, identity.instanceId]));
		this.id = hash.digest();
		this.title = observableValue(this, title);
	}
}

/** Owns profile-local pin identities. Membership and page state remain with the host collection. */
export class PinnedCanvasService extends Disposable implements IPinnedCanvasService {
	declare readonly _serviceBrand: undefined;
	private readonly pins = observableValue<readonly Pin[]>(this, []);
	private readonly recoveries = new Map<Pin, {
		readonly ownerPresent: boolean;
		readonly provider: ReturnType<ISessionsProvidersService['getProvider']>;
		readonly cancellation: CancellationTokenSource;
		readonly promise: Promise<void>;
	}>();
	readonly enabled;
	readonly entries;
	readonly selected;

	constructor(
		@IAgentHostCanvasCollection private readonly collection: IAgentHostCanvasCollection,
		@ISessionsManagementService private readonly management: ISessionsManagementService,
		@ISessionsService private readonly sessions: ISessionsService,
		@ISessionsProvidersService private readonly providers: ISessionsProvidersService,
		@ICustomViewService private readonly views: ICustomViewService,
		@IConfigurationService configuration: IConfigurationService,
		@IStorageService private readonly storage: IStorageService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.enabled = observableFromEvent(this, configuration.onDidChangeConfiguration,
			() => configuration.getValue<boolean>(CanvasesEnabledSettingId) !== false && configuration.getValue<boolean>(ChatAIDisabledSettingId) !== true);
		this.entries = derived<readonly IPinnedCanvas[]>(reader => this.enabled.read(reader) ? this.pins.read(reader) : []);
		this.selected = derived(reader => {
			const opening = views.activeCustomViewOpen.read(reader);
			return opening?.descriptor.id === PINNED_CANVAS_PAGE_ID ? this.entries.read(reader).find(pin => pin.id === opening.state) : undefined;
		});
		try {
			const raw = storage.get(storageKey, StorageScope.PROFILE);
			if (raw !== undefined) { this.pins.set(this.restore(JSON.parse(raw))); }
		} catch (error) {
			notifications.error(localize('pinnedCanvas.invalidStorage', 'Could not restore pinned Canvases: {0}', String(error)));
		}
		const catalog = observableFromEvent(this, Event.any(management.onDidChange, providers.onDidChangeProviders), () => management.sessions);
		this._register(autorun(reader => {
			const sessions = catalog.read(reader);
			const enabled = this.enabled.read(reader);
			const removed = new Set<Pin>();
			if (!enabled && views.activeCustomView.get()?.id === PINNED_CANVAS_PAGE_ID) { views.hideCustomView(); }
			for (const pin of this.pins.read(reader)) {
				const session = sessions.find(session => session.sessionId === pin.identity.session.path.slice(1) && (session.providerId ?? 'local-agent-host') === pin.identity.providerId);
				const provider = providers.getProvider(pin.identity.providerId);
				const connected = !!provider && (provider.connectionStatus?.read(reader) ?? 'connected') === 'connected';
				const recovery = this.recoveries.get(pin);
				if (recovery && (recovery.ownerPresent !== !!session || recovery.provider !== provider || !enabled || !connected)) this.cancelRecovery(pin);
				if (!connected) { pin.wasLive = false; pin.reopenFailed = false; }
				const deleted = pin.wasInCatalog && !session && management.state === 'ready' && connected;
				if (session) { pin.wasInCatalog = true; }
				const chat = session?.chats.read(reader).find(chat => chat.threadId === pin.identity.chat.path.slice(1));
				if (deleted || session?.isArchived.read(reader) === true || chat?.isArchived.read(reader) === true || session?.agentTree.get() !== undefined && !chat) {
					this.cancelRecovery(pin);
					removed.add(pin);
					continue;
				}
				pin.chatTitle.set(chat?.title.read(reader) ?? session?.title.read(reader));
				const canvases = enabled && connected ? collection.createContext(pin.identity).canvases.read(reader) : undefined;
				const canvas = canvases?.find(canvas => canvas.instanceId === pin.identity.instanceId
					&& canvas.extensionId === pin.identity.extensionId && canvas.canvasId === pin.identity.canvasId);
				if (enabled && pin.wasLive && canvases !== undefined && !canvas) {
					this.cancelRecovery(pin);
					removed.add(pin);
					continue;
				}
				transaction(tx => {
					pin.canvas.set(canvas, tx);
					const pending = !enabled || this.recoveries.has(pin) || canvases === undefined && !pin.reopenFailed;
					pin.state.set(canvas ? PinnedCanvasState.Live : pending ? PinnedCanvasState.Pending : PinnedCanvasState.Unavailable, tx);
					pin.reconnecting.set(this.recoveries.has(pin) || enabled && canvases === undefined && !pin.reopenFailed, tx);
					if (canvas) { pin.title.set(canvas.title, tx); pin.wasLive = true; pin.reopenFailed = false; }
				});
			}
			if (removed.size) {
				const selected = this.selected.get();
				this.pins.set(this.pins.get().filter(pin => !removed.has(pin)));
				if (selected && removed.has(selected as Pin)) { views.hideCustomView(); }
			}
			this.save();
		}));
		const selectedOwner = derived(reader => {
			const pin = this.selected.read(reader);
			return !!pin && catalog.read(reader).some(session => session.sessionId === pin.identity.session.path.slice(1)
				&& (session.providerId ?? 'local-agent-host') === pin.identity.providerId);
		});
		const selectedProvider = derived(reader => {
			catalog.read(reader);
			const pin = this.selected.read(reader);
			return pin && providers.getProvider(pin.identity.providerId);
		});
		// Catalog entries are snapshots. Only owner availability and the provider's
		// lifetime can retire recovery; replacing a snapshot must not restart work.
		this._register(autorun(reader => {
			const pin = this.selected.read(reader) as Pin | undefined;
			const owner = selectedOwner.read(reader);
			const provider = selectedProvider.read(reader);
			if (pin && owner && provider && (provider.connectionStatus?.read(reader) ?? 'connected') === 'connected' && !pin.canvas.get()) {
				void this.reconnect(pin);
			}
		}));
		this._register(toDisposable(() => {
			for (const pin of this.recoveries.keys()) this.cancelRecovery(pin);
		}));
	}

	private restore(value: unknown): readonly Pin[] {
		if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.pins) || value.pins.length > MAX_PINNED_CANVASES
			|| Object.keys(value).some(key => !['version', 'pins'].includes(key))) { throw new TypeError('Invalid pinned Canvas state'); }
		const pins = value.pins.map(value => {
			if (!isRecord(value) || Object.keys(value).sort().join(',') !== 'canvasId,chat,extensionId,instanceId,providerId,session,title'
				|| Object.values(value).some(value => typeof value !== 'string' || !value || value.length > 4096)) { throw new TypeError('Invalid pinned Canvas identity'); }
			const session = URI.parse(value.session as string);
			const chat = URI.parse(value.chat as string);
			if (session.scheme !== 'ash-session' || chat.scheme !== 'ash-thread' || [session, chat].some(uri => !uri.path.startsWith('/') || uri.path.length < 2 || !!uri.authority || !!uri.query || !!uri.fragment) || !/^[A-Za-z0-9._-]{1,128}$/.test(value.instanceId as string)) { throw new TypeError('Invalid pinned Canvas owner'); }
			return new Pin({ providerId: value.providerId as string, session, chat, extensionId: value.extensionId as string, canvasId: value.canvasId as string, instanceId: value.instanceId as string }, value.title as string);
		});
		if (new Set(pins.map(pin => pin.id)).size !== pins.length) { throw new TypeError('Duplicate pinned Canvas identity'); }
		return pins;
	}

	private save(): void {
		this.storage.store(storageKey, JSON.stringify({
			version: 1, pins: this.pins.get().map(pin => ({
				...pin.identity, session: pin.identity.session.toString(), chat: pin.identity.chat.toString(), title: pin.title.get(),
			}))
		}), StorageScope.PROFILE, StorageTarget.USER);
	}

	getEntry(target: PinnedCanvasTarget, reader?: IReader): IPinnedCanvas | undefined {
		if (this.isDisposed) { return undefined; }
		return this.entries.read(reader).find(pin => 'identity' in target ? pin.id === target.id
			: pin.reference.read(reader) && getCanvasReferenceKey(pin.reference.read(reader)!) === getCanvasReferenceKey(target));
	}
	isPinned(reference: ICanvasReference, reader?: IReader): boolean { return !!this.getEntry(reference, reader); }
	isShown(reference: ICanvasReference, reader?: IReader): boolean {
		const pin = this.selected.read(reader);
		return !!pin && pin === this.getEntry(reference, reader);
	}
	getTrackedCanvas(reference: ICanvasReference, reader?: IReader): ICanvas | undefined { return this.getEntry(reference, reader)?.canvas.read(reader); }

	pin(reference: ICanvasReference): boolean {
		if (this.isDisposed || !this.enabled.get()) { return false; }
		if (this.isPinned(reference)) { return true; }
		const canvas = this.collection.createContext(reference).canvases.get()?.find(canvas => canvas.resource.toString() === reference.canvas.toString());
		if (!canvas?.instanceId || !canvas.extensionId || !canvas.canvasId) {
			this.notifications.warn(localize('pinnedCanvas.requiresIdentity', 'Only a registered extension Canvas can be pinned to the sidebar.'));
			return false;
		}
		if (this.pins.get().length >= MAX_PINNED_CANVASES) {
			this.notifications.warn(localize('pinnedCanvas.limit', 'You can pin up to {0} Canvases to the sidebar.', MAX_PINNED_CANVASES));
			return false;
		}
		const pin = new Pin({
			providerId: reference.providerId, session: reference.session, chat: reference.chat,
			extensionId: canvas.extensionId, canvasId: canvas.canvasId, instanceId: canvas.instanceId
		}, canvas.title);
		this.pins.set([...this.pins.get(), pin]);
		status(localize('pinnedCanvas.added', 'Added Canvas {0} to the sidebar.', canvas.title));
		return true;
	}

	unpin(target: PinnedCanvasTarget): void {
		const pin = this.getEntry(target);
		if (!pin) { return; }
		this.cancelRecovery(pin as Pin);
		if (this.selected.get() === pin) { this.views.hideCustomView(); }
		this.pins.set(this.pins.get().filter(candidate => candidate !== pin));
		status(localize('pinnedCanvas.removed', 'Removed Canvas {0} from the sidebar.', pin.title.get()));
	}
	async show(target: PinnedCanvasTarget, options?: { readonly preserveFocus?: boolean; }): Promise<void> {
		const pin = this.getEntry(target);
		if (pin) {
			this.views.showCustomView(PINNED_CANVAS_PAGE_ID, { state: pin.id, preserveFocus: options?.preserveFocus });
			if (!pin.canvas.get() && this.hasOwner(pin)) await this.reconnect(pin);
		}
	}
	async reconnect(target: PinnedCanvasTarget): Promise<void> {
		const pin = this.getEntry(target) as Pin | undefined;
		if (!pin) { return; }
		const existing = this.recoveries.get(pin);
		if (existing) return existing.promise;
		const ownerPresent = this.hasOwner(pin);
		const providerOwner = this.providers.getProvider(pin.identity.providerId);
		const cancellation = new CancellationTokenSource();
		const current = () => !cancellation.token.isCancellationRequested
			&& this.getEntry(pin) === pin && this.hasOwner(pin) === ownerPresent
			&& this.providers.getProvider(pin.identity.providerId) === providerOwner;
		const promise = Promise.resolve().then(async () => {
			using resources = new DisposableStore();
			const deadline = new Promise<never>((_, reject) => {
				resources.add(disposableTimeout(() => {
					reject(new Error(localize('pinnedCanvas.reopenTimeout', 'The Canvas did not reopen in time.')));
				}, 15_000));
			});
			const open = async () => {
				if (!current()) return;
				const provider = this.collection.createContext(pin.identity).definitionProvider;
				let definitions: CanvasDefinitionSnapshot;
				if (provider) {
					do {
						// An unsettled registry is not authoritative. Listen before listing so a
						// change during discovery can wake the retry under the same deadline.
						const changed = promiseWithResolvers<void>();
						using subscription = Event.once(provider.onDidChangeDefinitions)(changed.resolve);
						definitions = await raceCancellationError(provider.listCanvases(), cancellation.token);
						if (!current()) return;
						if (definitions === undefined) await raceCancellationError(changed.promise, cancellation.token);
					} while (definitions === undefined && current());
				}
				if (!current()) return;
				const definition = definitions?.find(definition => definition.extensionId === pin.identity.extensionId
					&& definition.canvasId === pin.identity.canvasId);
				if (!provider || !definition) throw new Error(localize('pinnedCanvas.unavailable', 'This Canvas is unavailable.'));
				await raceCancellationError(provider.openCanvas(definition, pin.identity.instanceId), cancellation.token);
				if (!current()) return;
				await raceCancellationError(new Promise<void>(resolve => {
					resources.add(autorun(reader => { if (pin.canvas.read(reader)) resolve(); }));
				}), cancellation.token);
			};
			try {
				await raceCancellationError(Promise.race([open(), deadline]), cancellation.token);
			} catch (error) {
				if (current()) {
					if (!pin.canvas.get()) {
						pin.reopenFailed = true;
						pin.state.set(PinnedCanvasState.Unavailable);
					}
					if (!isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error));
				}
			} finally {
				cancellation.dispose(true);
				if (this.recoveries.get(pin)?.promise === promise) {
					this.recoveries.delete(pin);
					if (pin.reopenFailed && !pin.canvas.get()) pin.state.set(PinnedCanvasState.Unavailable);
					pin.reconnecting.set(false);
				}
			}
		});
		this.recoveries.set(pin, { ownerPresent, provider: providerOwner, cancellation, promise });
		pin.reopenFailed = false;
		if (!pin.canvas.get()) pin.state.set(PinnedCanvasState.Pending);
		pin.reconnecting.set(true);
		return promise;
	}

	private hasOwner(pin: IPinnedCanvas): boolean {
		return this.management.sessions.some(session => session.sessionId === pin.identity.session.path.slice(1)
			&& (session.providerId ?? 'local-agent-host') === pin.identity.providerId);
	}

	private cancelRecovery(pin: Pin): void {
		const recovery = this.recoveries.get(pin);
		this.recoveries.delete(pin);
		recovery?.cancellation.cancel();
	}
	async goToChat(target: PinnedCanvasTarget): Promise<void> {
		const pin = this.getEntry(target);
		if (!pin) { return; }
		await this.sessions.openThread(pin.identity.session.path.slice(1), pin.identity.chat.path.slice(1));
	}
	async closeCanvas(target: PinnedCanvasTarget): Promise<void> {
		const pin = this.getEntry(target);
		const canvas = pin?.canvas.get();
		if (pin && canvas) {
			await this.collection.createContext(pin.identity).closeCanvas?.(canvas);
			// A delayed close may finish after this pin has rebound to a new lifetime.
			if (this.getEntry(pin) === pin && pin.canvas.get()?.resource.toString() === canvas.resource.toString()) { this.unpin(pin); }
		}
	}
}
