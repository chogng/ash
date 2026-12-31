import type { WorkbenchWindow } from '../../platform/agentHost/common/agent.js';
import { WebWorkerService } from '../../platform/webWorker/browser/webWorkerServiceImpl.js';
import { createAppServerFrameDecoder } from '../../platform/agentHost/browser/appServerFrameDecoder.js';
import { addDisposableListener, windowOpenNoOpener } from '../../base/browser/dom.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../base/common/lifecycle.js';
import { URI } from '../../base/common/uri.js';
import { hostedMobileEntry, hostedMobileKey } from '../../platform/remoteTunnel/common/mobileAccess.js';
import { authenticateWebAppServer, type AppServerWebSocketTransport } from '../../platform/agentHost/browser/appServerWebSocketTransport.js';
import { connectWebRendererApi, type ConnectedWebRendererApi, type RendererCapabilityContribution } from './webRendererApi.js';
import { BrowserClipboardService } from '../../platform/clipboard/browser/clipboardService.js';
import { normalizeExternalUrl } from '../../platform/opener/common/opener.js';
import { AppServerWebWorkspaceClient } from '../services/workspaces/browser/appServerWebWorkspaceClient.js';
import { createWebUpdateProvider } from '../services/update/browser/updateService.js';

declare const __ASH_WEB_APP_SERVER__: boolean;

/** Combine page-cache, visibility and network events into one recovery cycle. */
export function bindMobileConnection(win: Window, connection: Pick<ConnectedWebRendererApi, 'suspend' | 'resume'>): IDisposable {
	const listeners = new DisposableStore();
	let cached = false;
	// A successful handshake can use USB loopback even without internet access.
	let offline = false;
	let suspended = false;
	const update = () => {
		const next = cached || offline || win.document.hidden;
		if (next === suspended) return;
		suspended = next;
		if (next) connection.suspend();
		else connection.resume();
	};
	listeners.add(addDisposableListener(win.document, 'visibilitychange', update));
	listeners.add(addDisposableListener(win, 'offline', () => { offline = true; update(); }));
	listeners.add(addDisposableListener(win, 'online', () => { offline = false; update(); }));
	listeners.add(addDisposableListener<PageTransitionEvent>(win, 'pagehide', event => { if (event.persisted) { cached = true; update(); } }));
	listeners.add(addDisposableListener<PageTransitionEvent>(win, 'pageshow', event => {
		if (event.persisted) { cached = false; update(); }
	}));
	update();
	return listeners;
}

/** Connects a browser page to its App Server workspace before building either Workbench. */
export async function connectBrowserWorkbenchHost(windowKind: WorkbenchWindow, rendererCapabilities: readonly RendererCapabilityContribution[] = [], options: { readonly textDocuments?: boolean; readonly appTools?: boolean; readonly phone?: boolean; } = {}): Promise<IDisposable | undefined> {
	if (globalThis.ashWebWorkbenchHost !== undefined || !__ASH_WEB_APP_SERVER__) return undefined;
	let transport: AppServerWebSocketTransport | undefined;
	try {
		const parameters = new URLSearchParams(window.location.hash.slice(1));
		const hosted = window.location.pathname === hostedMobileEntry;
		const ticket = parameters.get(hosted ? hostedMobileKey : 'ash-ticket');
		if (parameters.has(hostedMobileKey) || parameters.has('ash-ticket')) {
			history.replaceState(history.state, '', window.location.pathname + window.location.search);
			if (!ticket || parameters.has(hosted ? 'ash-ticket' : hostedMobileKey)) throw new Error('Unsupported phone link');
		}
		const endpoint = new URL(hosted ? window.location.origin : parameters.get('ash-endpoint') ?? sessionStorage.getItem('ash.appServer.endpoint') ?? window.location.origin);
		transport = await authenticateWebAppServer(endpoint, sessionStorage, ticket);
		const workspaceClient = new AppServerWebWorkspaceClient(endpoint, transport.sessionToken, window, transport.sessionWorkspace);
		await workspaceClient.recoverPending();
		const connected = await connectWebRendererApi(transport, {
			externalOpener: {
				openExternal: async href => {
					windowOpenNoOpener(normalizeExternalUrl(href));
					return true;
				},
			},
			clipboardService: new BrowserClipboardService(window.navigator.clipboard),
		}, { capabilities: { window: windowKind, ...(options.textDocuments ? { textDocuments: { version: 2 } } : {}), ...(options.appTools ? { appTools: { version: 1, agents: true, desktop: false } } : {}) } }, rendererCapabilities, createAppServerFrameDecoder(new WebWorkerService()));
		globalThis.ashWebWorkbenchHost = {
			api: connected.api,
			encryptedMobileSession: transport.encryptedMobileSession,
			updateProvider: createWebUpdateProvider(window.document),
			webWorkspaceClient: workspaceClient,
			workspace: Object.freeze({
				id: connected.metadata.workspaceId,
				uri: URI.file(connected.metadata.workspaceRoot),
			}),
		};
		const lifecycle = options.phone ? bindMobileConnection(window, connected) : undefined;
		const authenticationLink = addDisposableListener(window, 'hashchange', () => {
			const parameters = new URLSearchParams(window.location.hash.slice(1));
			if ((parameters.has('ash-ticket') || parameters.has(hostedMobileKey)) && parameters.has('ash-endpoint')) window.location.reload();
		});
		return toDisposable(() => { authenticationLink.dispose(); lifecycle?.dispose(); connected.dispose(); transport?.dispose(); });
	} catch (error) {
		transport?.dispose();
		throw error;
	}
}
