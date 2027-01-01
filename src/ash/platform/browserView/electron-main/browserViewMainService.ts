import { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { StorageScope } from '../../storage/common/storage.js';
import { IBrowserPasswordMainService, type BrowserPasswordMainService } from './browserPasswordMainService.js';
import type { IPermissionCategoryState } from '../common/browserPermissions.js';
import { createHash, randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { BrowserWindow, WebContentsView, Session, ContextMenuParams } from 'electron/main';
import { Disposable, DisposableMap, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { Emitter } from '../../../base/common/event.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { createServiceIdentifier, IInstantiationService } from '../../instantiation/common/instantiation.js';
import {
	BrowserViewStorageScope, getBrowserViewSessionNetwork, normalizeBrowserViewUrl,
	type IBrowserViewService, type BrowserViewEvent, type IBrowserViewBounds,
	type IBrowserViewCreateOptions, type IBrowserViewInfo, type IBrowserViewNetwork,
} from '../common/browserView.js';
import { BrowserView } from './browserView.js';
import { BrowserSession } from './browserSession.js';
import type { IBrowserViewNetworkProxyProvider } from '../common/browserView.js';
import { isBrowserFavicon, type ISerializedBrowserHistoryEntriesSnapshot } from '../common/browserHistory.js';
import { BrowserSessionHistory } from './browserSessionHistory.js';
import type { IBrowserViewWindowConfiguration, IBrowserElementSelectionOptions, IBrowserElementCommentsUpdate, IBrowserViewCaptureScreenshotOptions, IBrowserViewFindInPageOptions } from '../common/browserView.js';
import type { IBrowserDeviceProfile } from '../common/browserView.js';
import type { ElectronContextMenu } from '../../../base/parts/contextmenu/electron-main/contextmenu.js';
import type { NativeContextMenuItem } from '../../../base/parts/contextmenu/common/contextmenu.js';
import { IClipboardService } from '../../clipboard/common/clipboardService.js';
import { ILogService } from '../../log/common/log.js';
import { localize } from '../../../nls.js';
import { browserZoomFactors, browserZoomDefaultIndex } from '../common/browserView.js';

export const IBrowserViewMainService = createServiceIdentifier<IBrowserViewMainService>('browserViewMainService');
export interface IBrowserViewMainService extends IBrowserViewService {
	tryGetBrowserView(id: string): BrowserView | undefined;
	createTarget(url: string, sessionId: string, signal: AbortSignal, browserContextId?: string, canvas?: IBrowserViewCreateOptions['canvas'], network?: IBrowserViewNetwork | null): Promise<BrowserView>;
	createBrowserContext(threadId: string): string;
	disposeBrowserContext(contextId: string, threadId: string): Promise<void>;
	validateAgentAccess(id: string, sessionId: string): BrowserView;
	agentAccessSignal(id: string, threadId: string): AbortSignal;
	revokeSharing(): void;
	cancelPermissionRequests(): void;
}
interface BrowserViewRemoteNetwork {
	readonly authority: string;
	readonly tunnels: IBrowserViewNetworkProxyProvider;
}

export interface BrowserViewMainServiceOptions {
	readonly window: BrowserWindow;
	readonly findAuxiliaryWindow?: (name: string) => BrowserWindow | undefined;
	readonly getWorkspaceId: () => string;
	readonly createSession?: (partition: string) => Session;
	readonly getPersistentSessionIds?: () => Promise<readonly string[]>;
	readonly createView?: (session: Session) => WebContentsView;
	readonly readPublicFavicon: (url: URL, signal: AbortSignal) => Promise<string | undefined>;
	readonly getWindowNetwork: () => IBrowserViewNetwork | undefined;
	readonly getRemoteNetwork: (network: IBrowserViewNetwork) => BrowserViewRemoteNetwork | undefined | Promise<BrowserViewRemoteNetwork | undefined>;
	readonly contextMenu: ElectronContextMenu;
	readonly getNlsMessages: () => Readonly<Record<string, string>>;
}

function loadElectronMain(): typeof import('electron/main') {
	return createRequire(import.meta.url)('electron') as typeof import('electron/main');
}

const BROWSER_VIEW_PRELOAD_RELATIVE_PATH = 'src/ash/platform/browserView/electron-browser/preload-browserView.js';

function createDefaultBrowserView(session: Session, environment?: IEnvironmentMainService): WebContentsView {
	const { app, WebContentsView } = loadElectronMain();
	const preload = environment
		? environment.resolvePreloadPath(BROWSER_VIEW_PRELOAD_RELATIVE_PATH)
		: join(app.getAppPath(), app.isPackaged ? 'dist/preload' : '.build/desktop/preload', BROWSER_VIEW_PRELOAD_RELATIVE_PATH);
	return new WebContentsView({
		webPreferences: {
			focusOnNavigation: false,
			preload,
			nodeIntegrationInSubFrames: true,
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			webviewTag: false,
			session,
		},
	});
}

/** Enumerates persisted Ash browser partition hashes stored under Electron's sessionData directory. */
export async function getPersistentBrowserSessionIds(sessionDataPath?: string): Promise<readonly string[]> {
	const base = sessionDataPath ?? (await import('electron/main')).app.getPath('sessionData');
	try {
		const partitions = await readdir(join(base, 'Partitions'), { withFileTypes: true });
		return partitions
			.filter(entry => entry.isDirectory() && /^ash-browser-[a-f0-9]{64}$/u.test(entry.name))
			.map(entry => entry.name.slice('ash-browser-'.length));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw error;
	}
}
/** The window manager is the sole table of live pages; each page owns its own disposal. */
export class BrowserViewMainService extends Disposable implements IBrowserViewMainService {
	declare readonly _serviceBrand: undefined;
	public async controlPage(id: string, command: import('../common/browserPage.js').BrowserPageCommand): Promise<void> {
		this.target(id).controlPage(command);
	}
	public async setPermissions(id: string, origin: string, grants: readonly IPermissionCategoryState[]): Promise<void> {
		const view = this.target(id);
		view.session.permissions.setPermissions(id, origin, grants);
	}
	private preloadConfiguration: IBrowserViewWindowConfiguration | undefined;
	public async updateWindowConfiguration(windowId: number, configuration: IBrowserViewWindowConfiguration): Promise<void> {
		if (windowId !== this.options.window.id) { throw new Error('BrowserWindowAccessDenied'); }
		this.preloadConfiguration = configuration;
		for (const [, view] of this.targets) { view.configurePreload(configuration); }
	}
	public async getConsoleLogs(id: string): Promise<string> { return this.target(id).getConsoleLogs(); }
	public getSelectedText(id: string): Promise<string> { return this.target(id).getSelectedText(); }
	public getAccessibilityTree(id: string): Promise<string> { return this.target(id).getAccessibilityTree(); }
	public async findInPage(id: string, text: string, options?: IBrowserViewFindInPageOptions): Promise<void> { this.target(id).findInPage(text, options); }
	public async stopFindInPage(id: string, keepSelection?: boolean): Promise<void> { this.target(id).stopFindInPage(keepSelection); }
	public async toggleElementSelection(id: string, enabled?: boolean, options?: IBrowserElementSelectionOptions): Promise<void> { this.target(id).toggleElementSelection(enabled, options); }
	public async setElementComments(id: string, update: IBrowserElementCommentsUpdate): Promise<void> { this.target(id).setElementComments(update); }
	public async toggleAreaSelection(id: string, enabled?: boolean): Promise<void> { this.target(id).toggleAreaSelection(enabled); }
	public captureScreenshot(id: string, options?: IBrowserViewCaptureScreenshotOptions) { return this.target(id).captureScreenshot(options); }
	private readonly targets = this._register(new DisposableMap<string, BrowserView>());
	private readonly events = this._register(new Emitter<BrowserViewEvent>());
	readonly onDidEvent = this.events.event;
	private readonly cancellation = new AbortController();
	private readonly creations = new Map<string, Promise<BrowserView>>();
	private readonly audiences = new Map<string, readonly string[]>();
	private readonly grants = new Map<string, Map<string, AbortController>>();
	private readonly histories = new Map<BrowserSession, BrowserSessionHistory>();
	private readonly contexts = new Map<string, { readonly threadId: string; readonly affinity: string; readonly session: BrowserSession; readonly network: IBrowserViewNetwork | undefined; }>();
	private contextMenuOwner: BrowserView | undefined;
	constructor(private readonly options: BrowserViewMainServiceOptions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@ILogService private readonly log: ILogService,
		@IBrowserPasswordMainService private readonly passwords: BrowserPasswordMainService,
		@IApplicationStorageMainService private readonly storage: IApplicationStorageMainService) {
		super();
		this._register(toDisposable(() => this.cancellation.abort(new Error('BrowserCapabilityUnavailable'))));
	}
	private async showContextMenu(view: BrowserView, params: ContextMenuParams): Promise<void> {
		if (this.contextMenuOwner || view.signal.aborted || view.webContents.isDestroyed() || !params.frame || params.frame.detached) { return; }
		const contents = view.webContents;
		const items: NativeContextMenuItem[] = [];
		const actions = new Map<string, () => void | Promise<void>>();
		// Main follows the client's current language pack, including changes while the window is open.
		const text = (key: string, fallback: string): string => this.options.getNlsMessages()[key] ?? fallback;
		const add = (id: string, label: string, run: () => void | Promise<void>, enabled = true, target = items): void => {
			target.push({ type: 'action', id, label, enabled });
			if (enabled) { actions.set(id, run); }
		};
		const separate = (): void => { if (items.length) { items.push({ type: 'separator' }); } };
		const flags = params.editFlags;
		if (params.isEditable) {
			add('undo', text('browser.context.undo', localize({ bundle: 'ash.workbench', key: 'browser.context.undo' }, 'Undo')), () => contents.undo(), flags.canUndo);
			add('redo', text('browser.context.redo', localize({ bundle: 'ash.workbench', key: 'browser.context.redo' }, 'Redo')), () => contents.redo(), flags.canRedo);
			separate();
			add('cut', text('browser.context.cut', localize({ bundle: 'ash.workbench', key: 'browser.context.cut' }, 'Cut')), () => contents.cut(), flags.canCut);
		}
		if (params.isEditable || params.selectionText) {
			add('copy', text('browser.context.copy', localize({ bundle: 'ash.workbench', key: 'browser.context.copy' }, 'Copy')), () => contents.copy(), flags.canCopy);
		}
		if (params.isEditable) {
			add('paste', text('browser.context.paste', localize({ bundle: 'ash.workbench', key: 'browser.context.paste' }, 'Paste')), () => contents.paste(), flags.canPaste);
			add('pastePlain', text('browser.context.pastePlain', localize({ bundle: 'ash.workbench', key: 'browser.context.pastePlain' }, 'Paste as plain text')), () => contents.pasteAndMatchStyle(), flags.canPaste);
		}
		if (params.linkURL) {
			separate();
			let link: string | undefined;
			try { link = normalizeBrowserViewUrl(params.linkURL); } catch { /* Unsupported schemes remain copyable text. */ }
			add('openLink', text('browser.context.openLink', localize({ bundle: 'ash.workbench', key: 'browser.context.openLink' }, 'Open link in new tab')), () => {
				this.events.fire({ type: 'openRequested', targetId: view.id, url: link! });
			}, link !== undefined && view.getInfo().owner.type === 'user');
			add('copyLink', text('browser.context.copyLink', localize({ bundle: 'ash.workbench', key: 'browser.context.copyLink' }, 'Copy link address')), () => this.clipboard.writeText(params.linkURL));
		}
		if (params.mediaType === 'image' || params.mediaType === 'canvas') {
			separate();
			add('copyImage', text('browser.context.copyImage', localize({ bundle: 'ash.workbench', key: 'browser.context.copyImage' }, 'Copy image')), () => contents.copyImageAt(params.x, params.y), params.hasImageContents);
			let downloadable = false;
			try {
				const source = new URL(params.srcURL);
				downloadable = !source.username && !source.password && (['https:', 'http:', 'blob:'].includes(source.protocol) || (source.protocol === 'data:' && params.srcURL.startsWith('data:image/')));
			} catch { /* A canvas without an address can still be copied. */ }
			add('saveImage', text('browser.context.saveImage', localize({ bundle: 'ash.workbench', key: 'browser.context.saveImage' }, 'Save image as…')), () => contents.downloadURL(params.srcURL), downloadable && params.hasImageContents);
		}
		separate();
		add('selectAll', text('browser.context.selectAll', localize({ bundle: 'ash.workbench', key: 'browser.context.selectAll' }, 'Select all')), () => contents.selectAll(), flags.canSelectAll);
		separate();
		add('back', text('browser.back', localize({ bundle: 'ash.workbench', key: 'browser.back' }, 'Back')), () => view.goBack(), contents.navigationHistory.canGoBack());
		add('forward', text('browser.forward', localize({ bundle: 'ash.workbench', key: 'browser.forward' }, 'Forward')), () => view.goForward(), contents.navigationHistory.canGoForward());
		add('reload', text('browser.reload', localize({ bundle: 'ash.workbench', key: 'browser.reload' }, 'Reload')), () => view.reload());
		const zoom = view.getState().browserZoomIndex ?? browserZoomDefaultIndex;
		const zoomItems: NativeContextMenuItem[] = [];
		add('zoomIn', text('browser.context.zoomIn', localize({ bundle: 'ash.workbench', key: 'browser.context.zoomIn' }, 'Zoom in')), () => view.setBrowserZoomIndex(zoom + 1), zoom < browserZoomFactors.length - 1, zoomItems);
		add('zoomOut', text('browser.context.zoomOut', localize({ bundle: 'ash.workbench', key: 'browser.context.zoomOut' }, 'Zoom out')), () => view.setBrowserZoomIndex(zoom - 1), zoom > 0, zoomItems);
		add('resetZoom', text('browser.context.resetZoom', localize({ bundle: 'ash.workbench', key: 'browser.context.resetZoom' }, 'Reset zoom')), () => view.setBrowserZoomIndex(browserZoomDefaultIndex), true, zoomItems);
		items.push({ type: 'submenu', label: text('browser.zoom', localize({ bundle: 'ash.workbench', key: 'browser.zoom' }, 'Page zoom')), enabled: true, items: zoomItems });
		const bounds = view.view.getBounds();
		const window = view.attachedWindow;
		const windowZoom = window.webContents.getZoomFactor();
		let cancelled = false;
		const cancel = (): void => { cancelled = true; this.options.contextMenu.close(); };
		this.contextMenuOwner = view;
		contents.on('did-start-navigation', cancel);
		using cancellation = addAbortListener(view.signal, cancel);
		try {
			// Chromium reports view-local DIP; the shared menu API accepts Workbench CSS coordinates.
			const { selectedId } = await this.options.contextMenu.popup({ items, x: (bounds.x + params.x) / windowZoom, y: (bounds.y + params.y) / windowZoom }, window);
			if (!cancelled && !view.signal.aborted && !contents.isDestroyed() && params.frame && !params.frame.detached) {
				view.focus();
				if (selectedId) { await actions.get(selectedId)?.(); }
			}
		} finally {
			contents.removeListener('did-start-navigation', cancel);
			this.contextMenuOwner = undefined;
		}
	}
	tryGetBrowserView(id: string): BrowserView | undefined {
		const view = this.targets.get(id);
		return view && !view.webContents.isDestroyed() && !view.signal.aborted ? view : undefined;
	}
	private target(id: string): BrowserView {
		const view = this.tryGetBrowserView(id);
		if (!view) throw new Error('BrowserTargetUnavailable');
		return view;
	}
	public async getBrowserViews(): Promise<readonly IBrowserViewInfo[]> {
		return [...this.targets].map(([, view]) => view.getInfo());
	}
	public async getOrCreateBrowserView(id: string, options: IBrowserViewCreateOptions): Promise<IBrowserViewInfo> {
		return (await this.getOrCreate(id, options, this.cancellation.signal)).getInfo();
	}
	public createBrowserContext(threadId: string): string {
		this.assertNotDisposed();
		if (this.contexts.size >= 128) { throw new Error('BrowserContextCapacityExceeded'); }
		const affinity = JSON.stringify([threadId, randomUUID()]);
		const owned = [...this.targets].map(([, view]) => view.getInfo()).find(info => info.owner.type === 'agent' && info.owner.sessionId === threadId);
		const network = owned ? getBrowserViewSessionNetwork(owned.session) : this.options.getWindowNetwork();
		const identity = this.sessionIdentity({ scope: BrowserViewStorageScope.Agent, affinity, network });
		const session = BrowserSession.getOrCreate(identity, BrowserViewStorageScope.Agent, this.createSession('ash-browser-' + identity));
		this.contexts.set(identity, { threadId, affinity, session, network });
		return identity;
	}

	private createSession(partition: string): Session {
		return this.options.createSession ? this.options.createSession(partition) : loadElectronMain().session.fromPartition(partition);
	}

	private createView(session: Session): WebContentsView {
		return this.options.createView
			? this.options.createView(session)
			: createDefaultBrowserView(session, this.instantiationService.getOptional(IEnvironmentMainService));
	}

	private getPersistentSessionIds(): Promise<readonly string[]> {
		return this.options.getPersistentSessionIds
			? this.options.getPersistentSessionIds()
			: getPersistentBrowserSessionIds(this.instantiationService.getOptional(IEnvironmentMainService)?.sessionDataPath);
	}
	public async disposeBrowserContext(contextId: string, threadId: string): Promise<void> {
		const context = this.contexts.get(contextId);
		if (!context || context.threadId !== threadId) { throw new Error('BrowserContextAccessDenied'); }
		this.contexts.delete(contextId);
		for (const [, view] of this.targets) {
			if (view.session.id === contextId) { view.dispose(); }
		}
		await context.session.electronSession.closeAllConnections();
		await context.session.electronSession.clearStorageData();
		await context.session.electronSession.clearCache();
	}
	public createTarget(url: string, sessionId: string, signal: AbortSignal, browserContextId?: string, canvas?: IBrowserViewCreateOptions['canvas'], network?: IBrowserViewNetwork | null): Promise<BrowserView> {
		const pages = [...this.targets].map(([, view]) => view);
		const owned = pages.filter(view => { const owner = view.getInfo().owner; return owner.type === 'agent' && owner.sessionId === sessionId; }).length;
		if (owned + this.creations.size >= 256) { throw new Error('BrowserTargetCapacityExceeded'); }
		const context = browserContextId === undefined ? undefined : this.contexts.get(browserContextId);
		const existing = browserContextId === undefined ? undefined : pages.find(view => {
			const owner = view.getInfo().owner;
			return view.session.id === browserContextId && owner.type === 'agent' && owner.sessionId === sessionId;
		})?.getInfo().session;
		const affinity = context?.threadId === sessionId ? context.affinity : existing?.scope === BrowserViewStorageScope.Agent ? existing.affinity : undefined;
		if (browserContextId !== undefined && affinity === undefined) { throw new Error('BrowserContextAccessDenied'); }
		const threadPage = network === undefined ? pages.find(view => {
			const owner = view.getInfo().owner;
			return owner.type === 'agent' && owner.sessionId === sessionId;
		}) : undefined;
		const requestedNetwork = context ? context.network : existing ? getBrowserViewSessionNetwork(existing)
			: network === null ? undefined : network ?? (threadPage ? getBrowserViewSessionNetwork(threadPage.getInfo().session) : this.options.getWindowNetwork());
		if (browserContextId !== undefined && network !== undefined && requestedNetwork?.authority !== network?.authority) { throw new Error('BrowserContextNetworkMismatch'); }
		return this.getOrCreate('browser_target_' + randomUUID(), {
			initialUrl: url,
			owner: { type: 'agent', sessionId },
			session: { scope: BrowserViewStorageScope.Agent, affinity: affinity ?? sessionId, ...(requestedNetwork ? { network: requestedNetwork } : {}) },
			...(canvas ? { canvas } : {}),
		}, signal);
	}
	private sessionIdentity(storage: IBrowserViewCreateOptions['session'], pageId?: string): string {
		let identity: string;
		switch (storage.scope) {
			case BrowserViewStorageScope.Global: identity = 'global'; break;
			case BrowserViewStorageScope.Workspace:
				identity = storage.affinity === undefined ? 'workspace:' + this.options.getWorkspaceId()
					: JSON.stringify(['workspace', this.options.getWorkspaceId(), storage.affinity]);
				break;
			case BrowserViewStorageScope.Ephemeral: identity = 'ephemeral:' + pageId; break;
			case BrowserViewStorageScope.Agent: identity = JSON.stringify(['agent', this.options.window.id, storage.affinity]); break;
		}
		const remote = getBrowserViewSessionNetwork(storage);
		return createHash('sha256').update(remote ? JSON.stringify([identity, remote.authority]) : identity).digest('hex');
	}
	public validateAgentAccess(id: string, sessionId: string): BrowserView {
		const view = this.target(id);
		const owner = view.getInfo().owner;
		if (!(owner.type === 'agent' && owner.sessionId === sessionId) && !this.audiences.get(id)?.includes(sessionId)) {
			throw new Error('BrowserTargetAccessDenied');
		}
		return view;
	}
	public async getSharing(id: string): Promise<readonly string[]> { this.target(id); return this.audiences.get(id) ?? []; }
	public async setSharing(id: string, threadIds: readonly string[]): Promise<void> {
		if (this.target(id).getInfo().owner.type !== 'user') { throw new Error('Only user pages can be shared'); }
		const audience = [...new Set(threadIds)];
		for (const [thread, controller] of this.grants.get(id) ?? []) {
			if (!audience.includes(thread)) { controller.abort(new Error('BrowserSharingRevoked')); this.grants.get(id)!.delete(thread); }
		}
		this.audiences.set(id, audience);
		this.events.fire({ type: 'sharingChanged', targetId: id, threadIds: audience });
	}
	public agentAccessSignal(id: string, threadId: string): AbortSignal {
		const view = this.validateAgentAccess(id, threadId);
		if (view.getInfo().owner.type === 'agent') { return view.signal; }
		let grants = this.grants.get(id);
		if (!grants) { grants = new Map(); this.grants.set(id, grants); }
		let grant = grants.get(threadId);
		if (!grant) { grant = new AbortController(); grants.set(threadId, grant); }
		return grant.signal;
	}
	public revokeSharing(): void {
		for (const id of this.audiences.keys()) { void this.setSharing(id, []); }
	}
	public cancelPermissionRequests(): void {
		for (const [id, view] of this.targets) view.session.permissions.cancelRequests(id);
	}
	private getOrCreate(id: string, options: IBrowserViewCreateOptions, signal: AbortSignal): Promise<BrowserView> {
		const view = this.tryGetBrowserView(id);
		if (view) {
			return Promise.resolve(view);
		}
		const pending = this.creations.get(id);
		if (pending) return pending;
		const creation = this.create(id, options, signal);
		this.creations.set(id, creation);
		void creation.then(() => this.creations.delete(id), () => this.creations.delete(id));
		return creation;
	}
	private async create(id: string, options: IBrowserViewCreateOptions, requestSignal: AbortSignal): Promise<BrowserView> {
		const signal = AbortSignal.any([requestSignal, this.cancellation.signal]);
		signal.throwIfAborted();
		const initialUrl = normalizeBrowserViewUrl(options.initialUrl);
		if (options.owner.type === 'agent' && new URL(initialUrl).protocol === 'file:') { throw new Error('BrowserLocalFileAccessDenied'); }
		const requestedNetwork = getBrowserViewSessionNetwork(options.session);
		const remoteNetwork = requestedNetwork ? await this.options.getRemoteNetwork(requestedNetwork) : undefined;
		signal.throwIfAborted();
		if (requestedNetwork && (!remoteNetwork || remoteNetwork.authority !== requestedNetwork.authority)) {
			throw new Error('BrowserRemoteNetworkUnavailable');
		}
		let network: IDisposable | undefined;
		let view: BrowserView;
		try {
			const storage = options.session;
			const contextId = this.sessionIdentity(storage, id);
			const persistent = storage.scope === BrowserViewStorageScope.Global || storage.scope === BrowserViewStorageScope.Workspace;
			const electronSession = this.createSession((persistent ? 'persist:' : '') + 'ash-browser-' + contextId);
			const session = BrowserSession.getOrCreate(contextId, storage.scope, electronSession);
			network = remoteNetwork ? await session.acquireRemote(remoteNetwork.tunnels, signal) : undefined;
			signal.throwIfAborted();
			let history = this.histories.get(session);
			if (!history) {
				const lease = await session.acquireHistory(() => this.instantiationService.createInstance(BrowserSessionHistory, session));
				try { signal.throwIfAborted(); this._register(lease); }
				catch (error) { lease.dispose(); throw error; }
				history = lease.history;
				this.histories.set(session, history);
			}
			view = this.instantiationService.createInstance(BrowserView, {
				remoteAuthority: remoteNetwork?.authority,
				id, window: this.options.window, view: this.createView(electronSession), initialUrl, network, creation: options, session, history,
				readPublicFavicon: this.options.readPublicFavicon,
				openContextMenu: (target: BrowserView, params: ContextMenuParams) => {
					void this.showContextMenu(target, params).catch(error => this.log.error('Could not open browser context menu', error));
				},
				emitEvent: (event: BrowserViewEvent) => {
					if (event.type === 'closed') {
						this.targets.deleteAndLeak(id);
						for (const controller of this.grants.get(id)?.values() ?? []) { controller.abort(); }
						this.grants.delete(id); this.audiences.delete(id);
					}
					if (!this.isDisposed) this.events.fire(event);
				},
			});
		} catch (error) { network?.dispose(); throw error; }
		this.targets.set(id, view);
		try {
			if (this.preloadConfiguration) { view.configurePreload(this.preloadConfiguration); }
			view.initialize(); return view;
		}
		catch (error) { this.targets.deleteAndDispose(id); throw error; }
	}
	async getState(id: string) { return this.target(id).getState(); }
	async respondToFileRequest(id: string, requestId: string, data: string | null) { this.target(id).respondToFileRequest(requestId, data); }
	async respondToAuthentication(id: string, requestId: string, credentials: { readonly username: string; readonly password: string; readonly remember: boolean; } | null) {
		await this.target(id).respondToAuthentication(requestId, credentials);
	}
	async respondToPasswordSave(id: string, requestId: string, save: boolean) { await this.target(id).respondToPasswordSave(requestId, save); }
	async respondToPasswordFill(id: string, requestId: string, accountId: string | null) { await this.target(id).respondToPasswordFill(requestId, accountId); }
	async setBrowserZoomIndex(id: string, index: number) { this.target(id).setBrowserZoomIndex(index); }
	async toggleDevTools(id: string) { this.target(id).toggleDevTools(); }
	async setDeviceEmulation(id: string, device: IBrowserDeviceProfile | undefined) { this.target(id).setDeviceEmulation(device); }
	async clearStorage(id: string) {
		const view = this.target(id);
		const session = view.session;
		session.cancelAuthentication();
		await view.clearAuthentication();
		await session.electronSession.clearStorageData();
		await session.electronSession.clearCache();
		session.permissions.clear();
	}
	public async clearAllData(): Promise<void> {
		await Promise.all(this.creations.values());
		const sessions = new Set(this.histories.keys());
		// Persisted partitions include pages that have no live tab in this window.
		const application = { scope: StorageScope.APPLICATION, id: 'application' };
		const snapshot = await this.storage.getItems(application);
		const persistent = new Set(await this.getPersistentSessionIds());
		for (const key of Object.keys(snapshot.entries)) {
			const match = /^browser\.history\.(?:entries|favicons)\.([a-f0-9]{64})$/u.exec(key);
			if (match) persistent.add(match[1]!);
		}
		for (const id of persistent) {
			if (!/^[a-f0-9]{64}$/u.test(id)) throw new TypeError('Invalid browser storage identity');
			sessions.add(BrowserSession.getOrCreate(id, BrowserViewStorageScope.Workspace,
				this.createSession('persist:ash-browser-' + id)));
		}
		for (const session of sessions) session.cancelAuthentication();
		for (const [, view] of this.targets) await view.clearAuthentication();
		await this.passwords.clear();
		if (!this.passwords.useInMemoryStorage) {
			const credentials = await this.storage.getItems(application);
			for (const key of Object.keys(credentials.entries)) {
				if (key.startsWith('browser.credentials.')) await this.storage.updateItems(application, key, null);
			}
		}
		for (const session of sessions) {
			await session.electronSession.clearAuthCache();
			await session.electronSession.closeAllConnections();
			await session.electronSession.clearStorageData();
			await session.electronSession.clearCache();
			session.permissions.clear();
			const lease = await session.acquireHistory(() => this.instantiationService.createInstance(BrowserSessionHistory, session));
			try { await lease.history.delete(); }
			finally { lease.dispose(); }
		}
	}
	public async getBrowserHistory(id: string): Promise<ISerializedBrowserHistoryEntriesSnapshot> {
		return this.histories.get(this.target(id).session)!.entries.serialize();
	}
	public async getWebsiteFavicon(origin: string): Promise<string | undefined> {
		let icon: string | undefined;
		let time = -Infinity;
		for (const history of this.histories.values()) {
			for (const entry of history.entries.items) {
				if (!entry.icon || entry.time < time || URL.parse(entry.url)?.origin !== origin) continue;
				const candidate = history.favicons.get(entry.icon);
				if (isBrowserFavicon(candidate)) { icon = candidate; time = entry.time; }
			}
		}
		return icon ?? this.options.readPublicFavicon(new URL('/favicon.ico', origin), AbortSignal.timeout(4000)).catch(() => undefined);
	}
	public async deleteBrowserHistory(id: string, entryIds?: readonly number[]): Promise<void> {
		await this.histories.get(this.target(id).session)!.delete(entryIds);
	}
	public async respondToUserControl(id: string, requestId: string, continueWithAgent: boolean): Promise<void> {
		this.tryGetBrowserView(id)?.respondToUserControl(requestId, continueWithAgent);
	}
	public async respondToPermission(id: string, requestId: string, allowed: boolean): Promise<void> { this.target(id).session.permissions.respond(id, requestId, allowed); }
	public async clearPermissions(id: string): Promise<void> { this.target(id).session.permissions.clear(); }
	public async cancelDownloads(id: string): Promise<void> { this.target(id).session.permissions.cancelDownloads(id); }
	async layout(id: string, bounds: IBrowserViewBounds, windowName?: string) {
		const window = windowName === undefined ? this.options.window : this.options.findAuxiliaryWindow?.(windowName);
		if (!window || window.isDestroyed()) throw new Error('BrowserWindowAccessDenied');
		this.target(id).layout(bounds, window);
	}
	async setVisible(id: string, visible: boolean) { this.target(id).setVisible(visible); }
	loadURL(id: string, url: string, signal?: AbortSignal) { return this.target(id).loadURL(url, signal); }
	goBack(id: string) { return this.target(id).goBack(); }
	goForward(id: string) { return this.target(id).goForward(); }
	reload(id: string, hard?: boolean) { return this.target(id).reload(hard); }
	async stop(id: string) { this.target(id).stop(); }
	async focus(id: string) { this.target(id).focus(); }
	async destroyBrowserView(id: string) { this.target(id); this.targets.deleteAndDispose(id); }
}
