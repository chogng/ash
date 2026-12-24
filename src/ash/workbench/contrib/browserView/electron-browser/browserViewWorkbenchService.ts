import { Disposable, DisposableMap, DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Action } from '../../../../base/common/actions.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { Emitter } from '../../../../base/common/event.js';
import { extUri } from '../../../../base/common/resources.js';
import { getWindowId } from '../../../../base/browser/window.js';
import { GroupDirection } from '../../../services/editor/common/editorGroupsService.js';
import { IAgentHostConnectionsService } from '../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import {
	IBrowserViewService, getBrowserViewSessionNetwork, getBrowserViewSessionAffinity,
	type BrowserViewEvent, type IBrowserViewCreateOptions, type IBrowserViewInfo,
	type IBrowserViewOwner, type IBrowserViewNetwork, type IBrowserViewSessionOptions,
} from '../../../../platform/browserView/common/browserView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import { IEditorPartsService } from '../../../browser/parts/editor/editorParts.js';
import { IEditorService, type EditorOpenOptions, type EditorOpenTarget } from '../../../services/editor/common/editorService.js';
import { BrowserEditor } from './browserEditor.js';
import { BrowserEditorInput, type IBrowserEditorInputData } from '../common/browserEditorInput.js';
import { BrowserNewTabPlacementSettingId, BrowserViewModel, type BrowserNewTabPlacement, type IBrowserViewNetworkResolver, type IBrowserViewNetworkStatus, type IBrowserViewOpenOptions, type IBrowserViewContextualFilter, type IBrowserViewFilterContext, type IBrowserViewOpenHandler, type IBrowserViewWorkbenchService, type IBrowserViewWorkbenchCreateOptions } from '../common/browserView.js';
import { IsSessionsWindowContext } from '../../../common/contextkeys.js';
import { IDialogsModel, type IDialogHandle } from '../../../common/dialogs.js';
import { DialogResult, DialogSeverity } from '../../../../platform/dialogs/common/dialogs.js';
import { localize } from '../../../../nls.js';
import { BrowserViewUri } from '../../../../platform/browserView/common/browserViewUri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { VSBuffer, encodeBase64 } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IWorkspaceContextService, getWorkspaceRemoteAuthority, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { ASH_REMOTE_SCHEME, getProviderRemoteWorkspace } from '../../../../platform/remote/common/remote.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { BrowserViewStorageScope } from '../../../../platform/browserView/common/browserView.js';
import { logBrowserOpen, type IntegratedBrowserOpenSource } from '../../../../platform/browserView/common/browserViewTelemetry.js';

/** Owns renderer inputs and reconnects them to pages which can outlive a renderer reload. */
export class BrowserViewWorkbenchService extends Disposable implements IBrowserViewWorkbenchService {
	private readonly inputs = this._register(new DisposableMap<string, BrowserEditorInput>());
	private readonly inputListeners = this._register(new DisposableMap<string, IDisposable>());
	private readonly changes = this._register(new Emitter<void>());
	public readonly onDidChangeBrowserViews = this.changes.event;
	private readonly filters = new Set<IBrowserViewContextualFilter>();
	private networkResolver: IBrowserViewNetworkResolver | undefined;
	private readonly openHandlers = new Set<IBrowserViewOpenHandler>();
	private readonly retiringInputs = this._register(new DisposableStore());
	private readonly closingInputs = new Map<string, Promise<void>>();
	private readonly initialEvents: BrowserViewEvent[] = [];
	private initialized = false;
	private initialization: Promise<void> | undefined;
	private readonly userControlPrompts = this._register(new DisposableMap<string, DisposableStore>());
	private readonly permissionDialogs = new Map<string, IDialogHandle>();
	private readonly authenticationDialogs = new Map<string, IDialogHandle>();
	private readonly sideGroupIds = new WeakMap<IEditorPart, number>();
	private browserWindow: Promise<IEditorPart> | undefined;

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
		@IFileService private readonly files: IFileService,
		@IBrowserViewService private readonly service: IBrowserViewService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorService private readonly editors: IEditorService,
		@IEditorPartsService private readonly editorPart: IEditorPartsService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IAgentHostConnectionsService private readonly hosts: IAgentHostConnectionsService,
		@IDialogsModel private readonly dialogs: IDialogsModel,
		@INotificationService private readonly notifications: INotificationService,
		@ITelemetryService private readonly telemetry: ITelemetryService,
	) {
		super();
		this._register(hosts.onDidChangeConnections(() => this.changes.fire()));
		this._register(service.onDidEvent(event => {
			if (event.type === 'fileRequested') { this.acceptEvent(event); }
			else if (!this.initialized) { this.initialEvents.push(event); }
			else { this.acceptEvent(event); }
		}));
		this._register(editorPart.onDidChangeEditors(event => {
			if (event.kind !== 'groupChanged' || event.event.kind !== 'editorClosed' || event.event.reason === 'move' || event.event.reason === 'reset') { return; }
			const input = event.event.editor.input;
			if (!(input instanceof BrowserEditorInput)) { return; }
			const id = BrowserViewUri.getId(input.resource)!;
			if (this.inputs.get(id) !== input) { return; }
			if (editorPart.groups.some(group => group.inputs.some(candidate => extUri.isEqual(candidate.resource, input.resource)))) { return; }
			void service.destroyBrowserView(id).catch(error => console.error('Failed to close browser page', error));
		}));
	}

	public initialize(): Promise<void> {
		this.assertNotDisposed();
		this.initialization ??= this.readInitialViews().catch(error => {
			this.initialization = undefined;
			throw error;
		});
		return this.initialization;
	}

	private async readInitialViews(): Promise<void> {
		const views = await this.service.getBrowserViews();
		this.assertNotDisposed();
		for (const info of views) { if (!info.canvas) { this.acceptInfo(info); } }
		// Subscribe before the snapshot and replay everything received while it was in flight.
		this.initialized = true;
		for (const event of this.initialEvents.splice(0)) { this.acceptEvent(event); }
		// Restoration opens the known inputs after initialization; retire snapshot-era tabs first.
		await Promise.all(this.closingInputs.values());
		this.assertNotDisposed();
	}

	public getKnownBrowserView(id: string): BrowserEditorInput | undefined { return this.inputs.get(id); }

	public getKnownBrowserViews(): ReadonlyMap<string, BrowserEditorInput> {
		return new Map(this.inputs);
	}

	public getContextualBrowserViews(context: IBrowserViewFilterContext = {}): Map<string, BrowserEditorInput> {
		return new Map([...this.inputs].filter(([, input]) => {
			const owner = input.model?.info.owner;
			if (context.sandboxSessionId !== undefined && (owner?.type !== 'agent' || owner.sessionId !== context.sandboxSessionId)) { return false; }
			return [...this.filters].every(filter => filter.include(input, context));
		}));
	}

	public registerContextualFilter(filter: IBrowserViewContextualFilter): IDisposable {
		this.assertNotDisposed();
		this.filters.add(filter);
		const listener = filter.onDidChange?.(() => this.changes.fire());
		this.changes.fire();
		return toDisposable(() => {
			listener?.dispose();
			if (this.filters.delete(filter)) { this.changes.fire(); }
		});
	}

	public registerOpenHandler(handler: IBrowserViewOpenHandler): IDisposable {
		this.assertNotDisposed();
		this.openHandlers.add(handler);
		return toDisposable(() => { this.openHandlers.delete(handler); });
	}

	public registerNetworkResolver(resolver: IBrowserViewNetworkResolver): IDisposable {
		this.assertNotDisposed();
		if (this.networkResolver) { throw new Error('Browser network resolver already registered'); }
		this.networkResolver = resolver;
		const listener = resolver.onDidChangeNetworkStatus(() => this.changes.fire());
		return toDisposable(() => {
			listener.dispose();
			if (this.networkResolver === resolver) { this.networkResolver = undefined; }
		});
	}

	public resolveNetwork(owner: IBrowserViewOwner): IBrowserViewNetwork | undefined {
		if (this.networkResolver) {
			const network = this.networkResolver.resolveNetwork(owner);
			if (network === null) { throw new Error('BrowserOwnerNetworkUnavailable'); }
			if (network && this.networkResolver.getNetworkStatus(network).proxySupported === false) { throw new Error('BrowserRemoteProxyUnavailable'); }
			return network;
		}
		const authority = getWorkspaceRemoteAuthority(this.workspace.getWorkspace());
		return authority ? { authority } : undefined;
	}

	public getNetworkStatus(network: IBrowserViewNetwork): IBrowserViewNetworkStatus {
		if (this.networkResolver) return this.networkResolver.getNetworkStatus(network);
		const ambient = this.hosts.connections.find(host => host.isAmbient);
		try {
			// Provider runtimes use an opaque namespace; their proxy is carried by the backing host.
			const runtime = getProviderRemoteWorkspace(URI.from({ scheme: ASH_REMOTE_SCHEME, authority: network.authority, path: '/' }));
			const authority = runtime?.hostAuthority ?? (runtime ? 'local' : network.authority);
			const ambientRoute = authority === 'local' || authority === getWorkspaceRemoteAuthority(this.workspace.getWorkspace());
			const connection = this.hosts.resolveConnection(URI.from({ scheme: ASH_REMOTE_SCHEME, authority, path: runtime ? '/' : network.root ?? '/' }));
			const transport = connection ?? (ambientRoute || authority.startsWith('ssh+') ? ambient : undefined);
			return { label: connection?.name ?? (ambientRoute ? ambient?.name : undefined) ?? network.authority, connected: transport?.state === 'ready', proxySupported: undefined };
		} catch {
			return { label: network.authority, connected: false, proxySupported: undefined };
		}
	}

	private async getPreferredGroup(options: IBrowserViewOpenOptions | undefined): Promise<EditorOpenTarget | undefined> {
		if (options?.target !== undefined) return options.target;
		if (this.contexts.getValue(IsSessionsWindowContext.key)) return options?.openToSide ? 'sideGroup' : undefined;
		const source = options?.sourceWindowId === undefined ? undefined : this.editorPart.parts.find(part => {
			const window = part.domNode.ownerDocument.defaultView;
			return window && getWindowId(window) === options.sourceWindowId;
		});
		const placement = options?.openToSide ? 'sideGroup' : this.configuration.getValue<BrowserNewTabPlacement>(BrowserNewTabPlacementSettingId);
		const direction = this.configuration.getValue('workbench.editor.openSideBySideDirection') === 'down' ? GroupDirection.DOWN : GroupDirection.RIGHT;
		if (placement === 'sideGroup') {
			const part = source ?? this.editorPart.activePart;
			// Each window retains its own dedicated group when links alternate between windows.
			const existing = part.groups.find(group => group.id === this.sideGroupIds.get(part) && group.isLocked);
			const group = existing ?? part.addGroup(part.activeGroup.id, direction);
			group.setLocked(true);
			this.sideGroupIds.set(part, group.id);
			return { groupId: group.id };
		}
		if (placement === 'window') {
			const pending = this.browserWindow;
			const previous = await pending;
			if (previous && this.editorPart.parts.includes(previous)) return { groupId: previous.activeGroup.id };
			if (this.browserWindow === pending) {
				this.browserWindow = this.editorPart.createAuxiliaryEditorPart().then(part => {
					part.activeGroup.setLocked(true);
					return part;
				}).catch(error => {
					this.browserWindow = undefined;
					throw error;
				});
			}
			return { groupId: (await this.browserWindow!).activeGroup.id };
		}
		if (source) {
			const group = !source.activeGroup.isLocked ? source.activeGroup
				: source.groups.find(group => !group.isLocked) ?? source.addGroup(source.activeGroup.id, direction);
			return { groupId: group.id };
		}
		return undefined;
	}

	public getOrCreateLazy(data: IBrowserEditorInputData): BrowserEditorInput {
		this.assertNotDisposed();
		let input = this.inputs.get(data.id);
		if (!input) {
			input = this.instantiationService.createInstance(BrowserEditorInput, data);
			this.inputs.set(data.id, input);
			this.inputListeners.set(data.id, input.onDidResolveModel(() => this.changes.fire()));
			this.changes.fire();
		}
		return input;
	}

	public async createBrowserView(request: IBrowserViewWorkbenchCreateOptions, source?: IntegratedBrowserOpenSource, openOptions?: IBrowserViewOpenOptions): Promise<BrowserEditorInput> {
		// Capture policy before initialization/trust IPC: selection can change while those are pending.
		const network = request.session ? getBrowserViewSessionNetwork(request.session) : this.resolveNetwork(request.owner);
		const affinity = request.session ? getBrowserViewSessionAffinity(request.session) : this.networkResolver?.resolveStorageAffinity?.(request.owner);
		const target = [...this.openHandlers].reduce((target, handler) => handler.resolveOpenTarget?.(request.owner, target) ?? target, openOptions?.target);
		const id = 'browser_target_' + crypto.randomUUID();
		const created = [...this.openHandlers].map(handler => handler.onWillCreateBrowserView?.(request.owner, id, undefined, target));
		let input: BrowserEditorInput | undefined;
		let targetCreated = false;
		try {
			const storage = request.session ?? await this.defaultStorage(request.owner, network, affinity);
			const session: IBrowserViewSessionOptions = storage.scope === BrowserViewStorageScope.Global ? storage : {
				...storage,
				...(network ? { network } : {}),
				...(storage.scope === BrowserViewStorageScope.Workspace && affinity !== undefined && storage.affinity === undefined ? { affinity } : {}),
			};
			await this.initialize();
			const options: IBrowserViewCreateOptions = { ...request, session };
			this.assertNotDisposed();
			// Reserve before Main emits creation, so its event cannot open the page a second time.
			input = this.getOrCreateLazy({ id, url: options.initialUrl, title: '', session: options.session });
			const info = await this.service.getOrCreateBrowserView(id, options);
			targetCreated = true;
			this.assertNotDisposed();
			if (this.inputs.get(id) !== input) { throw new Error('BrowserTargetUnavailable'); }
			if (!input.model) { input.model = this.instantiationService.createInstance(BrowserViewModel, info); }
			await this.openEditor(input, { index: openOptions?.index }, target ?? await this.getPreferredGroup(openOptions));
			this.assertNotDisposed();
			if (this.inputs.get(id) !== input) { throw new Error('BrowserTargetUnavailable'); }
			for (const callback of created) { callback?.(input); }
			logBrowserOpen(this.telemetry, source ?? (options.initialUrl === 'about:blank' ? 'commandWithoutUrl' : 'commandWithUrl'));
			return input;
		} catch (error) {
			for (const callback of created) { callback?.(undefined); }
			if (input && this.inputs.get(id) === input) {
				this.inputListeners.deleteAndDispose(id);
				this.inputs.deleteAndDispose(id);
				this.changes.fire();
			}
			if (targetCreated) await this.service.destroyBrowserView(id).catch(() => { });
			throw error;
		}
	}

	/** A native session cannot change networks. Resolve its replacement before touching visible editors. */
	public async replaceBrowserView(input: BrowserEditorInput, session: IBrowserViewSessionOptions): Promise<BrowserEditorInput> {
		const groups = this.editorPart.groups.filter(group => group.inputs.includes(input));
		if (!groups.length || input.isDisposed) { return input; }
		const id = 'browser_target_' + crypto.randomUUID();
		const created = [...this.openHandlers].map(handler => handler.onWillCreateBrowserView?.({ type: 'user' }, id, input));
		const replacement = this.getOrCreateLazy({ ...input.serialize(), id, session });
		try {
			await replacement.resolve();
			this.assertNotDisposed();
			for (const group of groups) {
				if (!input.isDisposed && group.inputs.includes(input)) { await group.replaceEditor(input, replacement); }
			}
			const opened = this.editorPart.groups.some(group => group.inputs.includes(replacement));
			for (const callback of created) { callback?.(opened ? replacement : undefined); }
			if (!opened) { await this.service.destroyBrowserView(id); }
			return opened ? replacement : input;
		} catch (error) {
			const opened = this.editorPart.groups.some(group => group.inputs.includes(replacement));
			for (const callback of created) { callback?.(opened ? replacement : undefined); }
			if (!opened) {
				await this.service.destroyBrowserView(id).catch(() => { });
				this.inputListeners.deleteAndDispose(id);
				this.inputs.deleteAndDispose(id);
				this.changes.fire();
			}
			throw error;
		}
	}

	private async defaultStorage(owner: IBrowserViewCreateOptions['owner'], network: IBrowserViewNetwork | undefined, affinity: string | undefined): Promise<IBrowserViewCreateOptions['session']> {
		if (owner.type === 'agent') { throw new Error('Agent browser storage requires an explicit Thread'); }
		// Offline hosts cannot resolve backend capabilities; keep new pages isolated until trust is known.
		await this.trust.workspaceTrustInitialized;
		await this.trust.resolveWorkspaceTrust().catch(() => undefined);
		const trust = await this.trust.getWorkspaceTrustInfo().catch(() => undefined);
		if (!trust?.isTrusted) { return { scope: BrowserViewStorageScope.Ephemeral }; }
		const configured = this.configuration.getValue<string>('workbench.browser.dataStorage') ?? 'default';
		const remote = network?.authority;
		const scope = configured === 'default' ? (remote ? BrowserViewStorageScope.Workspace : BrowserViewStorageScope.Global) : configured;
		if (scope === BrowserViewStorageScope.Ephemeral || (scope === BrowserViewStorageScope.Workspace && !remote && !affinity && this.workspace.getWorkbenchState() === WorkbenchState.EMPTY)) { return { scope: BrowserViewStorageScope.Ephemeral }; }
		// A remote connection cannot join local global cookies. Main also isolates its proxy partition.
		return { scope: scope === BrowserViewStorageScope.Global && !remote ? BrowserViewStorageScope.Global : BrowserViewStorageScope.Workspace };
	}

	private acceptInfo(info: IBrowserViewInfo): BrowserEditorInput {
		const input = this.getOrCreateLazy({ id: info.id, url: info.state.url, title: info.state.title, session: info.session });
		if (!input.model) { input.model = this.instantiationService.createInstance(BrowserViewModel, info); }
		return input;
	}

	private async openEditor(input: BrowserEditorInput, options: EditorOpenOptions = {}, target?: EditorOpenTarget): Promise<void> {
		const id = BrowserViewUri.getId(input.resource)!;
		await this.closingInputs.get(id);
		if (this.isDisposed || this.inputs.get(id) !== input) { return; }
		const owner = input.model?.info.owner ?? { type: 'user' as const };
		for (const handler of this.openHandlers) {
			const resolved = handler.resolveEditorOpenOptions?.(input, owner, options, target);
			if (resolved === false) return;
			if (resolved) options = resolved;
		}
		await this.editors.openEditor(input, { pinned: true, ...options }, target);
		if (typeof target === 'object' && !options.preserveFocus && !options.inactive) {
			const window = this.editorPart.groups.find(group => group.id === target.groupId)?.domNode.ownerDocument.defaultView;
			window?.focus();
		}
	}

	private promptForUserControl(event: Extract<BrowserViewEvent, { type: 'userControlRequested'; }>): void {
		const { targetId, requestId } = event;
		const input = this.inputs.get(targetId);
		if (!input) {
			void this.service.respondToUserControl(targetId, requestId, false).catch(error => this.notifications.error(error));
			return;
		}
		const resources = new DisposableStore();
		this.userControlPrompts.set(requestId, resources);
		const respond = (continueWithAgent: boolean) => this.service.respondToUserControl(targetId, requestId, continueWithAgent).catch(error => this.notifications.error(error));
		let opening = false;
		const open = resources.add(new Action('browser.userControl.open',
			localize({ bundle: 'ash.workbench', key: 'browser.userControl.open' }, 'Open verification page'), '', true, async () => {
				opening = true;
				prompt.close();
				const group = this.editorPart.groups.find(group => group.inputs.includes(input));
				try {
					await this.openEditor(input, {}, group ? { groupId: group.id } : undefined);
					const pane = this.editors.activeEditorPane;
					const model = input.model;
					if (!(pane instanceof BrowserEditor) || pane.input !== input || !model) { await respond(false); return; }
					const focus = () => {
						if (this.editors.activeEditorPane === pane && pane.input === input) {
							pane.ensureBrowserFocus();
						}
					};
					// The toast can keep the native view hidden until the compositor removes it.
					if (model.state.visible) { focus(); }
					else {
						const visible = model.onDidChangeState(state => {
							if (!state.visible) { return; }
							visible.dispose();
							focus();
						});
						resources.add(visible);
					}
				} catch (error) { await respond(false); this.notifications.error(error instanceof Error ? error : String(error)); }
			}));
		const prompt = this.notifications.notify({
			severity: Severity.Info,
			message: localize({ bundle: 'ash.workbench', key: 'browser.userControl.message' }, 'The Agent is waiting for you to continue on {0}.', event.origin),
			sticky: true,
			actions: { primary: [Object.assign(open, { keepOpen: true })] },
		});
		resources.add(prompt.onDidClose(() => { if (!opening) { void respond(false); } }));
		resources.add(toDisposable(() => prompt.close()));
	}

	private acceptEvent(event: BrowserViewEvent): void {
		if (event.type === 'userControlRequested') {
			this.promptForUserControl(event);
			return;
		}
		if (event.type === 'userControlClosed') {
			this.userControlPrompts.deleteAndDispose(event.requestId);
			return;
		}
		if (event.type === 'passwordSaveRequested' || event.type === 'passwordFillRequested') {
			const handle = event.type === 'passwordSaveRequested' ? this.dialogs.show({
				kind: 'confirmation',
				title: event.update ? localize('browser.passwords.updateTitle', 'Update website password') : localize('browser.passwords.saveTitle', 'Save website password'),
				message: localize('browser.passwords.saveMessage', 'Save the password for {0} on {1}?', event.username, event.origin),
				detail: localize('browser.passwords.saveDetail', 'The password is encrypted on this device. Manage saved accounts in Settings > Workbench > Browser.'),
				primaryButton: event.update ? localize('browser.passwords.update', 'Update password') : localize('browser.passwords.save', 'Save password'),
				cancelButton: localize('browser.passwords.notNow', 'Not now'),
			}) : this.dialogs.show({
				kind: 'choice', title: localize('browser.passwords.chooseTitle', 'Choose a saved account'),
				message: localize('browser.passwords.chooseMessage', 'Choose an account for {0}.', event.origin),
				buttons: event.accounts.map(account => account.username), cancelButton: localize('browser.passwords.notNow', 'Not now'),
			});
			this.authenticationDialogs.set(event.requestId, handle);
			void handle.result.then(async outcome => {
				if (!this.authenticationDialogs.delete(event.requestId)) { return; }
				if (event.type === 'passwordSaveRequested') { await this.service.respondToPasswordSave(event.targetId, event.requestId, outcome.button === DialogResult.Primary); }
				else { await this.service.respondToPasswordFill(event.targetId, event.requestId, outcome.button === DialogResult.Cancel ? null : event.accounts[outcome.buttonIndex ?? 0]?.id ?? null); }
			}).catch(() => { });
		} else if (event.type === 'passwordRequestClosed') {
			const handle = this.authenticationDialogs.get(event.requestId);
			this.authenticationDialogs.delete(event.requestId); handle?.item.cancel();
		} else if (event.type === 'authenticationRequested') {
			const handle = this.dialogs.show({
				kind: 'input',
				title: localize({ bundle: 'ash.workbench', key: 'browser.auth.title' }, 'Browser authentication'),
				message: event.isProxy
					? localize({ bundle: 'ash.workbench', key: 'browser.auth.proxy' }, 'Sign in to proxy {0}', event.origin)
					: localize({ bundle: 'ash.workbench', key: 'browser.auth.site' }, 'Sign in to {0}', event.origin),
				detail: [event.realm, event.storageFailed ? localize({ bundle: 'ash.workbench', key: 'browser.auth.storageUnavailable' }, 'Saved credentials could not be accessed. You can sign in for this session; credentials are never saved without encryption.') : ''].filter(Boolean).join('\n'),
				inputs: [
					{ placeholder: localize({ bundle: 'ash.workbench', key: 'browser.auth.username' }, 'Username') },
					{ type: 'password', placeholder: localize({ bundle: 'ash.workbench', key: 'browser.auth.password' }, 'Password') },
				],
				checkbox: event.canRemember ? { label: localize({ bundle: 'ash.workbench', key: 'browser.auth.remember' }, 'Remember encrypted credentials for this browser session'), checked: false } : undefined,
				primaryButton: localize({ bundle: 'ash.workbench', key: 'browser.auth.signIn' }, 'Sign in'),
			});
			this.authenticationDialogs.set(event.requestId, handle);
			void handle.result.then(async outcome => {
				if (!this.authenticationDialogs.delete(event.requestId)) { return; }
				const credentials = outcome.button === DialogResult.Primary && outcome.values?.length === 2
					? { username: outcome.values[0]!, password: outcome.values[1]!, remember: event.canRemember && outcome.checkboxChecked === true }
					: null;
				await this.service.respondToAuthentication(event.targetId, event.requestId, credentials);
			}).catch(async () => {
				// Invalid input or a disconnected channel must not leave Chromium waiting for credentials.
				try { await this.service.respondToAuthentication(event.targetId, event.requestId, null); } catch { /* Request retired. */ }
			});
		} else if (event.type === 'authenticationRequestClosed') {
			const handle = this.authenticationDialogs.get(event.requestId);
			this.authenticationDialogs.delete(event.requestId);
			handle?.item.cancel();
		} else if (event.type === 'authenticationStorageFailed') {
			const handle = this.dialogs.show({
				kind: 'message', severity: DialogSeverity.Warning,
				message: localize({ bundle: 'ash.workbench', key: 'browser.auth.saveFailed' }, 'Credentials could not be saved securely. This sign-in will continue without saving them.'),
			});
			void handle.result.catch(() => { });
		} else if (event.type === 'fileRequested') {
			void (async () => {
				let data: string | null = null;
				try {
					const resource = URI.parse(event.url).with({ query: '', fragment: '' });
					if (resource.scheme !== 'file') { throw new Error('Invalid browser file resource'); }
					const content = await this.files.readFileBytes(resource);
					if (content.bytes.byteLength > 16 * 1024 * 1024) { throw new Error('Browser file is too large'); }
					data = encodeBase64(VSBuffer.wrap(new Uint8Array(content.bytes)));
				} finally {
					if (!this.isDisposed) { await this.service.respondToFileRequest(event.targetId, event.requestId, data); }
				}
			})().catch(error => console.error('Browser file read failed', error));
		} else if (event.type === 'permissionRequested') {
			const handle = this.dialogs.show({
				kind: 'confirmation',
				title: localize({ bundle: 'ash.workbench', key: 'browser.permissionTitle' }, 'Website permission'),
				message: localize({ bundle: 'ash.workbench', key: 'browser.permissionDescription' }, '{0} requests access to {1}.', event.origin, permissionLabel(event.permission)),
				primaryButton: localize({ bundle: 'ash.workbench', key: 'browser.allow' }, 'Allow'),
				cancelButton: localize({ bundle: 'ash.workbench', key: 'browser.deny' }, 'Deny'),
			});
			this.permissionDialogs.set(event.requestId, handle);
			void handle.result.then(async outcome => {
				if (!this.permissionDialogs.delete(event.requestId)) { return; }
				await this.service.respondToPermission(event.targetId, event.requestId, outcome.button === DialogResult.Primary);
			}).catch(error => console.error('Browser permission response failed', error));
		} else if (event.type === 'permissionRequestClosed') {
			const handle = this.permissionDialogs.get(event.requestId);
			this.permissionDialogs.delete(event.requestId);
			handle?.item.cancel();
		} else if (event.type === 'created') {
			if (event.info.canvas) { return; }
			const known = this.inputs.has(event.info.id);
			const input = this.acceptInfo(event.info);
			if (!known) {
				void this.openEditor(input).catch(error => console.error('Failed to open browser editor', error));
			}
		} else if (event.type === 'closed') {
			const input = this.inputs.deleteAndLeak(event.targetId);
			if (!input) { return; }
			this.inputListeners.deleteAndDispose(event.targetId);
			this.changes.fire();
			this.retiringInputs.add(input);
			// Finish broadcasting Main's close before detaching the model. A replacement must wait for the old tabs.
			const closing = Promise.resolve().then(async () => {
				if (this.isDisposed) { return; }
				for (const group of this.editorPart.groups) {
					if (group.inputs.includes(input)) { await group.closeEditor(input); }
				}
			}).finally(() => {
				this.retiringInputs.delete(input);
				input.dispose();
				if (this.closingInputs.get(event.targetId) === closing) { this.closingInputs.delete(event.targetId); }
			});
			this.closingInputs.set(event.targetId, closing);
			void closing.catch(error => console.error('Failed to close browser editor', error));
		} else if (event.type === 'openRequested') {
			void this.service.getBrowserViews().then(views => {
				const parent = views.find(view => view.id === event.targetId);
				if (!parent) { throw new Error('BrowserTargetUnavailable'); }
				const input = this.inputs.get(event.targetId);
				const group = input && (this.editorPart.groups.find(group => group.activeInput === input)
					?? this.editorPart.groups.find(group => group.inputs.includes(input)));
				return this.createBrowserView({ initialUrl: event.url, owner: parent.owner, session: parent.session }, 'browserLinkForeground', group ? { target: { groupId: group.id } } : undefined);
			}).catch(error => console.error('Failed to open browser popup', error));
		}
	}
	protected override disposeCore(): void {
		for (const handle of this.authenticationDialogs.values()) { handle.item.cancel(); }
		this.authenticationDialogs.clear();
		for (const handle of this.permissionDialogs.values()) { handle.item.cancel(); }
		this.permissionDialogs.clear();
		this.networkResolver = undefined;
		this.filters.clear();
		this.openHandlers.clear();
		super.disposeCore();
	}
}

function permissionLabel(permission: string): string {
	if (permission.startsWith('media:')) { return localize({ bundle: 'ash.workbench', key: 'browser.media' }, 'camera and microphone'); }
	if (permission === 'geolocation') { return localize({ bundle: 'ash.workbench', key: 'browser.geolocation' }, 'location'); }
	if (permission === 'notifications') { return localize({ bundle: 'ash.workbench', key: 'browser.notifications' }, 'notifications'); }
	if (permission === 'fullscreen') { return localize({ bundle: 'ash.workbench', key: 'browser.fullscreen' }, 'full screen'); }
	return localize({ bundle: 'ash.workbench', key: 'browser.clipboard' }, 'clipboard');
}
