import { EventEmitter } from 'node:events';
import { powerMonitorChannel } from '../../electron-main/nativeHostIpc.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { colorSchemeChannel } from '../../electron-main/nativeHostIpc.js';
import type { IColorScheme } from '../../../window/common/window.js';
import { WINDOW_ALWAYS_ON_TOP_CHANGED_CHANNEL, type IWindowAlwaysOnTopChangedEvent } from '../../../window/common/window.js';
import { isAdmin, NativeHostMainService } from '../../electron-main/nativeHostMainService.js';
import { nativeHostIpcRoutes, type INativeHostMainService } from '../../electron-main/nativeHostIpc.js';
import { NATIVE_HOST_SET_WINDOW_MATERIAL_CHANNEL, NATIVE_HOST_IS_ADMIN_CHANNEL, NATIVE_HOST_OPEN_AGENTS_WINDOW_CHANNEL, NATIVE_HOST_OPEN_WORKSPACE_CHANNEL } from '../../common/nativeHost.js';
import type { BrowserWindow } from 'electron';
import type { MessageBoxReturnValue } from '../../../../base/parts/sandbox/common/electronTypes.js';
import type { ISandboxGlobals } from '../../../../base/parts/sandbox/electron-browser/sandboxTypes.js';
import type { IMainProcessService } from '../../../ipc/common/mainProcessService.js';
import { DialogMainService } from '../../../dialogs/electron-main/dialogMainService.js';
import { validateNativeDialogOperation, validateOpenDialogResult, validateSaveDialogResult, validateMessageBoxResult } from '../../common/nativeHost.js';
import { applicationBadgeIpcRoute } from '../../electron-main/applicationBadge.js';

ensureNoDisposablesAreLeakedInTestSuite();

test('application badge IPC rejects invalid counts and oversized image dimensions', () => {
	const counts: number[] = [];
	const route = applicationBadgeIpcRoute(badge => counts.push(badge.count));
	const header = Buffer.from('89504e470d0a1a0a0000000d494844520000002000000020080600000000000000', 'hex');
	const image = () => 'data:image/png;base64,' + header.toString('base64');
	route.invoke(route.validate({ count: 2, description: '2 sessions', iconDataURL: image() }));
	header.writeUInt32BE(4096, 16);
	assert.throws(() => route.validate({ count: 2, description: '2 sessions', iconDataURL: image() }), /dimensions/);
	assert.throws(() => route.validate({ count: -1, description: '' }), /Invalid application badge/);
	route.invoke(route.validate({ count: 0, description: '' }));
	assert.deepEqual(counts, [2, 0]);
});

test('window material IPC accepts only a local sidebar width and appearance or a reset', () => {
	const route = nativeHostIpcRoutes({
		setWindowMaterial: options => options ? 'appkit-sidebar' : 'none',
	} as INativeHostMainService).find(route => route.channel === NATIVE_HOST_SET_WINDOW_MATERIAL_CHANNEL)!;
	const options = { sidebarWidth: 240.5, dark: true };
	assert.equal(route.invoke(route.validate(options)), 'appkit-sidebar');
	assert.equal(route.invoke(route.validate(null)), 'none');
	for (const invalid of [true, undefined, { ...options, windowId: 1 }, { ...options, dark: 1 },
		...[0, -10, Infinity, NaN, '300'].map(sidebarWidth => ({ ...options, sidebarWidth }))]) {
		assert.throws(() => route.validate(invalid), /Invalid window material/);
	}
});

test('window frame reads use the creation value and reject renderer arguments', async () => {
	const route = nativeHostIpcRoutes({ getTitleBarStyle: () => 'custom' } as INativeHostMainService).find(route => route.channel === 'ash:native-host:get-title-bar-style')!;
	assert.throws(() => route.validate({ titleBarStyle: 'system' }), /no arguments/);
	assert.equal(await route.invoke(route.validate(undefined)), 'custom');
});

test('desktop privilege reads use the desktop process and accept no renderer arguments', async () => {
	if (process.platform !== 'win32') {
		assert.equal(await isAdmin(), process.geteuid!() === 0);
	}
	let calls = 0;
	const route = nativeHostIpcRoutes({ isAdmin: async () => { calls++; return true; } } as INativeHostMainService).find(route => route.channel === NATIVE_HOST_IS_ADMIN_CHANNEL)!;
	assert.throws(() => route.validate({ pid: 123 }), /no arguments/);
	assert.equal(await route.invoke(route.validate(undefined)), true);
	assert.equal(calls, 1);
});

test('the Main color channel exposes only its named read and change event without arguments', async () => {
	using changes = new Emitter<IColorScheme>();
	const scheme = { dark: false, highContrast: true };
	const channel = colorSchemeChannel({
		_serviceBrand: undefined,
		onDidChangeColorScheme: changes.event,
		getColorScheme: () => scheme,
		getBackgroundColor: () => { throw new Error('Unexpected background read'); },
		getWindowSplash: () => { throw new Error('Unexpected splash read'); },
		saveWindowSplash: async () => { throw new Error('Unexpected splash write'); },
	});
	assert.deepEqual(await channel.call('window:1', 'getOSColorScheme'), scheme);
	await assert.rejects(channel.call('window:1', 'saveWindowTheme'), /Invalid system color scheme read/);
	await assert.rejects(channel.call('window:1', 'getOSColorScheme', { windowId: 2 }), /Invalid system color scheme read/);
	assert.throws(() => channel.listen('window:1', 'unknown'), /Invalid system color scheme subscription/);
	assert.throws(() => channel.listen('window:1', 'onDidChangeColorScheme', true), /Invalid system color scheme subscription/);
	const received: IColorScheme[] = [];
	using subscription = channel.listen<IColorScheme>('window:1', 'onDidChangeColorScheme')(value => received.push(value));
	changes.fire(scheme);
	subscription.dispose();
	changes.fire({ dark: true, highContrast: false });
	assert.deepEqual(received, [scheme]);
});


test('Agents Window handoff preserves optional context sources and rejects malformed attachments', async () => {
	let opened: unknown;
	const route = nativeHostIpcRoutes({ openAgentsWindow: async options => { opened = options; } } as INativeHostMainService).find(route => route.channel === NATIVE_HOST_OPEN_AGENTS_WINDOW_CHANNEL)!;
	const context = { id: 'file', kind: 'file', name: 'brief.ts', content: 'Snapshot', resource: 'file:///workspace/brief.ts' };
	const options = { draft: { text: '', contexts: [context, { id: 'text', kind: 'file', name: 'upload.txt', content: 'Upload' }] } };
	await route.invoke(route.validate(options));
	assert.deepEqual(opened, options);
	for (const attachment of [{ ...context, resource: 42 }, { ...context, unexpected: true }, { resource: context.resource }]) {
		assert.throws(() => route.validate({ draft: { ...options.draft, contexts: [attachment] } }), /Invalid Agents Window context/);
	}
});

test('Agents Window handoff validates inline code reference positions against the message', async () => {
	const route = nativeHostIpcRoutes({ openAgentsWindow: async () => { } } as INativeHostMainService).find(route => route.channel === NATIVE_HOST_OPEN_AGENTS_WINDOW_CHANNEL)!;
	const context = { id: 'selection', kind: 'codeSelection', name: 'file.ts (6-9)', content: 'Selected code', reference: { start: 8, end: 21 } };
	const options = { draft: { text: 'Explain file.ts (6-9)', contexts: [context] } };
	assert.deepEqual(route.validate(options), options);
	assert.deepEqual(route.validate({ draft: { ...options.draft, contexts: [{ ...context, kind: 'file' }] } }), { draft: { ...options.draft, contexts: [{ ...context, kind: 'file' }] } });
	assert.deepEqual(route.validate({ draft: { ...options.draft, contexts: [{ ...context, kind: 'image' }] } }), { draft: { ...options.draft, contexts: [{ ...context, kind: 'image' }] } });
	for (const reference of [{ start: -1, end: 21 }, { start: 8.5, end: 21 }, { start: 8, end: 22 }, { start: 7, end: 21 }, { start: 8, end: 8 }, null, { start: 8, end: 21, extra: true }]) {
		assert.throws(() => route.validate({ draft: { ...options.draft, contexts: [{ ...context, reference }] } }), /Invalid Agents Window context reference/);
	}
});

test('Agents Window handoff accepts validated inline references for folders, sessions and tool configuration', () => {
	const route = nativeHostIpcRoutes({ openAgentsWindow: async () => { } } as INativeHostMainService).find(route => route.channel === NATIVE_HOST_OPEN_AGENTS_WINDOW_CHANNEL)!;
	for (const kind of ['directory', 'session', 'toolSelection', 'instruction', 'registeredSource']) {
		const context = { id: kind, kind, name: 'context', content: 'snapshot', reference: { start: 7, end: 14 } };
		assert.doesNotThrow(() => route.validate({ draft: { text: 'Review context please', contexts: [context] } }));
	}
});


test('the Renderer Host transports shared dialog options, complete results, and cancellation through Main routes', async () => {
	const original = Object.getOwnPropertyDescriptor(globalThis, 'ash');
	const { AgentsWindowInvitationState } = await import('../../../chat/common/agentsWindowInvitation.js');
	const { buildOpenSessionLinkUri } = await import('../../../agentHost/common/openSessionLink.js');
	using invitations = new AgentsWindowInvitationState(() => 86_400_000, { editorSessionCount: 0, lastShown: undefined, agentsWindowSessionCount: 0, lastAgentsWindowSessionCreated: undefined });
	let malformedState = false;
	const requests: unknown[] = [];
	let finish!: (result: MessageBoxReturnValue) => void;
	let mainSignal: AbortSignal | undefined;
	let messageShows = 0;
	const window = { id: 7 } as BrowserWindow;
	using dialogs = new DialogMainService({
		showOpenDialog: async (options, owner) => {
			assert.equal(owner, window);
			requests.push(options);
			return { canceled: false, filePaths: ['/one.md', '/two.md'], bookmarks: ['first', 'second'] };
		},
		showSaveDialog: async (options, owner) => {
			assert.equal(owner, window);
			requests.push(options);
			return { canceled: false, filePath: '/report.md', bookmark: 'saved' };
		},
		showMessageBox: async options => {
			messageShows++;
			mainSignal = options.signal;
			return new Promise(resolve => { finish = resolve; });
		},
	});
	let frameStyle: unknown = 'custom';
	let pinListener: ((value: unknown) => void) | undefined;
	const routes = nativeHostIpcRoutes({
		getAgentHostEditorState: () => malformedState ? { ...invitations.getState(), revision: NaN } : invitations.getState(),
		updateAgentHostEditorState: async update => invitations.update(7, update),
		claimAgentsWindowInvitation: resource => invitations.claim(7, resource),
		markAgentsWindowInvitationShown: async id => invitations.markShown(7, id),
		releaseAgentsWindowInvitation: id => invitations.release(7, id),
		getTitleBarStyle: () => frameStyle,
		showOpenDialog: options => dialogs.showOpenDialog(options, window),
		showSaveDialog: options => dialogs.showSaveDialog(options, window),
		performDialogOperation: operation => dialogs.perform(window, operation),
	} as INativeHostMainService);
	const globals: ISandboxGlobals = {
		ipcRenderer: {
			send: () => { throw new Error('Unexpected send'); },
			on: (channel, listener) => {
				assert.equal(channel, WINDOW_ALWAYS_ON_TOP_CHANGED_CHANNEL);
				pinListener = listener;
				return { dispose() { pinListener = undefined; } };
			},
			async invoke(channel, value) {
				const route = routes.find(route => route.channel === channel);
				assert.ok(route);
				return structuredClone(await route.invoke(route.validate(structuredClone(value))));
			},
		},
		ipcMessagePort: { acquire: () => { throw new Error('Unexpected port request'); } },
		process: { platform: process.platform, arch: process.arch, isBuilt: false },
		webUtils: { getPathForFile: () => '' },
	};
	Object.defineProperty(globalThis, 'ash', { configurable: true, value: globals });
	try {
		const { createNativeHostApi } = await import('../../electron-browser/nativeHostApi.js');
		const mainProcess: IMainProcessService = {
			_serviceBrand: undefined,
			getChannel: () => ({ call: async () => { throw new Error('Unexpected channel call'); }, listen: () => { throw new Error('Unexpected channel event'); } }),
			registerChannel: () => { throw new Error('Unexpected channel registration'); },
		};
		const host = createNativeHostApi(mainProcess);
		const pinEvents: IWindowAlwaysOnTopChangedEvent[] = [];
		const pinSubscription = host.onDidChangeWindowAlwaysOnTop(event => pinEvents.push(event));
		const pinnedWindow = { windowName: 'ash-auxiliary-12345678-1234-1234-1234-123456789abc', alwaysOnTop: true };
		pinListener!(pinnedWindow);
		assert.deepEqual(pinEvents, [pinnedWindow]);
		assert.throws(() => pinListener!({ alwaysOnTop: 'true' }), /Invalid window always-on-top change/);
		pinSubscription.dispose();
		assert.equal(pinListener, undefined);
		const activityResource = buildOpenSessionLinkUri('s', 't', 'local').toJSON();
		await host.updateAgentHostEditorState({ kind: 'request', resource: activityResource, isNewSession: true, requestSequence: 1 });
		await host.updateAgentHostEditorState({ kind: 'sessions', sessions: [{ resource: activityResource, inProgress: true, needsInput: false }] });
		assert.equal((await host.getAgentHostEditorState()).editorSessionCount, 1);
		const invitation = await host.claimAgentsWindowInvitation(activityResource);
		assert.equal(invitation?.windowId, 7);
		assert.deepEqual(invitation?.resource, activityResource);
		await host.markAgentsWindowInvitationShown(invitation!.id);
		assert.deepEqual((await host.getAgentHostEditorState()).lastShown, { timestamp: 86_400_000, editorSessionCount: 1 });
		await host.releaseAgentsWindowInvitation(invitation!.id);
		assert.equal((await host.getAgentHostEditorState()).invitation, undefined);
		malformedState = true;
		await assert.rejects(host.getAgentHostEditorState(), /Invalid editor activity state/);
		malformedState = false;
		assert.equal(await host.getTitleBarStyle(), 'custom');
		frameStyle = 'invalid';
		await assert.rejects(host.getTitleBarStyle(), /Unknown window title bar style/);
		frameStyle = 'custom';
		const open = { title: 'Import', properties: ['openFile', 'multiSelections', 'showHiddenFiles'] as const, securityScopedBookmarks: true };
		const save = { title: 'Export', nameFieldLabel: 'Name', showsTagField: false, properties: ['showOverwriteConfirmation'] as const, securityScopedBookmarks: true };
		assert.deepEqual(await host.showOpenDialog({ ...open, properties: [...open.properties] }), { canceled: false, filePaths: ['/one.md', '/two.md'], bookmarks: ['first', 'second'] });
		assert.deepEqual(await host.showSaveDialog({ ...save, properties: [...save.properties] }), { canceled: false, filePath: '/report.md', bookmark: 'saved' });
		assert.deepEqual(requests, [{ ...open, properties: [...open.properties], defaultPath: undefined }, { ...save, properties: [...save.properties] }]);

		const controller = new AbortController();
		const pending = host.showMessageBox({ message: 'Waiting', buttons: ['Continue', 'Cancel'], cancelId: 1, signal: controller.signal });
		await Promise.resolve();
		await Promise.resolve();
		assert.ok(mainSignal);
		assert.notEqual(mainSignal, controller.signal);
		controller.abort();
		assert.equal(mainSignal.aborted, true);
		finish({ response: 0, checkboxChecked: true });
		assert.deepEqual(await pending, { response: 1, checkboxChecked: false });
		assert.deepEqual(await host.showMessageBox({ message: 'Already cancelled', cancelId: 0, signal: controller.signal }), { response: 0, checkboxChecked: false });
		assert.equal(messageShows, 1);
		const withoutCancelButton = new AbortController();
		const cancellable = host.showMessageBox({ message: 'Waiting without a cancel button', cancelId: -1, signal: withoutCancelButton.signal });
		await Promise.resolve();
		await Promise.resolve();
		withoutCancelButton.abort();
		finish({ response: 0, checkboxChecked: false });
		assert.deepEqual(await cancellable, { response: -1, checkboxChecked: false });
	} finally {
		if (original) Object.defineProperty(globalThis, 'ash', original);
		else Reflect.deleteProperty(globalThis, 'ash');
	}
});

test('dialog boundaries reject legacy requests, non-transferable signals, and malformed results', () => {
	for (const options of [{ message: 'Question', signal: new AbortController().signal }, { message: 'Question', cancelId: 4, buttons: ['Cancel'] }, { message: 'Question', type: 'custom' }]) {
		assert.throws(() => validateNativeDialogOperation({ kind: 'show', id: 1, options }), TypeError);
	}
	assert.throws(() => validateNativeDialogOperation({ kind: 'show', id: 1, request: { kind: 'confirmation', message: 'Question' } }), TypeError);
	assert.throws(() => validateOpenDialogResult(['/one.md']), TypeError);
	assert.throws(() => validateOpenDialogResult({ canceled: false, filePaths: [42] }), TypeError);
	assert.throws(() => validateSaveDialogResult('/report.md'), TypeError);
	assert.throws(() => validateSaveDialogResult({ canceled: 'false', filePath: '/report.md' }), TypeError);
	assert.throws(() => validateMessageBoxResult({ response: 0, checkboxChecked: 'false' }), TypeError);
	assert.deepEqual(validateOpenDialogResult({ canceled: true, filePaths: [] }), { canceled: true, filePaths: [] });
	assert.deepEqual(validateSaveDialogResult({ canceled: true, filePath: '' }), { canceled: true, filePath: '' });
});


test('Agents Window handoff keeps terminal snapshots and inline positions in the same validated context', () => {
	const context = { id: 'terminal', kind: 'terminal', name: 'Terminal: Shell', content: 'Captured output', terminalSnapshot: { text: 'captured', columns: 80 }, reference: { start: 7, end: 22 } };
	const options = { draft: { text: 'Review Terminal: Shell ', contexts: [context] } };
	const route = nativeHostIpcRoutes({ openAgentsWindow: async () => { } } as INativeHostMainService).find(route => route.channel === NATIVE_HOST_OPEN_AGENTS_WINDOW_CHANNEL)!;
	assert.deepEqual(route.validate(options), options);
	assert.throws(() => route.validate({ draft: { ...options.draft, contexts: [{ ...context, terminalSnapshot: { text: 'captured', columns: 0 } }] } }), /Invalid terminal snapshot/);
	assert.throws(() => route.validate({ draft: { ...options.draft, contexts: [{ ...context, reference: { start: 0, end: 22 } }] } }), /Invalid Agents Window context reference/);
});

test('invitation IPC binds ownership to trusted windows and normalizes resources before activity updates', async () => {
	const { TrustedIpcRouter } = await import('../../../ipc/electron-main/trustedIpcRouter.js');
	const { AgentsWindowInvitationState } = await import('../../../chat/common/agentsWindowInvitation.js');
	const { buildOpenSessionLinkUri } = await import('../../../agentHost/common/openSessionLink.js');
	const channels = await import('../../common/nativeHost.js');
	const handlers = new Map<string, (event: import('../../../ipc/electron-main/trustedIpcRouter.js').IpcMainInvokeEventLike, params: unknown) => unknown>();
	using router = new TrustedIpcRouter({ handle: (channel, listener) => { handlers.set(channel, listener); }, removeHandler: channel => { handlers.delete(channel); } });
	using state = new AgentsWindowInvitationState(() => 86_400_000, { editorSessionCount: 0, lastShown: undefined, agentsWindowSessionCount: 0, lastAgentsWindowSessionCreated: undefined });
	const target = () => { const frame = { url: 'file:///trusted.html' }; return { webContents: { mainFrame: frame }, allowedEntryUrls: new Set([frame.url]) }; };
	const first = target(); const second = target();
	const routes = (windowId: number) => nativeHostIpcRoutes({
		getAgentHostEditorState: () => state.getState(), updateAgentHostEditorState: async update => state.update(windowId, update),
		claimAgentsWindowInvitation: resource => state.claim(windowId, resource), markAgentsWindowInvitationShown: async id => state.markShown(windowId, id), releaseAgentsWindowInvitation: id => state.release(windowId, id),
	} as INativeHostMainService);
	using firstRegistration = router.register(first, routes(1));
	using secondRegistration = router.register(second, routes(2));
	const call = (owner: typeof first, channel: string, value?: unknown) => handlers.get(channel)!({ sender: owner.webContents, senderFrame: owner.webContents.mainFrame }, structuredClone(value));
	const resource = buildOpenSessionLinkUri('session', 'thread', 'local').toJSON();
	const request = { kind: 'request', resource, isNewSession: true, requestSequence: 1 };
	for (const malformed of [{ ...request, windowId: 2 }, { ...request, isNewSession: 'true' }, { ...request, requestSequence: -1 }, { ...request, requestSequence: NaN }, { ...request, resource: { ...resource, external: 'agent-host-session://local/open?sessionId=other&threadId=t' } }, { kind: 'sessions', sessions: [{ resource, windowId: 2, inProgress: true, needsInput: false }] }, { kind: 'sessions', sessions: new Array(129).fill({ resource, inProgress: true, needsInput: false }) }, { ...request, resource: { ...resource, query: 'sessionId=s&sessionId=other&threadId=t' } }]) {
		assert.throws(() => call(first, channels.AGENT_HOST_EDITOR_UPDATE_CHANNEL, malformed));
	}
	assert.throws(() => call(target(), channels.AGENT_HOST_EDITOR_UPDATE_CHANNEL, request), /Untrusted/);
	assert.throws(() => handlers.get(channels.AGENT_HOST_EDITOR_UPDATE_CHANNEL)!({ sender: first.webContents, senderFrame: { url: 'file:///trusted.html' } }, request), /main frame/);
	assert.deepEqual(state.getState().sessions, []);
	await call(first, channels.AGENT_HOST_EDITOR_UPDATE_CHANNEL, request);
	await call(first, channels.AGENT_HOST_EDITOR_UPDATE_CHANNEL, { kind: 'sessions', sessions: [{ resource, inProgress: true, needsInput: false }] });
	const claim = await call(first, channels.AGENTS_WINDOW_INVITATION_CLAIM_CHANNEL, resource) as import('../../../chat/common/agentsWindowInvitation.js').IAgentsWindowInvitation;
	assert.equal(claim.windowId, 1);
	await call(second, channels.AGENTS_WINDOW_INVITATION_SHOWN_CHANNEL, claim.id);
	await call(second, channels.AGENTS_WINDOW_INVITATION_RELEASE_CHANNEL, claim.id);
	assert.equal(state.getState().lastShown, undefined);
	assert.equal(state.getState().invitation?.id, claim.id);
	await call(first, channels.AGENTS_WINDOW_INVITATION_SHOWN_CHANNEL, claim.id);
	assert.deepEqual(state.getState().lastShown, { timestamp: 86_400_000, editorSessionCount: 1 });
	firstRegistration.dispose();
	assert.throws(() => call(first, channels.AGENTS_WINDOW_INVITATION_RELEASE_CHANNEL, claim.id), /Untrusted/);
});


test('workspace IPC preserves the new-window policy and validates legacy and structured requests', async () => {
	const opened: unknown[] = [];
	const route = nativeHostIpcRoutes({ openWorkspace: async (root, forceNewWindow) => { opened.push({ root, forceNewWindow }); } } as INativeHostMainService).find(route => route.channel === NATIVE_HOST_OPEN_WORKSPACE_CHANNEL)!;
	await route.invoke(route.validate('/workspace'));
	await route.invoke(route.validate({ root: '/clone', forceNewWindow: true }));
	assert.deepEqual(opened, [{ root: '/workspace', forceNewWindow: false }, { root: '/clone', forceNewWindow: true }]);
	for (const value of ['', { root: '/clone', forceNewWindow: 'true' }, { root: '/clone', other: true }, { root: '/clone\0' }]) {
		assert.throws(() => route.validate(value), /Invalid workspace request/);
	}
	assert.equal(opened.length, 2);
});


test('power monitor IPC observes only OS events and releases listeners with its subscription', async () => {
	const monitor = new EventEmitter();
	const channel = powerMonitorChannel(monitor);
	await assert.rejects(channel.call('window:1', 'suspend'), /subscriptions only/);
	assert.throws(() => channel.listen('window:1', 'resume'), /Invalid power monitor/);
	assert.throws(() => channel.listen('window:1', 'onDidResumeOS', { windowId: 2 }), /Invalid power monitor/);
	const received: string[] = [];
	using suspend = channel.listen<void>('window:1', 'onDidSuspendOS')(() => received.push('sleep'));
	using resume = channel.listen<void>('window:1', 'onDidResumeOS')(() => received.push('wake'));
	monitor.emit('suspend', { ignored: true });
	monitor.emit('resume', { ignored: true });
	assert.deepEqual(received, ['sleep', 'wake']);
	suspend.dispose();
	resume.dispose();
	assert.equal(monitor.listenerCount('suspend'), 0);
	assert.equal(monitor.listenerCount('resume'), 0);
	monitor.emit('resume');
	assert.deepEqual(received, ['sleep', 'wake']);
});

const terminalTransfer = {
	id: 'handoff-1', state: '{"screen":"opaque"}',
	lease: { terminalId: 'terminal-1', dirId: 'workspace-folder', reconnectToken: 'a'.repeat(64), reconnectGracePeriodMillis: 30_000 },
};

test('transfer preflight accepts a persistent credential but Main requires detach before offering it', async () => {
	const { validateTerminalWindowTransferMove } = await import('../../common/nativeHost.js');
	const { TerminalWindowTransferHost } = await import('../../electron-main/nativeHostMainService.js');
	const transfer = { ...terminalTransfer, lease: { ...terminalTransfer.lease, reconnectGracePeriodMillis: 0 } };
	assert.deepEqual(validateTerminalWindowTransferMove({ transfer }), { transfer });
	using host = new TerminalWindowTransferHost({ getWindow: () => undefined, openWindow: async () => { assert.fail('detach is required before opening a window'); } });
	await assert.rejects(host.move(1, transfer), /requires a detached lease/);
});

test('terminal handoff IPC validates bounded opaque payloads and excludes sender identities', async () => {
	const { NATIVE_HOST_TERMINAL_MOVE_CHANNEL, NATIVE_HOST_TERMINAL_TAKE_CHANNEL, NATIVE_HOST_TERMINAL_COMPLETE_CHANNEL } = await import('../../common/nativeHost.js');
	const received: unknown[] = [];
	const routes = nativeHostIpcRoutes({
		moveTerminalToWindow: async (...args) => { received.push(args); return { id: terminalTransfer.id }; },
		takeTerminalTransfer: () => terminalTransfer,
		completeTerminalTransfer: result => { received.push(result); },
	} as INativeHostMainService);
	const move = routes.find(route => route.channel === NATIVE_HOST_TERMINAL_MOVE_CHANNEL)!;
	await move.invoke(move.validate({ transfer: terminalTransfer, targetWindowId: 8 }));
	assert.deepEqual(received[0], [terminalTransfer, 8]);
	for (const malformed of [
		{ transfer: terminalTransfer, sourceWindowId: 4 },
		{ transfer: terminalTransfer, targetWindowId: 0 },
		{ transfer: { ...terminalTransfer, state: 'x'.repeat(64 * 1024 * 1024 + 1) } },
		{ transfer: { ...terminalTransfer, lease: { ...terminalTransfer.lease, reconnectToken: 'secret' } } },
		{ transfer: { ...terminalTransfer, lease: { ...terminalTransfer.lease, hostIdentity: 'other-host' } } },
	]) assert.throws(() => move.validate(malformed), /Invalid terminal transfer/);
	const take = routes.find(route => route.channel === NATIVE_HOST_TERMINAL_TAKE_CHANNEL)!;
	assert.throws(() => take.validate({ windowId: 8 }), /no arguments/);
	assert.deepEqual(await take.invoke(take.validate(undefined)), terminalTransfer);
	const complete = routes.find(route => route.channel === NATIVE_HOST_TERMINAL_COMPLETE_CHANNEL)!;
	assert.throws(() => complete.validate({ id: 'handoff-1', windowId: 8 }), /Invalid terminal transfer result/);
	assert.throws(() => complete.validate({ id: 'handoff-1', lease: terminalTransfer.lease }), /Invalid terminal transfer result/);
	assert.throws(() => complete.validate({ id: 'handoff-1', error: '' }), /Invalid terminal transfer result/);
	await complete.invoke(complete.validate({ id: 'handoff-1' }));
	assert.deepEqual(received[1], { id: 'handoff-1' });
});

test('terminal handoff is claimed once by its target and completion resolves only its source', async () => {
	const { TerminalWindowTransferHost } = await import('../../electron-main/nativeHostMainService.js');
	const requests: number[] = [];
	const windows = new Map([1, 2, 3].map(id => [id, { workspaceId: 'workspace', remoteAuthority: undefined, requestTransfer: () => requests.push(id) }]));
	using transfers = new TerminalWindowTransferHost({ getWindow: id => windows.get(id), openWindow: async () => 2 });
	let completed = false;
	const moving = transfers.move(1, terminalTransfer, 2).then(result => { completed = true; return result; });
	assert.deepEqual(requests, [2]);
	assert.equal(transfers.take(3), undefined);
	assert.throws(() => transfers.complete(2, { id: terminalTransfer.id }), /not owned/);
	assert.deepEqual(transfers.take(2), terminalTransfer);
	assert.equal(transfers.take(2), undefined);
	assert.equal(completed, false);
	assert.throws(() => transfers.complete(3, { id: terminalTransfer.id }), /not owned/);
	transfers.complete(2, { id: terminalTransfer.id });
	assert.deepEqual(await moving, { id: terminalTransfer.id });
	assert.equal(completed, true);
	assert.throws(() => transfers.complete(2, { id: terminalTransfer.id }), /not owned/);
});

test('terminal handoff rejects different workspaces or execution hosts and fails on target closure', async () => {
	const { TerminalWindowTransferHost } = await import('../../electron-main/nativeHostMainService.js');
	const windows = new Map<number, { workspaceId: string; remoteAuthority: string | undefined; requestTransfer(): void; }>([
		[1, { workspaceId: 'workspace', remoteAuthority: 'ssh+first', requestTransfer() { } }],
		[2, { workspaceId: 'other-workspace', remoteAuthority: 'ssh+first', requestTransfer() { } }],
		[3, { workspaceId: 'workspace', remoteAuthority: 'ssh+second', requestTransfer() { } }],
		[4, { workspaceId: 'workspace', remoteAuthority: 'ssh+first', requestTransfer() { } }],
	]);
	using transfers = new TerminalWindowTransferHost({ getWindow: id => windows.get(id), openWindow: async () => 4 });
	await assert.rejects(transfers.move(1, terminalTransfer, 2), /same workspace and execution host/);
	await assert.rejects(transfers.move(1, terminalTransfer, 3), /same workspace and execution host/);
	await assert.rejects(transfers.move(1, terminalTransfer, 1), /another window/);
	const moving = transfers.move(1, terminalTransfer);
	const rejected = assert.rejects(moving, /closed or reloaded/);
	await Promise.resolve();
	assert.deepEqual(transfers.take(4), terminalTransfer);
	transfers.resetWindow(4);
	await rejected;
	assert.equal(transfers.take(4), undefined);
});

test('terminal handoff returns rollback leases and opening errors or expiry release pending credentials', async () => {
	const { TerminalWindowTransferHost } = await import('../../electron-main/nativeHostMainService.js');
	const window = { workspaceId: 'workspace', remoteAuthority: undefined, requestTransfer() { } };
	using failedOpen = new TerminalWindowTransferHost({ getWindow: () => window, openWindow: async () => { throw new Error('open cancelled'); } });
	await assert.rejects(failedOpen.move(1, terminalTransfer), /open cancelled/);
	using transfers = new TerminalWindowTransferHost({ getWindow: () => window, openWindow: async () => 2 });
	const moving = transfers.move(1, terminalTransfer, 2);
	transfers.take(2);
	const rotated = { ...terminalTransfer.lease, reconnectToken: 'b'.repeat(64) };
	assert.throws(() => transfers.complete(2, { id: terminalTransfer.id, error: 'attach failed', lease: { ...rotated, terminalId: 'another-process' } }), /another process/);
	transfers.complete(2, { id: terminalTransfer.id, error: 'attach failed', lease: rotated });
	assert.deepEqual(await moving, { id: terminalTransfer.id, error: 'attach failed', lease: rotated });
	const expiring = transfers.move(1, { ...terminalTransfer, lease: { ...terminalTransfer.lease, reconnectGracePeriodMillis: 1_001 } }, 2);
	await assert.rejects(expiring, /timed out/);
	assert.equal(transfers.take(2), undefined);
});

test('a claimed terminal handoff completes after the source window exits without rolling back its target', async () => {
	const { TerminalWindowTransferHost } = await import('../../electron-main/nativeHostMainService.js');
	const windows = new Map([1, 2].map(id => [id, { workspaceId: 'workspace', remoteAuthority: undefined, requestTransfer() { } }]));
	using transfers = new TerminalWindowTransferHost({ getWindow: id => windows.get(id), openWindow: async () => 2 });
	const moving = transfers.move(1, terminalTransfer, 2);
	assert.deepEqual(transfers.take(2), terminalTransfer);
	windows.delete(1);
	transfers.resetWindow(1);
	assert.doesNotThrow(() => transfers.complete(2, { id: terminalTransfer.id }));
	await moving;
});

test('NativeHostMainService restores and persists invitation history and wires per-window host controls', async () => {
	const { DisposableStore } = await import('../../../../base/common/lifecycle.js');
	const { InstantiationService } = await import('../../../instantiation/common/instantiationService.js');
	const { IDialogMainService } = await import('../../../dialogs/electron-main/dialogMainService.js');
	const { IApplicationStorageMainService } = await import('../../../storage/electron-main/storageMainService.js');
	const { StorageScope } = await import('../../../storage/common/storage.js');
	const { ILogService, NullLoggerService } = await import('../../../log/common/log.js');
	const { EnvironmentMainService, IEnvironmentMainService } = await import('../../../environment/electron-main/environmentMainService.js');
	const { AGENT_HOST_EDITOR_STATE_CHANGED_CHANNEL } = await import('../../common/nativeHost.js');
	const { EDITOR_AGENT_HOST_SESSIONS_STORAGE_KEY } = await import('../../../chat/common/agentsWindowInvitation.js');
	const { buildOpenSessionLinkUri } = await import('../../../agentHost/common/openSessionLink.js');
	const { tmpdir } = await import('node:os');

	const entries: Record<string, { value: string; target: number; }> = {
		[EDITOR_AGENT_HOST_SESSIONS_STORAGE_KEY]: { value: '2', target: 1 },
	};
	const storage = {
		_serviceBrand: undefined,
		getItems: async () => ({ identity: { scope: StorageScope.APPLICATION, id: 'application' }, revision: 1, isNew: false, entries: { ...entries } }),
		updateItems: async (_identity: unknown, key: string, item: { value: string; target: number; } | null) => {
			if (item === null) delete entries[key];
			else entries[key] = item;
			return { revision: 2 };
		},
	} as unknown as import('../../../storage/electron-main/storageMainService.js').IApplicationStorageMainService;
	using dialogs = new DialogMainService({
		showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
		showSaveDialog: async () => ({ canceled: true, filePath: '' }),
		showMessageBox: async () => ({ response: 0, checkboxChecked: false }),
	});
	using services = new InstantiationService();
	services.registerInstance(IDialogMainService, dialogs);
	services.registerInstance(IApplicationStorageMainService, storage);
	services.registerInstance(ILogService, new NullLoggerService());
	services.registerInstance(IEnvironmentMainService, new EnvironmentMainService({
		appRoot: tmpdir(),
		isBuilt: false,
		userDataPath: tmpdir(),
		profileRoot: tmpdir(),
		rendererRoot: tmpdir(),
		developmentLauncher: false,
	}));

	using onWillLoad = new Emitter<void>();
	const sent: { channel: string; args: unknown[]; }[] = [];
	const controlUpdates: unknown[] = [];
	const materials: unknown[] = [];
	const revealed: string[] = [];
	let devToolsToggles = 0;
	const webContents = Object.assign(new EventEmitter(), { toggleDevTools: () => { devToolsToggles++; } });
	const window = { id: 11, webContents, isDestroyed: () => false, isFocused: () => true } as unknown as BrowserWindow;
	const handle = {
		onWillLoad: onWillLoad.event,
		send: (channel: string, ...args: unknown[]) => { sent.push({ channel, args }); },
		updateWindowControls: (options: unknown) => { controlUpdates.push(options); },
		setWindowMaterial: (options: unknown) => { materials.push(options); return options ? 'appkit-sidebar' as const : 'none' as const; },
	};
	using nativeHost = services.createInstance(NativeHostMainService, {
		terminalTransferHost: { getWindow: () => undefined, openWindow: async () => 12 },
		isWorkbenchWindow: id => id === 11,
		getWindowHandle: id => id === 11 ? handle : undefined,
		isAccessibilitySupportEnabled: () => true,
		revealFile: path => { revealed.push(path); },
	});
	using windowDisposables = new DisposableStore();
	const overrides = {
		getTitleBarStyle: () => 'custom' as const,
		openWindow: async () => { },
		openWorkspace: async () => { },
		openAgentsWindow: async () => { },
		syncSystemWideKeybindings: () => ({ failed: [] }),
	};
	assert.throws(() => nativeHost.createWindowHost(window, windowDisposables, overrides), /not initialized/);
	await nativeHost.initialize();

	const host = nativeHost.createWindowHost(window, windowDisposables, overrides);
	assert.equal(host.getAgentHostEditorState().editorSessionCount, 2);
	const resourceUri = buildOpenSessionLinkUri('session', 'thread', 'local');
	const resource = resourceUri.toJSON();
	await host.updateAgentHostEditorState({ kind: 'request', resource, isNewSession: true, requestSequence: 1 });
	await host.updateAgentHostEditorState({ kind: 'sessions', sessions: [{ resource, inProgress: true, needsInput: false }] });
	assert.equal(host.getAgentHostEditorState().editorSessionCount, 3);
	assert.equal(entries[EDITOR_AGENT_HOST_SESSIONS_STORAGE_KEY]?.value, '3');
	assert.ok(sent.some(entry => entry.channel === AGENT_HOST_EDITOR_STATE_CHANGED_CHANNEL));

	const claim = host.claimAgentsWindowInvitation(resourceUri);
	assert.equal(claim?.windowId, 11);
	onWillLoad.fire();
	assert.equal(host.getAgentHostEditorState().invitation, undefined);

	assert.throws(() => host.revealFile('relative/path.txt'), TypeError);
	host.revealFile(tmpdir());
	assert.deepEqual(revealed, [tmpdir()]);
	assert.equal(host.isAccessibilitySupportEnabled(), true);
	host.updateWindowControls({ backgroundColor: '#111111', foregroundColor: '#eeeeee', backdropColor: '#222222' });
	host.updateWindowControls({ dimmed: true });
	host.updateWindowControls({ height: 44, horizontalInset: 11 });
	assert.equal(host.setWindowMaterial({ sidebarWidth: 240, dark: true }), 'appkit-sidebar');
	host.toggleDeveloperTools();
	assert.deepEqual(controlUpdates, [
		{ backgroundColor: '#111111', foregroundColor: '#eeeeee', backdropColor: '#222222' },
		{ dimmed: true },
		{ height: 44, horizontalInset: 11 },
	]);
	assert.deepEqual(materials, [{ sidebarWidth: 240, dark: true }]);
	assert.equal(devToolsToggles, 1);

	await nativeHost.flushInvitations();
	windowDisposables.dispose();
	assert.equal(webContents.listenerCount('render-process-gone'), 0);
});
