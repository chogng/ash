import { MainThreadLocalization } from '../../../api/browser/mainThreadLocalization.js';
import type { ExtensionClientSource, ExtensionHostReconcileMode, IExtensionHostApi, ExtensionHostClientHandler, ExtensionHostFleetSnapshot, ExtensionHostRuntime, JsonValue } from '../../../../platform/extensions/common/extensionHostApi.js';
import { normalizeExtensionHostInvocationRequest, normalizeExtensionHostPayload, normalizeExtensionHostSnapshot, normalizeExtensionHostRegistrations } from '../../../../platform/extensions/browser/extensionHostProtocol.js';
import { decodeAppServerServerRequestParams } from '../../../../../../.build/protocol/typescript/AppServerProtocolDecoder.js';
import { Disposable, DisposableMap, combinedDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Emitter } from '../../../../base/common/event.js';
import { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { IExtensionApi, type ExtensionDescriptor } from '../../../../platform/extensions/common/extensionApi.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import type { ExtensionClientHandler, ExtensionClientOperation } from '../../../api/common/extHost.protocol.js';
import type { HomeEffectHost } from './modSurface.js';
import type { HomeEffectTransfer } from './modAnimationProtocol.js';
import { modsExtensionPoint, validateHomeEffectPackage } from '../common/extensionManifest.js';
import type { BrowserExtensionHostRequest } from '../common/extensionHostProtocol.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { ILifecycleService, LifecyclePhase } from '../../lifecycle/common/lifecycle.js';

const BUILT_IN_SSH_EXTENSION_ID = 'ash.remote-ssh';

/** A package snapshot is executed in a window-owned Worker, never in the Workbench realm. */
export class WebWorkerExtensionHost extends Disposable implements IExtensionHostApi, HomeEffectHost {
	declare readonly _serviceBrand: undefined;
	public registerClientHandler(handler: ExtensionHostClientHandler): ReturnType<IExtensionHostApi['registerClientHandler']> {
		if (this.clientHandler) throw new Error('An extension client handler is already registered');
		const remote = this.remote.registerClientHandler(handler);
		this.clientHandler = handler as ExtensionClientHandler;
		return combinedDisposable(toDisposable(() => remote.dispose()), toDisposable(() => { this.clientHandler = undefined; }));
	}
	private clientHandler: ExtensionClientHandler | undefined;
	private readonly workers = this._register(new DisposableMap<string, BrowserExtensionWorker>());
	private readonly packageIdentities = new Map<string, string>();
	private readonly trustRequiredPackages = new Set<string>();
	private readonly requestedActivations = new Map<string, number>();
	private readonly changes = this._register(new Emitter<number>());
	private generation = 0;
	private snapshot: ExtensionHostFleetSnapshot = { generation: 1, extensions: [] };
	private refreshing: Promise<ExtensionHostFleetSnapshot> | undefined;
	private pendingMode: ExtensionHostReconcileMode | undefined;
	private localActivationQueued = false;
	private remoteSnapshot: ExtensionHostFleetSnapshot = { generation: 1, extensions: [] };
	private remoteRevision = 0;
	private remoteConnectionRevision = 0;

	private readonly remote: IExtensionHostApi;

	constructor(
		@IExtensionApi private readonly extensions: IExtensionApi,
		@IAgentConnection { extensionHost: remote }: Pick<IAgentConnection, '_serviceBrand' | 'extensionHost'>,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
		@ILifecycleService private readonly lifecycle: ILifecycleService,
	) {
		super();
		this.remote = remote;
		if (lifecycle.phase < LifecyclePhase.Eventually) {
			void lifecycle.when(LifecyclePhase.Eventually).then(() => {
				if (!this.isDisposed && this.snapshot.extensions.some(isDeferredImageProvider)) this.changes.fire(++this.snapshotGeneration);
			});
		}
		this._register(trust.onDidChangeTrustedFolders(() => {
			// Invalidated permissions fail closed, including Workers still awaiting activation.
			for (const id of this.trustRequiredPackages) {
				this.workers.deleteAndDispose(id);
				this.packageIdentities.delete(id);
				this.requestedActivations.delete(id);
			}
			this.snapshot = { ...this.snapshot, extensions: this.snapshot.extensions.filter(runtime => !this.trustRequiredPackages.has(runtime.id)) };
			this.trustRequiredPackages.clear();
			this.changes.fire(++this.snapshotGeneration);
			// A refresh can preserve the trust boolean, so transition participants alone
			// cannot restore Workers after an invalidated permission projection settles.
			// Disconnect also invalidates trust. Retire Workers immediately, but wait
			// for the new connection's trust projection before reading its catalog.
			const revision = this.remoteConnectionRevision;
			void trust.resolveWorkspaceTrust().then(async () => {
				if (this.isDisposed || revision !== this.remoteConnectionRevision) return;
				const state = await this.remote.getConnectionState();
				if (state !== 'ready' || revision !== this.remoteConnectionRevision || this.isDisposed) return;
				this.pendingMode = 'refresh';
				await this.reconcile('refresh');
			}).catch(error => {
				if (revision === this.remoteConnectionRevision && !this.isDisposed) console.error('Browser extension trust refresh failed', error);
			});
		}));
		this._register(trust.addWorkspaceTrustTransitionParticipant({
			participate: async () => {
				this.pendingMode = 'refresh';
				await this.reconcile('refresh');
			}
		}));
		if (extensions.onDidChange) {
			this._register(extensions.onDidChange(() => {
				this.pendingMode ??= 'restartFailed';
				void this.reconcile('restartFailed').catch(error => console.error('Browser extension enablement refresh failed', error));
			}));
		}
		const changes = remote.onDidChange(() => { void this.refreshRemote().catch(error => console.error('Extension Host refresh failed', error)); });
		this._register(toDisposable(() => changes.dispose()));
		const connection = remote.onConnectionState(state => {
			this.remoteConnectionRevision++;
			if (state === 'ready') void this.refreshRemote().catch(error => console.error('Extension Host refresh failed', error));
			else { this.remoteRevision++; this.remoteSnapshot = { generation: 1, extensions: [] }; this.changes.fire(++this.snapshotGeneration); }
		});
		this._register(toDisposable(() => connection.dispose()));
	}
	private snapshotGeneration = 1;

	public start(environment: Readonly<Record<string, string | null>>): Promise<ExtensionHostFleetSnapshot> { return this.remote.start(environment); }
	public async isAvailable(): Promise<boolean> { return true; }
	public async getConnectionState(): Promise<'ready'> { return 'ready'; }
	public onDidChange(listener: (generation: number) => void): ReturnType<IExtensionHostApi['onDidChange']> { return this.changes.event(listener); }
	public onConnectionState(): ReturnType<IExtensionHostApi['onConnectionState']> { return Disposable.None; }
	public async list(): Promise<ExtensionHostFleetSnapshot> {
		const local = this.lifecycle.phase < LifecyclePhase.Eventually
			? this.snapshot.extensions.filter(runtime => !isDeferredImageProvider(runtime))
			: this.snapshot.extensions;
		return { generation: this.snapshotGeneration, extensions: [...local, ...this.remoteSnapshot.extensions] };
	}

	private async refreshRemote(mode?: ExtensionHostReconcileMode): Promise<void> {
		const revision = ++this.remoteRevision;
		if (await this.remote.getConnectionState() !== 'ready' || !await this.remote.isAvailable()) return;
		const snapshot = mode ? await this.remote.reconcile(mode) : await this.remote.list();
		this.assertNotDisposed();
		if (revision !== this.remoteRevision) return;
		this.acceptRemoteSnapshot(snapshot);
	}

	private acceptRemoteSnapshot(snapshot: ExtensionHostFleetSnapshot): void {
		if (snapshot.generation < this.remoteSnapshot.generation) { return; }
		for (const runtime of snapshot.extensions) {
			assertRemoteResolverOwnership(runtime, runtime.id === BUILT_IN_SSH_EXTENSION_ID);
		}
		const localIds = new Set(this.snapshot.extensions.map(runtime => runtime.id));
		if (snapshot.extensions.some(runtime => localIds.has(runtime.id))) throw new Error('An extension cannot be active in two hosts');
		this.remoteSnapshot = snapshot;
		// The queued catalog read may revoke a local runtime activated by the current pass.
		if (!this.pendingMode) { this.changes.fire(++this.snapshotGeneration); }
	}

	public reconcile(mode: ExtensionHostReconcileMode): Promise<ExtensionHostFleetSnapshot> {
		this.assertNotDisposed();
		if (!this.refreshing) this.pendingMode = mode;
		return this.drainWhenIdle();
	}

	private drainWhenIdle(): Promise<ExtensionHostFleetSnapshot> {
		if (!this.refreshing) {
			this.refreshing = this.drainReconciles();
			void this.refreshing.finally(() => { this.refreshing = undefined; }).catch(() => undefined);
		}
		return this.refreshing;
	}

	private async drainReconciles(): Promise<ExtensionHostFleetSnapshot> {
		while (this.pendingMode || this.localActivationQueued) {
			const mode = this.pendingMode;
			this.pendingMode = undefined;
			this.localActivationQueued = false;
			await this.activate(mode);
		}
		return this.list();
	}

	public async activateByEvent(request: Parameters<IExtensionHostApi['activateByEvent']>[0]): Promise<ExtensionHostFleetSnapshot> {
		this.assertNotDisposed();
		const local = this.snapshot.extensions.find(runtime => runtime.id === request.extensionId);
		if (local) {
			if (local.activationGeneration !== request.activationGeneration) {
				throw new Error(localize('extensionHost.browser.retired', 'Browser extension invocation belongs to a retired activation'));
			}
			if (local.lifecycle !== 'dormant') return this.list();
			if (this.lifecycle.phase < LifecyclePhase.Eventually && isDeferredImageProvider(local)) throw new CancellationError();
			const event = request.event;
			const activation = local.activation!;
			const matches = event.type === 'language' ? activation.events.some(declared => declared === 'onLanguage' || declared === `onLanguage:${event.languageId}`)
				: event.type === 'command' ? activation.commands.some(command => command.command === event.command) && activation.events.includes(`onCommand:${event.command}`)
					: event.type === 'capability' && activation.events.includes(`onCapability:${event.capability}`);
			if (!matches) {
				throw new TypeError('Browser extension does not declare the requested activation');
			}
			if (!this.refreshing || this.requestedActivations.get(local.id) !== local.activationGeneration) {
				this.requestedActivations.set(local.id, local.activationGeneration);
				this.localActivationQueued = true;
			}
			return this.drainWhenIdle();
		}
		const connectionRevision = this.remoteConnectionRevision;
		const activated = await this.remote.activateByEvent(request);
		this.assertNotDisposed();
		if (connectionRevision !== this.remoteConnectionRevision) {
			throw new Error(localize('extensionHost.browser.retired', 'Browser extension invocation belongs to a retired activation'));
		}
		// The activation reply is a complete fleet. Retire in-flight older reads so first use
		// cannot return dormant metadata while a notification refresh is still pending.
		this.remoteRevision++;
		this.acceptRemoteSnapshot(activated);
		return this.list();
	}

	public attachHomeEffect(source: ExtensionClientSource, registrationId: string, canvas: OffscreenCanvas, port: MessagePort): void {
		const worker = this.workers.get(source.extensionId);
		const owner = this.snapshot.extensions.find(extension => extension.id === source.extensionId);
		if (!worker || worker.homeRegistration !== registrationId || owner?.lifecycle !== 'ready'
			|| owner.activationGeneration !== source.activationGeneration || owner.incarnation !== source.incarnation) {
			throw new Error(localize('extensionHost.browser.retired', 'Browser extension invocation belongs to a retired activation'));
		}
		worker.attachHomeEffect(canvas, port);
	}

	public async invoke(request: Parameters<IExtensionHostApi['invoke']>[0], signal: AbortSignal): Promise<JsonValue> {
		this.assertNotDisposed();
		const normalized = normalizeExtensionHostInvocationRequest(request);
		if (this.remoteSnapshot.extensions.some(extension => extension.id === normalized.extensionId)) return this.remote.invoke(normalized, signal);
		const worker = this.workers.get(normalized.extensionId);
		const runtime = this.snapshot.extensions.find(extension => extension.id === normalized.extensionId);
		if (!worker || worker.homeRegistration || runtime?.lifecycle !== 'ready' || runtime.activationGeneration !== normalized.activationGeneration || runtime.incarnation !== normalized.incarnation) {
			throw new Error(localize('extensionHost.browser.retired', 'Browser extension invocation belongs to a retired activation'));
		}
		return worker.request({ type: 'invoke', request: normalized }, normalized.deadlineUnixMillis, signal);
	}

	private async activate(mode: ExtensionHostReconcileMode | undefined): Promise<ExtensionHostFleetSnapshot> {
		// workspaceResolved precedes transition participants; waiting for initialization
		// here would deadlock the first trusted startup participant.
		await this.trust.workspaceResolved;
		this.assertNotDisposed();
		const generation = ++this.generation;
		// Reconcile runtime instances against the authoritative package snapshot.
		// Source discovery belongs to package/theme refresh, not each host startup;
		// a cached backend read still observes managed updates and connection changes.
		const catalog = await this.extensions.list('cached');
		this.assertNotDisposed();
		const candidates = catalog.extensions.flatMap(extension => {
			if (extension.sourceKind !== 'builtIn') { return []; }
			const manifest = JSON.parse(extension.manifestJson);
			return typeof manifest.browser === 'string' && this.canRun(manifest) ? [{ extension, manifest }] : [];
		});
		const packages = new Map(candidates.map(({ extension }) => [extension.id, browserPackageIdentity(extension)]));
		for (const [id, identity] of this.packageIdentities) {
			if (packages.get(id) === identity) continue;
			this.packageIdentities.delete(id);
			this.requestedActivations.delete(id);
			this.trustRequiredPackages.delete(id);
		}
		const retained = this.snapshot.extensions.filter(runtime => this.packageIdentities.has(runtime.id) && (runtime.lifecycle !== 'ready' || this.workers.has(runtime.id)));
		const retainedIds = new Set(retained.map(runtime => runtime.id));
		const retired: BrowserExtensionWorker[] = [];
		for (const [id] of this.workers) {
			if (!retainedIds.has(id)) {
				retired.push(this.workers.deleteAndLeak(id)!);
			}
		}
		// Revoke changed owners before cleanup or replacement can reuse their SCM identities.
		// An ordinary refresh (including remote first-use activation) keeps unchanged Workers.
		if (retained.length !== this.snapshot.extensions.length) {
			this.snapshot = { ...this.snapshot, extensions: retained };
			this.changes.fire(++this.snapshotGeneration);
		}
		await Promise.all(retired.map(worker => worker.close()));
		this.assertNotDisposed();
		const runtimes: ExtensionHostRuntime[] = [];
		for (const { extension, manifest: declaration } of candidates) {
			if (!this.canRun(declaration)) continue;
			const previous = this.snapshot.extensions.find(runtime => runtime.id === extension.id);
			if (previous?.lifecycle === 'ready') { runtimes.push(previous); continue; }
			const activationGeneration = previous?.activationGeneration ?? generation;
			const activation = browserActivation(declaration);
			if (!mode && (!activation || previous?.lifecycle === 'failed')) {
				if (previous) runtimes.push(previous);
				continue;
			}
			if (activation && this.requestedActivations.get(extension.id) !== activationGeneration) {
				this.packageIdentities.set(extension.id, packages.get(extension.id)!);
				if (!supportsUntrustedWorkspace(declaration)) this.trustRequiredPackages.add(extension.id);
				runtimes.push(previous ?? normalizeExtensionHostSnapshot({
					generation, extensions: [{
						...runtimeIdentity(extension, generation), incarnation: null, lifecycle: 'dormant',
						activation, failure: null, registrations: [],
					}],
				}).extensions[0]!);
				continue;
			}
			const localization = this.instantiation.createInstance(MainThreadLocalization);
			const manifest = JSON.parse(await localization.localizeManifest(extension.id, extension.manifestJson, catalog.generation));
			if (typeof manifest.browser !== 'string') { continue; }
			let worker: BrowserExtensionWorker | undefined;
			try {
				if (extension.id === BUILT_IN_SSH_EXTENSION_ID) { throw new TypeError(localize('extensionHost.browser.productSsh', 'The product SSH extension must execute as a Rust provider')); }
				const homeRegistration = manifest.contributes?.mods
					? validateHomeEffectPackage(manifest, manifest.contributes, modsExtensionPoint.validate(manifest.contributes.mods))
					: undefined;
				const path = manifest.browser.replace(/^\.\//, '');
				const source = await this.extensions.resources.readExtensionResourceBytes({ generation: catalog.generation, extensionId: extension.id, path });
				this.assertNotDisposed();
				if (!this.canRun(manifest)) { continue; }
				if (activation && previous?.lifecycle === 'dormant' && this.pendingMode) {
					// A package change arrived during the read. Revalidate the requested
					// activation against the queued catalog before executing its bytes.
					runtimes.push(previous);
					continue;
				}
				worker = this.instantiation.createInstance(BrowserExtensionWorker, extension.id, source, async (message: unknown, signal: AbortSignal) => {
					if (this.workers.get(extension.id) !== worker) {
						throw new Error(localize('extensionHost.browser.retired', 'Browser extension invocation belongs to a retired activation'));
					}
					const operation = message as ExtensionClientOperation;
					if (!this.clientHandler) throw new Error('No extension client handler is registered');
					const result = await this.clientHandler(operation, signal, { extensionId: extension.id, activationGeneration, incarnation: generation });
					if (this.workers.get(extension.id) !== worker) {
						throw new Error(localize('extensionHost.browser.retired', 'Browser extension invocation belongs to a retired activation'));
					}
					if (operation.operation === 'setStatusBarEntries' && result.result === 'done' && !signal.aborted) {
						// Reconnect snapshots retain only the current acknowledged value, never activation's old arguments.
						this.snapshot = {
							...this.snapshot, extensions: this.snapshot.extensions.map(runtime => runtime.id !== extension.id || runtime.incarnation !== generation ? runtime : {
								...runtime, registrations: runtime.registrations.map(registration => registration.kind === 'statusBar' && registration.registrationId === operation.registrationId && operation.revision > registration.revision
									? { ...registration, revision: operation.revision, entries: operation.entries } : registration),
							})
						};
						// The client already applied this value. Publishing a fleet change before
						// the Worker receives its reply would invalidate the originating command.
						this.snapshotGeneration++;
					}
					if (operation.operation === 'scmUpdate' && result.result === 'done' && !signal.aborted) {
						this.snapshot = { ...this.snapshot, extensions: this.snapshot.extensions.map(runtime => runtime.id !== extension.id || runtime.incarnation !== generation ? runtime : { ...runtime, registrations: runtime.registrations.map(registration => registration.kind === 'sourceControl' && registration.registrationId === operation.registrationId && operation.revision > registration.revision ? { ...registration, revision: operation.revision, providers: operation.providers } : registration) }) };
						this.snapshotGeneration++;
					}
					return result;
				}, homeRegistration);
				this.workers.set(extension.id, worker);
				if (!supportsUntrustedWorkspace(manifest)) { this.trustRequiredPackages.add(extension.id); }
				worker.onDidChangeRegistrations(() => {
					if (this.workers.get(extension.id) !== worker) return;
					const current = this.snapshot.extensions.find(runtime => runtime.id === extension.id && runtime.incarnation === generation);
					// Activation publishes its latest transport snapshot below, including
					// changes that arrive while a sibling package is still starting.
					if (!current) return;
					const registrations = worker!.takeRegistrationSnapshot();
					if (!registrations) return;
					try {
						const updated = Object.freeze({ ...current, registrations });
						assertRemoteResolverOwnership(updated, false);
						this.snapshot = { generation: this.snapshot.generation + 1, extensions: this.snapshot.extensions.map(runtime => runtime === current ? updated : runtime) };
						this.changes.fire(++this.snapshotGeneration);
					} catch (error) { this.retire(extension.id, generation, error as Error); }
				});
				let initialization: JsonValue = null, configuration: JsonValue = null;
				if (!homeRegistration) {
					if (!this.clientHandler) throw new Error('No extension client handler is registered');
					const initialized = await this.clientHandler({ operation: 'readInitialization' }, new AbortController().signal, { extensionId: extension.id, activationGeneration, incarnation: generation });
					if (initialized.result !== 'initialization') throw new Error('Invalid extension initialization');
					if (this.workers.get(extension.id) !== worker) { continue; }
					initialization = normalizeExtensionHostPayload(initialized.initialization);
					configuration = normalizeExtensionHostPayload({
						commands: manifest.contributes?.commands ?? [], extensionId: extension.id, extensionPath: '/', pathSeparator: '/',
						manifest, debuggers: manifest.contributes?.debuggers ?? [],
					});
				}
				const registrations = await worker.request({
					type: 'activate', homeRegistration, entryPoint: worker.entryPoint, language: getNLSLanguage(), extensionId: extension.id, initialization, configuration,
				}, Date.now() + 30_000);
				this.assertNotDisposed();
				if (this.workers.get(extension.id) !== worker) { continue; }
				const runtime = normalizeExtensionHostSnapshot({ generation, extensions: [{ ...runtimeIdentity(extension, generation), activationGeneration, lifecycle: 'ready', failure: null, registrations }] }).extensions[0]!;
				const [registration] = runtime.registrations;
				if (homeRegistration && (runtime.registrations.length !== 1 || registration?.kind !== 'dataChannel'
					|| registration.registrationId !== homeRegistration || registration.channelId !== 'mod.ui.v1')) {
					throw new TypeError('Invalid home effect registration');
				}
				assertRemoteResolverOwnership(runtime, false);
				worker.onDidFail(error => this.retire(extension.id, generation, error));
				this.packageIdentities.set(extension.id, packages.get(extension.id)!);
				runtimes.push(runtime);
			} catch (error) {
				const revoked = worker !== undefined && this.workers.get(extension.id) !== worker;
				this.workers.deleteAndDispose(extension.id);
				if (this.isDisposed) { throw error; }
				if (revoked || !this.canRun(manifest)) { continue; }
				this.packageIdentities.set(extension.id, packages.get(extension.id)!);
				if (!supportsUntrustedWorkspace(manifest)) this.trustRequiredPackages.add(extension.id);
				runtimes.push({ ...runtimeIdentity(extension, generation), activationGeneration, lifecycle: 'failed', failure: { code: 'activationFailed', message: String(error), incarnation: generation }, registrations: [] });
			}
		}
		// Background SCM/status-bar publication can advance a retained runtime while another
		// package activates. Carry its latest acknowledged registrations into the complete fleet.
		this.snapshot = Object.freeze({
			generation: this.snapshot.generation + 1, extensions: Object.freeze(runtimes.filter(runtime => this.packageIdentities.has(runtime.id) && (runtime.lifecycle !== 'ready' || this.workers.has(runtime.id))).map(runtime => {
				const current = this.snapshot.extensions.find(candidate => candidate.id === runtime.id && candidate.incarnation === runtime.incarnation) ?? runtime;
				const registrations = this.workers.get(runtime.id)?.takeRegistrationSnapshot();
				const updated = registrations ? Object.freeze({ ...current, registrations }) : current;
				assertRemoteResolverOwnership(updated, false);
				return updated;
			}))
		});
		this.snapshotGeneration++;
		if (mode) await this.refreshRemote(mode);
		if (!this.pendingMode && !this.localActivationQueued) { this.changes.fire(++this.snapshotGeneration); }
		return this.list();
	}

	private canRun(manifest: { capabilities?: { untrustedWorkspaces?: { supported?: unknown; }; }; }): boolean {
		return this.trust.isWorkspaceTrusted() || supportsUntrustedWorkspace(manifest);
	}

	private retire(id: string, incarnation: number, error: Error): void {
		const runtime = this.snapshot.extensions.find(extension => extension.id === id);
		if (!runtime || runtime.incarnation !== incarnation) { return; }
		this.workers.deleteAndDispose(id);
		this.snapshot = {
			generation: this.snapshot.generation + 1,
			extensions: this.snapshot.extensions.map(extension => extension.id === id
				? { ...extension, lifecycle: 'failed', failure: { code: 'hostExited', message: error.message, incarnation: extension.incarnation }, registrations: [] }
				: extension),
		};
		this.changes.fire(++this.snapshotGeneration);
	}
}

/** Publishing these declarations installs commands and menus. Language providers may serve restored editors. */
function isDeferredImageProvider(runtime: ExtensionHostRuntime): boolean {
	const events = runtime.lifecycle === 'dormant' ? runtime.activation?.events : undefined;
	return !!events?.includes('onCapability:image.editor.v1')
		&& events.every(event => event === 'onCapability:image.editor.v1' || event.startsWith('onCommand:'));
}

function browserActivation(manifest: { activationEvents?: unknown; contributes?: { commands?: unknown; }; }): ExtensionHostRuntime['activation'] {
	const events = manifest.activationEvents;
	if (!Array.isArray(events) || !events.length) return undefined;
	const declared: unknown = manifest.contributes?.commands;
	const commands: { command: string; title: string; }[] = [];
	if (declared !== undefined) {
		if (!Array.isArray(declared) || !events.includes('onCapability:image.editor.v1')) return undefined;
		for (const entry of declared) {
			if (typeof entry?.command !== 'string' || typeof entry.title !== 'string' || !events.includes(`onCommand:${entry.command}`)) return undefined;
			commands.push({ command: entry.command, title: entry.title });
		}
	}
	// A browser provider can sleep only when all of its declared consumers can wake it.
	if (!events.every(event => typeof event === 'string' && (event === 'onLanguage' || /^onLanguage:[\w.-]+$/u.test(event)
		|| event === 'onCapability:image.editor.v1' || commands.some(command => event === `onCommand:${command.command}`)))) return undefined;
	return { events, commands };
}

function supportsUntrustedWorkspace(manifest: { capabilities?: { untrustedWorkspaces?: { supported?: unknown; }; }; }): boolean {
	const supported = manifest.capabilities?.untrustedWorkspaces?.supported;
	// Limited providers own their restrictions; privileged operations still use host permissions.
	return supported === true || supported === 'limited';
}

type WorkerRequest = Omit<Extract<BrowserExtensionHostRequest, { type: 'activate'; }>, 'id'> | Omit<Extract<BrowserExtensionHostRequest, { type: 'invoke'; }>, 'id'> | Omit<Extract<BrowserExtensionHostRequest, { type: 'deactivate'; }>, 'id'>;

class BrowserExtensionWorker extends Disposable {
	private readonly failures = this._register(new Emitter<Error>());
	public readonly onDidFail = this.failures.event;
	private readonly registrationChanges = this._register(new Emitter<void>());
	readonly onDidChangeRegistrations = this.registrationChanges.event;
	private registrationRevision = 0;
	private registrationSnapshot: ExtensionHostRuntime['registrations'] | undefined;
	// Buffer only until the fleet consumes the message. Keeping a second snapshot
	// would later overwrite acknowledged SCM/status-bar revisions during refresh.
	takeRegistrationSnapshot(): ExtensionHostRuntime['registrations'] | undefined {
		const snapshot = this.registrationSnapshot;
		this.registrationSnapshot = undefined;
		return snapshot;
	}
	public readonly entryPoint: string;
	private readonly worker: Worker;
	private nextId = 1;
	private readonly pending = new Map<number, { resolve(value: JsonValue): void; reject(error: Error): void; }>();

	constructor(extensionId: string, source: Uint8Array, clientHandler: (operation: unknown, signal: AbortSignal) => ReturnType<ExtensionHostClientHandler>, readonly homeRegistration: string | undefined) {
		super();
		const clients = new Map<number, AbortController>();
		const webviewResources = this._register(new DisposableMap<string>());
		const lifetime = new AbortController();
		this._register(toDisposable(() => { lifetime.abort(); for (const client of clients.values()) client.abort(); clients.clear(); }));
		this.entryPoint = URL.createObjectURL(new Blob([Uint8Array.from(source)], { type: 'text/javascript' }));
		this._register(toDisposable(() => URL.revokeObjectURL(this.entryPoint)));
		this.worker = new Worker(new URL('../../../api/worker/extensionHostWorker.ts', import.meta.url), { type: 'module', name: `Ash Web Extension Host: ${extensionId}` });
		this._register(toDisposable(() => {
			this.worker.terminate();
			for (const pending of this.pending.values()) { pending.reject(new Error(localize('extensionHost.browser.stopped', 'Browser extension Worker stopped'))); }
			this.pending.clear();
		}));
		const onMessage = (event: MessageEvent): void => {
			const message = event.data;
			// A decoration can only acknowledge activation and teardown. Its port carries hit regions.
			if (homeRegistration && message?.type !== undefined) {
				this.fail(new TypeError('Home effects cannot request extension host operations'));
				return;
			}
			if (message?.type === 'registrationsChanged') {
				try {
					const payload = normalizeExtensionHostPayload(message.snapshot);
					if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TypeError('Invalid browser registration snapshot');
					const value = payload as Readonly<Record<string, JsonValue>>;
					if (Object.keys(value).sort().join(',') !== 'registrations,revision' || !Number.isSafeInteger(value.revision) || (value.revision as number) <= 0 || !Array.isArray(value.registrations)) throw new TypeError('Invalid browser registration snapshot');
					if ((value.revision as number) <= this.registrationRevision) return;
					this.registrationSnapshot = normalizeExtensionHostRegistrations(value.registrations);
					this.registrationRevision = value.revision as number;
					this.registrationChanges.fire();
				} catch (error) { this.fail(error as Error); }
				return;
			}
			if (message?.type === 'webviewResource') {
				if (typeof message.url !== 'string' || !URL.canParse(message.url) || !message.url.startsWith('blob:') || new URL(message.url).origin !== new URL(this.entryPoint).origin) {
					this.fail(new TypeError('Invalid extension webview resource URL'));
					return;
				}
				const url = message.url;
				webviewResources.set(url, toDisposable(() => URL.revokeObjectURL(url)));
				return;
			}
			if (message?.type === 'releaseWebviewResource') {
				if (typeof message.url !== 'string' || !webviewResources.has(message.url)) {
					this.fail(new TypeError('Unknown extension webview resource URL'));
					return;
				}
				webviewResources.deleteAndDispose(message.url);
				return;
			}
			if (message?.type === 'clientCancel') {
				const client = clients.get(message.id);
				clients.delete(message.id);
				client?.abort();
				return;
			}
			if (message?.type === 'clientRequest') {
				if (!Number.isSafeInteger(message.id) || message.id <= 0 || clients.has(message.id) || clients.size >= 32) {
					this.fail(new TypeError('Invalid browser extension client request ID'));
					return;
				}
				const client = new AbortController();
				clients.set(message.id, client);
				void (async (): Promise<JsonValue> => {
					const payload = normalizeExtensionHostPayload(message.request);
					// The generated Rust contract validates both Worker and backend client requests.
					// These fields validate shape only; the window binding supplies the actual fence.
					const browserOperation = normalizeBrowserClientOperation(payload);
					if (browserOperation) { return await clientHandler(browserOperation, AbortSignal.any([lifetime.signal, client.signal])) as unknown as JsonValue; }
					const { operation } = decodeAppServerServerRequestParams('extensionClient/request', { extensionId, activationGeneration: 1, incarnation: 1, operation: payload });
					if (operation.operation === 'readWorkspaceFile') throw new TypeError('Workspace file requests belong to the backend');
					return await clientHandler(operation, AbortSignal.any([lifetime.signal, client.signal])) as unknown as JsonValue;
				})().then(normalizeExtensionHostPayload).then(result => {
					clients.delete(message.id);
					if (client.signal.aborted) return;
					if (!this.isDisposed) this.worker.postMessage({ type: 'commandResult', id: message.id, success: true, result });
				}, error => {
					clients.delete(message.id);
					if (client.signal.aborted) return;
					if (!this.isDisposed) this.worker.postMessage({ type: 'commandResult', id: message.id, success: false, error: String(error) });
				});
				return;
			}

			if (!message || !Number.isSafeInteger(message.id) || typeof message.success !== 'boolean') { this.fail(new Error(localize('extensionHost.browser.invalidResponse', 'Invalid browser extension Worker response'))); return; }
			const pending = this.pending.get(message.id);
			if (!pending) { return; }
			if (message.success) {
				try { pending.resolve(normalizeExtensionHostPayload(message.result)); } catch (error) { pending.reject(error as Error); }
			} else { pending.reject(new Error(String(message.error))); }
		};
		const onError = (event: ErrorEvent): void => { this.fail(new Error(event.message)); };
		this.worker.addEventListener('message', onMessage);
		this.worker.addEventListener('error', onError);
		this._register(toDisposable(() => { this.worker.removeEventListener('message', onMessage); this.worker.removeEventListener('error', onError); }));
	}

	attachHomeEffect(canvas: OffscreenCanvas, port: MessagePort): void {
		this.assertNotDisposed();
		this.worker.postMessage({ type: 'homeEffect', canvas, port } satisfies HomeEffectTransfer, [canvas, port]);
	}

	public async close(): Promise<void> {
		if (this.isDisposed) return;
		// Refresh allows extension cleanup; a blocked callback cannot keep the old Worker alive.
		try { await this.request({ type: 'deactivate' }, Date.now() + 1_000); }
		catch (error) { console.error('Browser extension cleanup failed', error); }
		finally { this.dispose(); }
	}

	public request(request: WorkerRequest, deadline: number, signal?: AbortSignal): Promise<JsonValue> {
		this.assertNotDisposed();
		if (signal?.aborted) { return Promise.reject(new DOMException(localize('extensionHost.browser.cancelled', 'Browser extension invocation cancelled'), 'AbortError')); }
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const cleanup = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); this.pending.delete(id); };
			// Keep the deadline until the Worker acknowledges cancellation; an uncooperative handler must be stopped.
			const onAbort = (): void => { this.worker.postMessage({ id: this.nextId++, type: 'cancel', invocationId: id } satisfies BrowserExtensionHostRequest); reject(new DOMException(localize('extensionHost.browser.cancelled', 'Browser extension invocation cancelled'), 'AbortError')); };
			const timer = setTimeout(() => { this.fail(new Error(localize('extensionHost.browser.deadline', 'Browser extension invocation deadline elapsed'))); }, Math.max(0, deadline - Date.now()));
			this.pending.set(id, { resolve: value => { cleanup(); resolve(value); }, reject: error => { cleanup(); reject(error); } });
			signal?.addEventListener('abort', onAbort, { once: true });
			this.worker.postMessage({ ...request, id } satisfies BrowserExtensionHostRequest);
		});
	}

	private fail(error: Error): void {
		for (const pending of this.pending.values()) { pending.reject(error); }
		this.failures.fire(error);
		this.dispose();
	}
}

function assertRemoteResolverOwnership(runtime: ExtensionHostRuntime, builtInSsh: boolean): void {
	// The backend admits this identity only from its authorized Rust executable. Worker packages
	// cannot acquire the reserved prefix, even if their catalog provenance is built-in.
	if (!builtInSsh && runtime.registrations.some(registration => (registration.kind === 'remoteAuthorityResolver' || registration.kind === 'remoteConnectionResolver') && registration.authorityPrefix === 'ssh')) {
		throw new TypeError('Remote ssh prefix belongs to the built-in SSH extension');
	}
}

function browserPackageIdentity(extension: ExtensionDescriptor): string {
	return JSON.stringify([extension.id, extension.version, extension.packageSha256, extension.manifestSha256, extension.sourceKind, extension.extensionLocation, extension.targetPlatform]);
}

function runtimeIdentity(extension: ExtensionDescriptor, generation: number): Omit<ExtensionHostRuntime, 'lifecycle' | 'failure' | 'registrations'> {
	return { id: extension.id, version: extension.version, packageDigest: extension.packageSha256, runtimeApiVersion: 1, activationGeneration: generation, incarnation: generation, stderr: '', outputEvents: [] };
}

function normalizeBrowserClientOperation(value: JsonValue): ExtensionClientOperation | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) { return undefined; }
	const input = value as Record<string, JsonValue>;
	const identifier = (entry: JsonValue): string => {
		if (typeof entry !== 'string' || !entry || entry.length > 256 || entry.includes('\0')) { throw new TypeError('Invalid browser extension identifier'); }
		return entry;
	};
	if (input.operation === 'scmUpdate') {
		if (!Number.isSafeInteger(input.revision) || Number(input.revision) < 1 || !Array.isArray(input.providers) || input.providers.length > 128) { throw new TypeError('Invalid SCM update'); }
		return { operation: 'scmUpdate', registrationId: identifier(input.registrationId), revision: Number(input.revision), providers: input.providers };
	}
	if (input.operation === 'backendRequest') { return { operation: 'backendRequest', capability: identifier(input.capability), method: identifier(input.method), params: input.params }; }
	if (input.operation === 'editorOperation') { return { operation: 'editorOperation', payload: normalizeExtensionHostPayload(input.payload) }; }
	if (input.operation === 'backendState') {
		if (!Number.isSafeInteger(input.after) || Number(input.after) < 0) { throw new TypeError('Invalid backend event cursor'); }
		return { operation: 'backendState', capability: identifier(input.capability), after: Number(input.after) };
	}
	return undefined;
}
