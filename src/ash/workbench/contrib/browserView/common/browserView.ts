import type { VSBuffer } from '../../../../base/common/buffer.js';
import type { IBrowserViewDevToolsStateEvent, IBrowserViewFindInPageOptions, IBrowserElementSelectionOptions, IBrowserElementCommentsUpdate, IBrowserViewCaptureScreenshotOptions } from '../../../../platform/browserView/common/browserView.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { IBrowserViewService, type BrowserViewEvent, type IBrowserViewBounds, type IBrowserViewCreateOptions, type IBrowserViewInfo, type IBrowserViewOwner, type IBrowserViewNetwork, type IBrowserViewSessionOptions, type IBrowserViewState } from '../../../../platform/browserView/common/browserView.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { BrowserEditorInput, IBrowserEditorInputData } from './browserEditorInput.js';
import type { IntegratedBrowserOpenSource } from '../../../../platform/browserView/common/browserViewTelemetry.js';
import type { EditorOpenOptions, EditorOpenTarget } from '../../../services/editor/common/editorService.js';

export const BrowserViewEditorId = 'workbench.editor.browser';
export const BrowserNewTabPlacementSettingId = 'workbench.browser.newTabPlacement';
export type BrowserNewTabPlacement = 'activeGroup' | 'sideGroup' | 'window';

export const IBrowserViewWorkbenchService = createServiceIdentifier<IBrowserViewWorkbenchService>('browserViewWorkbenchService');

export interface IBrowserViewFilterContext {
	readonly sandboxSessionId?: string;
	readonly activeSessionId?: string;
}

/** Presentation filters do not grant access to a page; Main still enforces agent authority. */
export interface IBrowserViewContextualFilter {
	include(input: BrowserEditorInput, context: IBrowserViewFilterContext): boolean;
	readonly onDidChange?: Event<void>;
}

export interface IBrowserViewNetworkStatus {
	readonly label: string;
	readonly connected: boolean;
	readonly proxySupported: boolean | undefined;
}

/** Sessions supplies opening policy; the shared Workbench never inspects Session models. */
export interface IBrowserViewNetworkResolver {
	resolveNetwork(owner: IBrowserViewOwner): IBrowserViewNetwork | null | undefined;
	resolveStorageAffinity?(owner: IBrowserViewOwner): string | undefined;
	getNetworkStatus(network: IBrowserViewNetwork): IBrowserViewNetworkStatus;
	readonly onDidChangeNetworkStatus: Event<void>;
}

export interface IBrowserViewOpenHandler {
	/** Select the editor group before page creation yields. */
	resolveOpenTarget?(owner: IBrowserViewOwner, target: EditorOpenTarget | undefined): EditorOpenTarget | undefined;
	/** Capture context before asynchronous creation. The callback receives the opened tab, or undefined on failure. */
	onWillCreateBrowserView?(owner: IBrowserViewOwner, id: string, replaces?: BrowserEditorInput, target?: EditorOpenTarget): ((input: BrowserEditorInput | undefined) => void) | undefined;
	/** Adjust presentation for the destination or decline to attach the page. */
	resolveEditorOpenOptions?(input: BrowserEditorInput, owner: IBrowserViewOwner, options: EditorOpenOptions, target?: EditorOpenTarget): EditorOpenOptions | false | undefined;
}

export interface IBrowserViewWorkbenchCreateOptions extends Omit<IBrowserViewCreateOptions, 'session'> {
	readonly session?: IBrowserViewCreateOptions['session'];
}

export interface IBrowserViewOpenOptions {
	readonly sourceWindowId?: number;
	readonly openToSide?: boolean;
	readonly target?: EditorOpenTarget;
	readonly index?: number;
}

export interface IBrowserViewWorkbenchService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeBrowserViews: Event<void>;
	initialize(): Promise<void>;
	getKnownBrowserView(id: string): BrowserEditorInput | undefined;
	getKnownBrowserViews(): ReadonlyMap<string, BrowserEditorInput>;
	getContextualBrowserViews(context?: IBrowserViewFilterContext): Map<string, BrowserEditorInput>;
	registerContextualFilter(filter: IBrowserViewContextualFilter): IDisposable;
	registerOpenHandler(handler: IBrowserViewOpenHandler): IDisposable;
	registerNetworkResolver(resolver: IBrowserViewNetworkResolver): IDisposable;
	resolveNetwork(owner: IBrowserViewOwner): IBrowserViewNetwork | undefined;
	getNetworkStatus(network: IBrowserViewNetwork): IBrowserViewNetworkStatus;
	replaceBrowserView(input: BrowserEditorInput, session: IBrowserViewSessionOptions): Promise<BrowserEditorInput>;
	getOrCreateLazy(data: IBrowserEditorInputData): BrowserEditorInput;
	createBrowserView(options: IBrowserViewWorkbenchCreateOptions, source?: IntegratedBrowserOpenSource, openOptions?: IBrowserViewOpenOptions): Promise<BrowserEditorInput>;
}

export interface IBrowserViewModel extends IDisposable {
	readonly isDevToolsOpen: boolean;
	readonly onDidChangeDevToolsState: Event<IBrowserViewDevToolsStateEvent>;
	toggleDevTools(): Promise<void>;
	getConsoleLogs(): Promise<string>;
	getSelectedText(): Promise<string>;
	findInPage(text: string, options?: IBrowserViewFindInPageOptions): Promise<void>;
	stopFindInPage(keepSelection?: boolean): Promise<void>;
	toggleElementSelection(enabled?: boolean, options?: IBrowserElementSelectionOptions): Promise<void>;
	setElementComments(update: IBrowserElementCommentsUpdate): Promise<void>;
	toggleAreaSelection(enabled?: boolean): Promise<void>;
	captureScreenshot(options?: IBrowserViewCaptureScreenshotOptions): Promise<VSBuffer>;

	readonly id: string;
	readonly state: IBrowserViewState;
	readonly info: IBrowserViewInfo;
	readonly onDidChangeState: Event<IBrowserViewState>;
	readonly onDidClose: Event<void>;
	readonly onWillDispose: Event<void>;
	readonly onDidEvent: Event<BrowserViewEvent>;
	loadURL(url: string): Promise<void>;
	goBack(): Promise<void>;
	goForward(): Promise<void>;
	reload(hard?: boolean): Promise<void>;
	stop(): Promise<void>;
	focus(): Promise<void>;
	layout(bounds: IBrowserViewBounds, windowName?: string): Promise<void>;
	setVisible(visible: boolean): Promise<void>;
	getSharing(): Promise<readonly string[]>;
	setSharing(threadIds: readonly string[]): Promise<void>;
}

/** A renderer read model. Only Main computes page state; commands return to the same page owner. */
export class BrowserViewModel extends Disposable implements IBrowserViewModel {
	private readonly disposing = this._register(new Emitter<void>());
	public readonly onWillDispose = this.disposing.event;
	private readonly stateChanges = this._register(new Emitter<IBrowserViewState>());
	public readonly onDidChangeState = this.stateChanges.event;
	private readonly devToolsChanges = this._register(new Emitter<IBrowserViewDevToolsStateEvent>());
	public readonly onDidChangeDevToolsState = this.devToolsChanges.event;
	private readonly closed = this._register(new Emitter<void>());
	public readonly onDidClose = this.closed.event;
	private readonly events = this._register(new Emitter<BrowserViewEvent>());
	public readonly onDidEvent = this.events.event;
	private currentState: IBrowserViewState;
	private stateRevision = 0;
	private isClosed = false;

	constructor(private viewInfo: IBrowserViewInfo, @IBrowserViewService private readonly service: IBrowserViewService) {
		super();
		this.currentState = viewInfo.state;
		this._register(service.onDidEvent(event => {
			const id = event.type === 'created' ? event.info.id : event.type === 'stateChanged' ? event.state.targetId : event.targetId;
			if (id !== this.id || this.isClosed) { return; }
			if (event.type === 'canvasOpened') {
				this.viewInfo = event.info;
				this.stateRevision++;
				this.updateState(event.info.state);
			} else if (event.type === 'stateChanged' && event.state.targetId === this.id) {
				this.stateRevision++;
				this.updateState(event.state);
			} else if (event.type === 'closed' && event.targetId === this.id) {
				this.isClosed = true;
				this.closed.fire();
			}
			this.events.fire(event);
		}));
	}

	public get id(): string { return this.viewInfo.id; }
	public get state(): IBrowserViewState { return this.currentState; }
	public get isDevToolsOpen(): boolean { return this.state.isDevToolsOpen; }
	public get info(): IBrowserViewInfo { return { ...this.viewInfo, state: this.currentState }; }

	public async initialize(): Promise<void> {
		// A later event must win over an earlier snapshot whose IPC response arrives after it.
		const revision = this.stateRevision;
		const state = await this.service.getState(this.id);
		this.assertNotDisposed();
		if (this.isClosed) { throw new Error('BrowserTargetUnavailable'); }
		if (revision === this.stateRevision) {
			this.updateState(state);
		}
	}

	private updateState(state: IBrowserViewState): void {
		const devToolsChanged = state.isDevToolsOpen !== this.currentState.isDevToolsOpen;
		this.currentState = state;
		if (devToolsChanged) { this.devToolsChanges.fire({ isDevToolsOpen: state.isDevToolsOpen }); }
		this.stateChanges.fire(state);
	}

	public toggleDevTools(): Promise<void> { return this.service.toggleDevTools(this.id); }

	public getConsoleLogs(): Promise<string> { return this.service.getConsoleLogs(this.id); }
	public getSelectedText(): Promise<string> { return this.service.getSelectedText(this.id); }
	public findInPage(text: string, options?: IBrowserViewFindInPageOptions): Promise<void> { return this.service.findInPage(this.id, text, options); }
	public stopFindInPage(keepSelection?: boolean): Promise<void> { return this.service.stopFindInPage(this.id, keepSelection); }
	public toggleElementSelection(enabled?: boolean, options?: IBrowserElementSelectionOptions): Promise<void> { return this.service.toggleElementSelection(this.id, enabled, options); }
	public setElementComments(update: IBrowserElementCommentsUpdate): Promise<void> { return this.service.setElementComments(this.id, update); }
	public toggleAreaSelection(enabled?: boolean): Promise<void> { return this.service.toggleAreaSelection(this.id, enabled); }
	public captureScreenshot(options?: IBrowserViewCaptureScreenshotOptions): Promise<VSBuffer> { return this.service.captureScreenshot(this.id, options); }

	public loadURL(url: string): Promise<void> { return this.service.loadURL(this.id, url); }
	public goBack(): Promise<void> { return this.service.goBack(this.id); }
	public goForward(): Promise<void> { return this.service.goForward(this.id); }
	public reload(hard?: boolean): Promise<void> { return this.service.reload(this.id, hard); }
	public stop(): Promise<void> { return this.service.stop(this.id); }
	public focus(): Promise<void> { return this.service.focus(this.id); }
	public layout(bounds: IBrowserViewBounds, windowName?: string): Promise<void> { return this.service.layout(this.id, bounds, windowName); }
	public setVisible(visible: boolean): Promise<void> { return this.service.setVisible(this.id, visible); }
	public getSharing(): Promise<readonly string[]> { return this.service.getSharing(this.id); }
	public setSharing(threadIds: readonly string[]): Promise<void> { return this.service.setSharing(this.id, threadIds); }
	protected override disposeCore(): void { this.disposing.fire(); super.disposeCore(); }
}
